// Deterministic text-mode agent: proves the booking flow with zero Relay
// minutes and no LLM key. The LLM loop will replace `respond` internals
// while keeping the same tool calls and confirm-before-booking rule.
import { business, listServices, findService, checkAvailability, bookAppointment } from './tools.js';

export function newSession() {
  return { step: 'greet', draft: {} };
}

export function respond(session, text) {
  const t = String(text || '').trim();
  const lower = t.toLowerCase();

  if (session.step === 'greet') {
    session.step = 'listen';
    return `Hello, thank you for calling ${business.name} in ${business.area}. I'm the AI receptionist. I can quote prices and book appointments. What would you like to do?`;
  }

  if (lower.includes('price') || lower.includes('how much')) {
    const s = findService(lower);
    if (s) return `${s.name} is ${s.spokenPrice}. Would you like to book it?`;
    return 'Our services: ' + listServices().map(s => `${s.name}, ${s.spokenPrice}`).join('; ') + '.';
  }

  if (lower.includes('where') || lower.includes('open') || lower.includes('hours')) {
    return `We are in ${business.area}, open Monday to Saturday, 9am to 7pm.`;
  }

  // Booking flow: service -> date -> time -> name -> phone -> confirm
  if (!session.draft.serviceId) {
    const s = findService(lower);
    if (s) { session.draft.serviceId = s.id; return `Great, ${s.name} at ${s.spokenPrice}. What date? Please say it like 2026-12-27.`; }
    return 'I can help with ' + listServices().map(s => s.name).join(', ') + '. Which one would you like?';
  }
  if (!session.draft.date) {
    const m = t.match(/\d{4}-\d{2}-\d{2}/);
    if (!m) return 'Please give the date like 2026-12-27.';
    const slots = checkAvailability(m[0]);
    if (!slots.length) return 'We are closed that day. Please pick another date, Monday to Saturday.';
    session.draft.date = m[0];
    return `On ${m[0]} we have ${slots.slice(0, 4).join(', ')} and more. What time?`;
  }
  if (!session.draft.time) {
    const m = t.match(/(\d{1,2})(?::00)?\s*(am|pm)?/i);
    if (!m) return 'What time would you like, for example 10am?';
    let h = Number(m[1]);
    if (/pm/i.test(m[2] || '') && h < 12) h += 12;
    const time = String(h).padStart(2, '0') + ':00';
    if (!checkAvailability(session.draft.date).includes(time)) return `${time} is not available. Available: ${checkAvailability(session.draft.date).join(', ')}.`;
    session.draft.time = time;
    return 'What name should I put on the booking?';
  }
  if (!session.draft.name) { session.draft.name = t; return 'And your phone number for the confirmation message?'; }
  if (!session.draft.phone) {
    session.draft.phone = t.replace(/[^\d+]/g, '');
    const s = listServices().find(x => x.id === session.draft.serviceId);
    session.step = 'confirm';
    return `Please confirm: ${s.name} on ${session.draft.date} at ${session.draft.time}, for ${session.draft.name}, ${s.spokenPrice}. Say yes to book.`;
  }
  if (session.step === 'confirm') {
    if (!/^(yes|yeah|correct|confirm)/i.test(lower)) { session.draft = {}; session.step = 'listen'; return 'No problem, cancelled. What else can I do?'; }
    const r = bookAppointment(session.draft);
    session.draft = {}; session.step = 'listen';
    return r.ok
      ? `Booked. Your reference is ${r.booking.id}. A confirmation message will be sent to your phone. Thank you for calling ${business.name}.`
      : 'Sorry, that slot was just taken. Please pick another time.';
  }
  return 'Sorry, I did not catch that. Could you say it again?';
}
