import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createServer, twiml } from '../src/server.js';

async function start(opts) {
  const { server } = createServer(opts);
  await new Promise(r => server.listen(0, r));
  return { server, port: server.address().port };
}

test('twiml() points Relay at wss host with greeting', () => {
  const xml = twiml('example.ngrok.app');
  assert.match(xml, /<ConversationRelay url="wss:\/\/example\.ngrok\.app\/relay"/);
  assert.match(xml, /welcomeGreeting="Hello, thank you for calling Adaeze Beauty Studio/);
  assert.match(xml, /interruptible="any"/);
});

test('POST /twiml and GET /health (deterministic, no key)', async () => {
  const { server, port } = await start({ env: { PUBLIC_HOST: 'demo.example.com' } });
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.deepEqual(health, { ok: true, mode: 'deterministic' });
    const res = await fetch(`http://127.0.0.1:${port}/twiml`, { method: 'POST', body: 'CallSid=CA123' });
    assert.match(res.headers.get('content-type'), /text\/xml/);
    assert.match(await res.text(), /wss:\/\/demo\.example\.com\/relay/);
  } finally { server.close(); }
});

test('WS /relay: setup + prompt returns text token (deterministic fallback)', async () => {
  const { server, port } = await start({ env: {} });
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/relay`);
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
    const reply = new Promise(r => ws.on('message', d => r(JSON.parse(d.toString()))));
    ws.send(JSON.stringify({ type: 'setup', callSid: 'CA-test', from: '+15550000000', to: '+15551111111' }));
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'How much are knotless braids?', lang: 'en-US', last: true }));
    const msg = await reply;
    assert.equal(msg.type, 'text');
    assert.equal(msg.last, true);
    assert.match(msg.token, /thirty-five thousand naira/);
    ws.close();
  } finally { server.close(); }
});

test('WS /relay: LLM mode with mocked fetch, interrupt + dtmf handled', async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { role: 'assistant', content: 'Knotless braids is thirty-five thousand naira.' } }] }),
  });
  const { server, port } = await start({ env: { GEMINI_API_KEY: 'test-key' }, fetchImpl });
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/relay`);
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
    const replies = [];
    const got = n => new Promise(r => {
      const check = () => (replies.length >= n ? r() : setTimeout(check, 10));
      check();
    });
    ws.on('message', d => replies.push(JSON.parse(d.toString())));
    ws.send(JSON.stringify({ type: 'setup', callSid: 'CA-llm', from: '+15550000000' }));
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'price for braids', last: true }));
    await got(1);
    assert.equal(replies[0].type, 'text');
    assert.match(replies[0].token, /thirty-five thousand/);
    // Interrupt + error + partial prompt must not crash or reply.
    ws.send(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: 'Knotless braids is', durationUntilInterruptMs: 900 }));
    ws.send(JSON.stringify({ type: 'error', description: 'test error' }));
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'partial', last: false }));
    ws.send(JSON.stringify({ type: 'dtmf', digit: '0' }));
    await got(2);
    assert.match(replies[1].token, /cannot transfer/);
    ws.close();
  } finally { server.close(); }
});
