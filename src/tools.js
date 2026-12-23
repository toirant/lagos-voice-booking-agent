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
