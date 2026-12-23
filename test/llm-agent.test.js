import { test } from 'node:test';
import assert from 'node:assert';
import { newLlmSession, respondLlm, isAffirmative } from '../src/llm-agent.js';
import { chatCompletion, LlmError } from '../src/llm.js';
import { bookings } from '../src/tools.js';

const env = { GEMINI_API_KEY: 'test-key-not-real' };

// Mock OpenAI-compatible endpoint: replays queued assistant messages.
function mockFetch(queue, seen = []) {
  return async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) });
    const message = queue.shift();
    if (!message) throw new Error('mock queue empty');
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message }] }),
      text: async () => '',
    };
  };
}

const toolCall = (name, args) => ({
  role: 'assistant',
  content: null,
  tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});
const say = content => ({ role: 'assistant', content });

test('price quote goes through list_services tool', async () => {
  const seen = [];
  const fetchImpl = mockFetch([
    toolCall('list_services', {}),
    say('Knotless braids is thirty-five thousand naira. Would you like to book it?'),
  ], seen);
  const s = newLlmSession();
  const reply = await respondLlm(s, 'how much are knotless braids?', { env, fetchImpl });
  assert.match(reply, /thirty-five thousand naira/);
  // Tool result fed back to the model carries the real price.
  const toolMsg = seen[1].body.messages.find(m => m.role === 'tool');
  assert.match(toolMsg.content, /35000/);
  assert.match(seen[0].url, /generativelanguage\.googleapis\.com/);
});

test('booking refused without confirmation, succeeds after yes', async () => {
  const before = bookings.length;
  const args = {
    serviceId: 'wig-install', date: '2026-12-28', time: '10:00',
    name: 'Funmi', phone: '08030000000',
  };
  const seen = [];
  const fetchImpl = mockFetch([
    // Turn 1: model tries to book immediately, no summary read back.
    toolCall('book_appointment', args),
    say('Please confirm: wig installation on 2026-12-28 at 10:00, for Funmi, fifteen thousand naira. Say yes to book.'),
    // Turn 2: caller said yes, model books.
    toolCall('book_appointment', args),
    say('Booked. Your reference is BK-' + (before + 1) + '.'),
  ], seen);
  const s = newLlmSession();

  const r1 = await respondLlm(s, 'book wig installation Monday 10am, Funmi, 08030000000', { env, fetchImpl });
  assert.match(r1, /Please confirm/);
  assert.equal(bookings.length, before, 'no booking before confirmation');
  const refusal = seen[1].body.messages.find(m => m.role === 'tool');
  assert.match(refusal.content, /confirmation_required/);
  assert.ok(s.pendingConfirmation, 'pending summary recorded');

  const r2 = await respondLlm(s, 'yes', { env, fetchImpl });
  assert.match(r2, /Booked/);
  assert.equal(bookings.length, before + 1, 'booking created after yes');
  assert.equal(s.pendingConfirmation, null);
});

test('non-affirmative reply cancels pending summary', async () => {
  const before = bookings.length;
  const args = {
    serviceId: 'manicure', date: '2026-12-29', time: '11:00',
    name: 'Ada', phone: '08031111111',
  };
  const fetchImpl = mockFetch([
    toolCall('book_appointment', args),
    say('Please confirm: manicure on 2026-12-29 at 11:00, for Ada, eight thousand naira. Say yes to book.'),
    // Caller changes their mind; model wrongly tries to book anyway.
    toolCall('book_appointment', args),
    say('No problem, what would you like instead?'),
  ]);
  const s = newLlmSession();
  await respondLlm(s, 'book a manicure Tuesday 11am, Ada, 08031111111', { env, fetchImpl });
  assert.ok(s.pendingConfirmation);
  await respondLlm(s, 'actually wait, not that day', { env, fetchImpl });
  assert.equal(bookings.length, before, 'still no booking');
});

test('isAffirmative accepts the agreed words only', () => {
  for (const w of ['yes', 'Yes please', 'yeah', 'correct', 'confirm', 'book it']) {
    assert.ok(isAffirmative(w), w);
  }
  for (const w of ['no', 'not yet', 'what time?', '']) {
    assert.ok(!isAffirmative(w), w);
  }
});

