import readline from 'node:readline';
import { newSession, respond } from '../src/agent.js';
import { newLlmSession, respondLlm } from '../src/llm-agent.js';
import { configuredProviders } from '../src/llm.js';
import { business } from '../src/tools.js';

const useLlm = process.argv.includes('--llm');

if (useLlm && !configuredProviders().length) {
  console.error(
    'LLM mode needs an API key. Set GEMINI_API_KEY (free from Google AI Studio: ' +
    'https://aistudio.google.com/apikey) and/or GROQ_API_KEY (free from ' +
    'https://console.groq.com/keys), then run: npm run sim -- --llm'
  );
  process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'Caller: ' });

if (!useLlm) {
  const s = newSession();
  console.log('Agent:', respond(s, ''));
  rl.prompt();
  rl.on('line', line => { console.log('Agent:', respond(s, line)); rl.prompt(); });
} else {
  const s = newLlmSession();
  console.log(`(LLM mode: ${configuredProviders().map(p => p.name).join(' -> ')})`);
  console.log(`Agent: Hello, thank you for calling ${business.name} in ${business.area}. I'm the AI receptionist. What would you like to do?`);
  rl.prompt();
  rl.on('line', async line => {
    rl.pause();
    try {
      console.log('Agent:', await respondLlm(s, line));
    } catch (err) {
      console.error('Error:', err.message);
    }
    rl.resume();
    rl.prompt();
  });
}
