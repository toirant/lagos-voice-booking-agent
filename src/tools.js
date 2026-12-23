// Tool layer: the only source of truth for services, prices and slots.
// The LLM (added later) must call these, never invent values.
import business from './business.json' with { type: 'json' };

export const bookings = [];

export function listServices() {
  return business.services.map(({ id, name, priceNgn, spokenPrice }) => ({ id, name, priceNgn, spokenPrice }));
}

export function findService(query) {
  const q = String(query).toLowerCase();
  return business.services.find(s => q.includes(s.id.replaceAll('-', ' ')) || q.includes(s.name.toLowerCase().split(' ')[0])) || null;
}

// Slots: hourly starts within opening hours, Sun closed, minus existing bookings.
export function checkAvailability(dateISO) {
  const date = new Date(dateISO + 'T12:00:00Z');
  if (Number.isNaN(date) || date.getUTCDay() === 0) return [];
  const taken = new Set(bookings.filter(b => b.date === dateISO).map(b => b.time));
  const slots = [];
  for (let h = 9; h < 19; h++) {
    const time = String(h).padStart(2, '0') + ':00';
    if (!taken.has(time)) slots.push(time);
  }
  return slots;
}

export function bookAppointment({ serviceId, date, time, name, phone }) {
  const service = business.services.find(s => s.id === serviceId);
  if (!service) return { ok: false, error: 'unknown_service' };
  if (!checkAvailability(date).includes(time)) return { ok: false, error: 'slot_unavailable' };
  if (!name || !phone) return { ok: false, error: 'missing_contact' };
  const booking = { id: 'BK-' + (bookings.length + 1), serviceId, date, time, name, phone, priceNgn: service.priceNgn };
  bookings.push(booking);
  return { ok: true, booking };
}

export { business };

// Confirmation stub: records what WOULD be sent. No real WhatsApp/SMS is
// sent yet; that wiring (sandbox/template) is a later, separately approved
// step. Never claim a message was delivered from this stub.
export const confirmations = [];

// WhatsApp confirmation via Twilio Sandbox (free, testing) or a registered
// sender. Env-gated: without TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN it queues
// only and reports sent:false, so the agent never promises a message that
// did not go out. Sandbox recipients must first send "join <code>" to
// +14155238886 and rejoin every 3 days.
export const confirmations = [];
export async function sendConfirmation({ bookingId, phone, channel = 'whatsapp' } = {}, env = process.env, fetchImpl = fetch) {
  const booking = bookings.find(b => b.id === bookingId);
  if (!booking) return { ok: false, error: 'unknown_booking' };
  const service = business.services.find(s => s.id === booking.serviceId);
  const body = `Adaeze Beauty Studio: booking confirmed. ${service?.name} on ${booking.date} at ${booking.time}. Reference ${booking.id}. Price ${service?.spokenPrice}. See you soon!`;
  confirmations.push({ bookingId, phone: phone || booking.phone, channel, message: body });
  const sid = env.TWILIO_ACCOUNT_SID, token = env.TWILIO_AUTH_TOKEN;
  const from = env.TWILIO_WHATSAPP_FROM || 'whatsapp:+14155238886';
  if (!sid || !token) return { ok: true, queued: true, sent: false, channel, bookingId, body };
  let to = String(phone || booking.phone).replace(/[^+0-9]/g, '');
  if (to.startsWith('0')) to = '+234' + to.slice(1);
  try {
    const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
                 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: from, To: 'whatsapp:' + to, Body: body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, sent: false, error: data.message || `http_${res.status}`, code: data.code };
    return { ok: true, sent: true, channel, bookingId, messageSid: data.sid };
  } catch (err) {
    return { ok: false, sent: false, error: err.message };
  }
}
