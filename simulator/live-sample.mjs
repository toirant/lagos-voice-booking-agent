// One natural-phrasing sample transaction against the LIVE Gemini free tier,
// routed through Muse's secure connector helper (key never in env/repo).
// Groq helper is the fallback if Gemini errors. Confirmation is the stub.
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { newLlmSession, respondLlm } from '../src/llm-agent.js';
import { bookings, confirmations } from '../src/tools.js';

function helperFetch(url, init) {
  const helper = url.includes('groq')
    ? `${homedir()}/workspace/custom-connectors/custom.groq/bin/groq.py`
    : `${homedir()}/workspace/custom-connectors/custom.gemini/bin/gemini.py`;
  return new Promise((resolve, reject) => {
    const p = spawn('python3', [helper]);
    let out = '', err = '';
    p.stdout.on('data', d => out += d);
    p.stderr.on('data', d => err += d);
    p.on('error', reject);
    p.on('close', () => {
      try {
        const data = JSON.parse(out);
        if (data.error) return resolve({ ok: false, status: data.error.status || 500, text: async () => data.error.body || '', json: async () => data });
        resolve({ ok: true, status: 200, text: async () => out, json: async () => data });
      } catch { reject(new Error('helper failed: ' + (err || out).slice(0, 300))); }
    });
    p.stdin.end(init.body);
  });
}

const env = { GEMINI_API_KEY: 'via-secure-connector', GROQ_API_KEY: 'via-secure-connector' };
const turns = [
  'Hi, abeg how much be knotless braids for una salon?',
  'Okay that works. Can I come this Saturday morning, like 10am? My name is Funmi.',
  'My number is 0803 000 0000.',
  'Yes, that is correct, please book it.',
];
const s = newLlmSession();
console.log('Agent: Hello, thank you for calling Adaeze Beauty Studio in Lekki Phase 1, Lagos. I\'m the AI receptionist. What would you like to do?');
for (const t of turns) {
  console.log('Caller:', t);
  console.log('Agent:', await respondLlm(s, t, { env, fetchImpl: helperFetch, timeoutMs: 60000 }));
}
console.log('Bookings:', JSON.stringify(bookings));
console.log('Confirmations (stub, not sent):', JSON.stringify(confirmations));
