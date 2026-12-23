# Lagos Voice Booking Agent

Text-first core for the Twilio Voice AI Hackathon entry (deadline Jan 26, 2027,
02:00 WAT), per ../BUILD-PLAN.md. Fictional demo salon: Adaeze Beauty Studio,
Lekki Phase 1, Lagos.

## Run

```sh
npm run sim              # deterministic flow, no key needed, zero Relay minutes
npm run sim -- --llm     # LLM tool-calling loop (needs an API key, see below)
npm test                 # node --test, mocked LLM, no network
```

## LLM mode

Provider config comes from environment variables; no key is stored in the repo.

| Env var | Provider | Model | Get a free key |
|---|---|---|---|
| `GEMINI_API_KEY` | Gemini (primary) | `gemini-3.5-flash-lite` | https://aistudio.google.com/apikey |
| `GROQ_API_KEY` | Groq (fallback) | `openai/gpt-oss-120b` | https://console.groq.com/keys |

```sh
export GEMINI_API_KEY=...   # and/or GROQ_API_KEY=...
npm run sim -- --llm
```

Both are free tiers, no card. If the primary fails (error, rate limit,
timeout), the client makes one fallback attempt with the other provider.
Note: Gemini free-tier content may be used to improve Google products — fine
for demo data, revisit before any real customer use.

## How it works

- `src/business.json` — fictional demo salon (never a real prospect without
  permission), naira prices with spoken forms ("thirty-five thousand naira").
- `src/tools.js` — services, availability (Mon–Sat 9–19, Sunday closed),
  booking. Only source of truth; the LLM must call these, never invent values.
- `src/agent.js` — deterministic booking flow (default simulator mode).
- `src/llm.js` — OpenAI-compatible chat client, plain `fetch`, no
  dependencies, timeout + one fallback attempt.
- `src/llm-agent.js` — tool definitions (`list_services`,
  `check_availability`, `book_appointment`, `send_confirmation` stub —
  queues the message, sends nothing yet), system prompt, and the booking
  guardrail enforced in code: a `book_appointment` call is refused unless a
  confirmation summary was read back to the caller AND the caller's latest
  message is an explicit affirmative (yes/yeah/correct/confirm/book it).
  A non-affirmative reply cancels the pending summary.
- `simulator/cli.js` — terminal simulator, deterministic or `--llm`.
- `test/` — 16 tests: deterministic flow, mocked LLM tool round trips,
  confirmation guardrail (incl. same-turn retry + hallucinated-success
  guards), provider fallback, Relay server.

## Status / next

- Dec 21: deterministic core. Dec 23: LLM loop built; live-verified the
  same day against Gemini free tier via Muse's secure connector
  (`node simulator/live-sample.mjs`, transcript in `sample-transcript.txt`).
  Confirmation is a stub: queued, not sent.
- $25 Twilio promo redeemed Dec 22: account Active, auto-recharge off.
- Next: US demo number (~$1.15 from the credit, nero approves purchase),
  then a real Relay call; WhatsApp confirmation wiring after that.

## Conversation Relay server

```sh
npm install
export GEMINI_API_KEY=<key>   # and/or GROQ_API_KEY; omit both = deterministic fallback
npm start                     # PORT env, default 8080
```

- `POST /twiml` — TwiML connecting the call to Conversation Relay
  (`wss://$PUBLIC_HOST/relay`, welcome greeting, en-US, Deepgram STT,
  DTMF detection, barge-in `interruptible="any"`). `PUBLIC_HOST` unset =
  request Host header is used (works behind a tunnel).
- `WS /relay` — Relay messages: `setup` / `prompt` / `interrupt` /
  `dtmf` / `error` in, `{type:"text", token, last}` out. One session per
  call. Interrupt notes what the caller heard into LLM history.
- `GET /health` — `{ok, mode}` where mode is `llm` or `deterministic`.

### Expose locally for a real call

Twilio needs a public HTTPS/WSS URL:

```sh
npm start                 # terminal 1
ngrok http 8080           # terminal 2; note the https://<host> it prints
```

### Point a Twilio number at it (Console, manual — nothing automated)

1. Console → Phone Numbers → Manage → Active numbers → your number.
2. Voice Configuration → "A call comes in" → Webhook →
   `https://<tunnel-host>/twiml`, HTTP POST. Save.
3. Call the number: greeting plays, then speak; server logs show
   `[callSid] call connected`, prompts, interrupts.
4. No number yet? Buy a US local voice number (~$1.15/mo from the $25
   credit) under Phone Numbers → Buy a number — nero approves first.
