// Twilio Conversation Relay server.
//
// Protocol (Twilio docs, verified Dec 23 2026):
//   POST /twiml  -> TwiML <Connect><ConversationRelay url="wss://HOST/relay"
//                   welcomeGreeting=... language="en-US"
//                   transcriptionProvider="Deepgram" speechModel="flux-general-en" hints="knotless braids, wig install, manicure, pedicure, Adaeze Beauty Studio, Lekki, naira, braids" dtmfDetection="true"
//                   interruptible="any"/></Connect>
//   WS /relay    <- {type:"setup", callSid, from, to, customParameters}
//                <- {type:"prompt", voicePrompt, lang, last}
//                <- {type:"interrupt", utteranceUntilInterrupt,
//                    durationUntilInterruptMs}
//                <- {type:"dtmf", digit}
//                <- {type:"error", description}
//                -> {type:"text", token, last, interruptible}
//                -> {type:"end", handoffData}
//   GET /health  -> {ok:true, mode:"llm"|"deterministic"}
//
// One session per call (per WebSocket). LLM mode when GEMINI_API_KEY or
// GROQ_API_KEY is set; otherwise the deterministic agent so the server
// still demos with no key. Env: PORT (default 8080), PUBLIC_HOST (host
// Twilio reaches, used to build the wss:// URL; falls back to Host header).
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { business } from './tools.js';
import { newSession, respond } from './agent.js';
import { newLlmSession, respondLlm } from './llm-agent.js';
import { configuredProviders } from './llm.js';

export const WELCOME_GREETING =
  `Hello, thank you for calling ${business.name} in ${business.area}. ` +
  `I'm the AI receptionist. I can quote prices and book appointments. ` +
  `What would you like to do?`;

const xmlEscape = s =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function twiml(host) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="wss://${xmlEscape(host)}/relay" welcomeGreeting="${xmlEscape(WELCOME_GREETING)}" language="en-US" ttsProvider="ElevenLabs" voice="sBOOpM6ICWiYIpG41Nur-v4" transcriptionProvider="Deepgram" speechModel="flux-general-en" hints="knotless braids, wig install, manicure, pedicure, Adaeze Beauty Studio, Lekki, naira, braids" dtmfDetection="true" interruptible="any" />
  </Connect>
</Response>`;
}

// opts: { env, fetchImpl } — fetchImpl injectable for tests.
export function createServer(opts = {}) {
  const env = opts.env || process.env;
  const llmMode = configuredProviders(env).length > 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, mode: llmMode ? 'llm' : 'deterministic' }));
    }
    if (url.pathname === '/twiml' && (req.method === 'POST' || req.method === 'GET')) {
      req.resume(); // drain webhook body; we don't need its params
      const host = env.PUBLIC_HOST || req.headers['x-forwarded-host'] || req.headers.host;
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      return res.end(twiml(host));
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });

  const wss = new WebSocketServer({ server, path: '/relay' });

  wss.on('connection', ws => {
    const call = {
      callSid: null,
      llm: llmMode ? newLlmSession() : null,
      det: llmMode ? null : newSession(),
      // Deterministic agent greets on first respond(); the welcomeGreeting
      // already covered it, so prime past the greet step.
      primed: false,
      busy: false,
      queue: [],
    };
    if (!llmMode) { respond(call.det, ''); call.primed = true; }

    const sendText = (token, last = true) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'text', token, last, interruptible: true }));
      }
    };

    async function handlePrompt(text) {
      // Caller ending the call: say goodbye and hang up, no ack filler,
      // no queued turns after.
      if (/\b(bye|goodbye|that'?s all|no thanks|i'?m done)\b/i.test(text) && !call.busy) {
        call.queue.length = 0;
        sendText('Thank you for calling Adaeze Beauty Studio. Goodbye!');
        setTimeout(() => { try { ws.close(); } catch {} }, 2500);
        return;
      }
      if (call.busy) { call.queue.push(text); return; }
      call.busy = true;
      const t0 = Date.now();
      // Fill silence if the LLM is slow: short ack after 900ms.
      const ack = setTimeout(() => sendText('One moment. ', false), 900);
      try {
        const reply = llmMode
          ? await respondLlm(call.llm, text, { env, fetchImpl: opts.fetchImpl })
          : respond(call.det, text);
        clearTimeout(ack);
        console.log(`[${call.callSid}] reply in ${Date.now() - t0}ms`);
        sendText(reply || 'Sorry, could you say that again?');
      } catch (err) {
        clearTimeout(ack);
        console.error(`[${call.callSid}] agent error:`, err.message);
        sendText('Sorry, I am having a technical problem. Please try again in a moment.');
      } finally {
        call.busy = false;
        const next = call.queue.shift();
        if (next) handlePrompt(next);
      }
    }

    ws.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      switch (msg.type) {
        case 'setup':
          call.callSid = msg.callSid || null;
          console.log(`[${call.callSid}] call connected from ${msg.from || 'unknown'}`);
          break;
        case 'prompt':
          // Partial transcripts (last:false) only arrive if partialPrompts
          // is enabled in TwiML; we don't enable it, but guard anyway.
          if (msg.last === false) break;
          if (msg.voicePrompt?.trim()) handlePrompt(msg.voicePrompt.trim());
          break;
        case 'interrupt':
          // Caller talked over the agent; Relay already stopped playback.
          // Note what was heard in LLM history so the model doesn't repeat
          // the unheard tail verbatim.
          console.log(`[${call.callSid}] interrupted after: "${msg.utteranceUntilInterrupt || ''}"`);
          if (llmMode && msg.utteranceUntilInterrupt) {
            call.llm.messages.push({
              role: 'system',
              content: `The caller interrupted you. They only heard: "${msg.utteranceUntilInterrupt}". Do not repeat the rest; respond to what they say next.`,
            });
          }
          break;
        case 'dtmf':
          console.log(`[${call.callSid}] dtmf: ${msg.digit}`);
          if (msg.digit === '0') {
            sendText('I cannot transfer calls yet, but I can take a message for a callback. What is your name and number?');
          }
          break;
        case 'error':
          console.error(`[${call.callSid}] relay error: ${msg.description || JSON.stringify(msg)}`);
          break;
        default:
          console.log(`[${call.callSid}] unknown message type: ${msg.type}`);
      }
    });

    ws.on('close', () => console.log(`[${call.callSid}] call ended`));
    ws.on('error', err => console.error(`[${call.callSid}] ws error:`, err.message));
  });

  return { server, wss, llmMode };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 8080);
  const { server, llmMode } = createServer();
  server.listen(port, () => {
    console.log(`Relay server on :${port} (${llmMode ? 'LLM' : 'deterministic fallback'} mode)`);
    console.log(`TwiML webhook: POST /twiml   WebSocket: /relay   Health: GET /health`);
    if (!process.env.PUBLIC_HOST) {
      console.log('PUBLIC_HOST not set: wss URL will use the request Host header (fine behind a tunnel).');
    }
  });
}
