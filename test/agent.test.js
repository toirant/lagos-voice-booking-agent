import { test } from 'node:test';
import assert from 'node:assert';
import { newSession, respond } from '../src/agent.js';
import { checkAvailability } from '../src/tools.js';

test('full booking flow confirms before booking', () => {
  const s = newSession();
  assert.match(respond(s, ''), /AI receptionist/);
  assert.match(respond(s, 'how much is wig installation?'), /fifteen thousand naira/);
  assert.match(respond(s, 'I want knotless braids'), /thirty-five thousand naira/);
  assert.match(respond(s, '2026-12-28'), /we have/); // Monday
  assert.match(respond(s, '10am'), /What name/);
  assert.match(respond(s, 'Funmi'), /phone number/);
  assert.match(respond(s, '08030000000'), /Please confirm/);
  assert.match(respond(s, 'yes'), /Booked\. Your reference is BK-1/);
  assert.ok(!checkAvailability('2026-12-28').includes('10:00'), 'booked slot removed');
});

test('Sunday closed, unknown service not invented', () => {
  assert.deepEqual(checkAvailability('2026-12-27'), []); // Sunday
  const s = newSession(); respond(s, '');
  assert.match(respond(s, 'do you do tattoos?'), /Which one/);
});