test('falls back to Groq when Gemini fails', async () => {
  const urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    if (url.includes('googleapis')) {
      return { ok: false, status: 429, text: async () => 'rate limited', json: async () => ({}) };
    }
    return {
      ok: true, status: 200,
      json: async () => ({ choices: [{ message: say('Hello from fallback') }] }),
      text: async () => '',
    };
  };
  const { message, provider } = await chatCompletion(
    { messages: [{ role: 'user', content: 'hi' }] },
    { env: { GEMINI_API_KEY: 'x', GROQ_API_KEY: 'y' }, fetchImpl }
  );
  assert.equal(provider, 'groq');
  assert.match(message.content, /fallback/);
  assert.equal(urls.length, 2);
});

test('clear error when no API key is set', async () => {
  await assert.rejects(
    chatCompletion({ messages: [] }, { env: {}, fetchImpl: async () => { throw new Error('nope'); } }),
    err => err instanceof LlmError && /GEMINI_API_KEY/.test(err.message)
  );
});

import { sendConfirmation, confirmations, bookAppointment } from '../src/tools.js';

test('send_confirmation stub queues, does not send; unknown booking refused', () => {
  assert.deepEqual(sendConfirmation({ bookingId: 'BK-9999' }), { ok: false, error: 'unknown_booking' });
  const r = bookAppointment({ serviceId: 'pedicure', date: '2026-12-30', time: '12:00', name: 'Bola', phone: '08032222222' });
  assert.ok(r.ok);
  const before = confirmations.length;
  const c = sendConfirmation({ bookingId: r.booking.id });
  assert.ok(c.ok);
  assert.equal(c.confirmation.status, 'stub_queued_not_sent');
  assert.match(c.confirmation.message, /Pedicure/);
  assert.equal(confirmations.length, before + 1);
});

test('loop calls send_confirmation after booking', async () => {
  const args = { serviceId: 'manicure', date: '2026-12-31', time: '09:00', name: 'Tola', phone: '08033333333' };
  const nextId = 'BK-' + (bookings.length + 1);
  const fetchImpl = mockFetch([
    toolCall('book_appointment', args),
    say('Please confirm: manicure on 2026-12-31 at 09:00, for Tola, eight thousand naira. Say yes to book.'),
    toolCall('book_appointment', args),
    toolCall('send_confirmation', { bookingId: nextId, phone: args.phone }),
    say(`Booked. Your reference is ${nextId}. A confirmation message is on its way.`),
  ]);
  const s = newLlmSession();
  await respondLlm(s, 'manicure Thursday 9am, Tola, 08033333333', { env, fetchImpl });
  const before = confirmations.length;
  const reply = await respondLlm(s, 'yes', { env, fetchImpl });
  assert.match(reply, /Booked/);
  assert.equal(confirmations.length, before + 1);
  assert.equal(confirmations.at(-1).bookingId, nextId);
});

test('same-turn book retry after refusal still refused (yes must be a later turn)', async () => {
  const before = bookings.length;
  const args = { serviceId: 'wig-install', date: '2027-01-04', time: '10:00', name: 'Ngozi', phone: '08034444444' };
  const fetchImpl = mockFetch([
    toolCall('book_appointment', args),   // refused: no summary yet
    toolCall('book_appointment', args),   // same-turn retry: still refused
    say('Please confirm: wig installation on 2027-01-04 at 10:00, for Ngozi, fifteen thousand naira. Say yes to book.'),
  ]);
  const s = newLlmSession();
  // Even with "yes" as the current message, no summary was read back before it.
  const reply = await respondLlm(s, 'yes book wig installation Monday 10am Ngozi 08034444444', { env, fetchImpl });
  assert.match(reply, /Please confirm/);
  assert.equal(bookings.length, before);
});

test('hallucinated booking success is forced into a real tool call', async () => {
  const args = { serviceId: 'pedicure', date: '2027-01-05', time: '14:00', name: 'Zainab', phone: '08035555555' };
  const nextId = 'BK-' + (bookings.length + 1);
  const fetchImpl = mockFetch([
    say('Let me confirm: pedicure on 2027-01-05 at 14:00, for Zainab, ten thousand naira. Shall I go ahead and book this?'),
    say('All booked! Your reference is BK-999.'), // hallucination, no tool call
    toolCall('book_appointment', args),
    toolCall('send_confirmation', { bookingId: nextId }),
    say(`Booked. Your reference is ${nextId}.`),
  ]);
  const s = newLlmSession();
  await respondLlm(s, 'pedicure Tuesday 2pm Zainab 08035555555', { env, fetchImpl });
  const before = bookings.length;
  const reply = await respondLlm(s, 'yes', { env, fetchImpl });
  assert.equal(bookings.length, before + 1);
  assert.match(reply, new RegExp(nextId));
});
