// LLM tool-calling loop for the voice booking agent.
//
// The model may only state prices/slots that come back from tools.js.
// Booking is guarded in CODE, not just by the prompt: a book_appointment
// tool call is refused unless (a) the session has a pending confirmation
// summary that was read back to the caller, AND (b) the caller's latest
// message is an explicit affirmative.
import { business, listServices, checkAvailability, bookAppointment } from './tools.js';
import { chatCompletion } from './llm.js';

export const toolDefinitions = [
  {
    type: 'function',
    function: {
      name: 'list_services',
      description: 'List all services with ids and prices. The only source of truth for services and prices.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_availability',
      description: 'List available appointment start times (HH:MM) for a date. Empty list means closed or fully booked.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
        },
        required: ['date'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_appointment',
      description:
        'Book an appointment. ONLY call this after you have read back a summary ' +
        '(service, date, time, name, phone, price) and the caller explicitly said yes.',
      parameters: {
        type: 'object',
        properties: {
          serviceId: { type: 'string', description: 'Service id from list_services' },
          date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
          time: { type: 'string', description: 'Start time in HH:MM 24-hour format, from check_availability' },
          name: { type: 'string', description: "Caller's name" },
          phone: { type: 'string', description: "Caller's phone number for the confirmation message" },
        },
        required: ['serviceId', 'date', 'time', 'name', 'phone'],
        additionalProperties: false,
      },
    },
  },
];

export function systemPrompt() {
  return [
    `You are the AI receptionist for ${business.name}, a salon in ${business.area}.`,
    `Open Monday to Saturday, ${business.hours.open} to ${business.hours.close}. Closed Sunday.`,
    'You are on a phone call. Keep every reply short and voice-friendly: one or two sentences, no lists, no markdown, no emojis.',
    'Prices and available times come ONLY from your tools. Never invent a service, price, or slot. If unsure, call list_services or check_availability.',
    'Always say prices in spoken naira form exactly as the tool gives them (for example "thirty-five thousand naira"), never as digits.',
    'To book, collect: service, date, time, caller name, and phone number. Ask for one thing at a time.',
    'Before booking, read back a short summary (service, date, time, name, price) and ask the caller to confirm. Only call book_appointment after they explicitly say yes.',
    'If the caller asks for something you cannot do, say so plainly and offer to take a message for a callback. Never pretend to transfer the call.',
  ].join('\n');
}

export function newLlmSession() {
  return {
    messages: [{ role: 'system', content: systemPrompt() }],
    // Set when a booking summary has been read back and we await a yes.
    pendingConfirmation: null,
    lastUserText: '',
  };
}

const AFFIRMATIVE = /^\s*(yes|yeah|yep|correct|confirm|confirmed|book it|go ahead)\b/i;
export function isAffirmative(text) {
  return AFFIRMATIVE.test(String(text || ''));
}

// Does this assistant reply read back a summary and ask to confirm?
const CONFIRM_ASK = /(please confirm|shall i book|should i book|confirm[:?]|is that (correct|right|okay|ok)\?|say yes)/i;

function summarize(args) {
  const s = listServices().find(x => x.id === args.serviceId);
  const service = s ? `${s.name}, ${s.spokenPrice}` : args.serviceId;
  return `${service} on ${args.date} at ${args.time}, for ${args.name}, phone ${args.phone}`;
}

function runTool(session, name, args) {
  switch (name) {
    case 'list_services':
      return listServices();
    case 'check_availability':
      return { date: args.date, availableTimes: checkAvailability(args.date) };
    case 'book_appointment': {
      // Hard guardrail: pending summary + explicit yes, enforced here.
      if (!session.pendingConfirmation || !isAffirmative(session.lastUserText)) {
        // Record what would be booked so the summary can be read back;
        // the caller must still say yes on a later turn.
        session.pendingConfirmation = { args, summary: summarize(args) };
        return {
          ok: false,
          error: 'confirmation_required',
          instruction:
            `Do NOT book yet. Read back this summary and ask the caller to confirm: ` +
            `${session.pendingConfirmation.summary}. Only call book_appointment again after they say yes.`,
        };
      }
      const result = bookAppointment(args);
      if (result.ok) session.pendingConfirmation = null;
      return result;
    }
    default:
      return { ok: false, error: `unknown_tool:${name}` };
  }
}

// One caller turn. Returns the agent's spoken reply text.
// opts: { env, fetchImpl, timeoutMs } passed through to the LLM client.
export async function respondLlm(session, text, opts = {}) {
  const userText = String(text || '').trim();
  session.lastUserText = userText;
  // A non-affirmative reply to a pending summary cancels that summary;
  // the model must read back a fresh one before booking.
  if (session.pendingConfirmation && userText && !isAffirmative(userText)) {
    session.pendingConfirmation = null;
  }
  session.messages.push({ role: 'user', content: userText });

  for (let step = 0; step < 6; step++) {
    const { message } = await chatCompletion(
      { messages: session.messages, tools: toolDefinitions },
      opts
    );
    session.messages.push(message);

    const toolCalls = message.tool_calls || [];
    if (!toolCalls.length) {
      const reply = (message.content || '').trim();
      // If the model read back a summary asking for confirmation, arm the
      // guardrail so a following "yes" + book call is allowed.
      if (CONFIRM_ASK.test(reply) && !session.pendingConfirmation) {
        session.pendingConfirmation = { args: null, summary: reply };
      }
      return reply;
    }

    for (const call of toolCalls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { /* keep {} */ }
      const result = runTool(session, call.function.name, args);
      session.messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
    }
  }
  return 'Sorry, I am having trouble completing that. Could you say it again?';
}
