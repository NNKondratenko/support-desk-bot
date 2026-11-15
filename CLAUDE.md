# support-desk-bot: working notes

Portfolio case (wave 1 of the fl.ru / Kwork backlog): support bot for a delivery business. QR → 4-step form → ticket card in the operators' group → replies both ways → close → rating. Telegram + MAX + a local demo simulator. Public repo: https://github.com/NNKondratenko/support-desk-bot

## Commands
- `npm run check`: tsc (`noEmit`) + `node --test test/*.test.ts`. Must stay green.
- `npm run demo`: simulator at http://localhost:8080 (in-memory DB, no tokens).
- `npm run qr`: printable A6 QR cards → `out/qr/cards.html` (gitignored).
- `npm run screenshots`: regenerates `docs/screenshots/*.png` (headless Chrome at `C:/Program Files/Google/Chrome/Application/chrome.exe`, or `CHROME_PATH`). Run `npm run qr` first.
- TypeScript runs directly on Node 22.18+ (type stripping): no enums, no parameter properties, `.ts` import extensions.

## Layout
- `src/core/desk.ts` holds all behaviour. It is platform-neutral (`InEvent` in, `Transport` out). New features go here, with a test in `test/desk.test.ts` using `FakeTransport`.
- `src/platforms/{telegram,max}.ts` are raw Bot API clients. `normalize*()` and the keyboard builders are pure and tested in `test/platforms.test.ts`.
- `src/demo/` is the simulator transport plus a single static page.

## MAX API facts (dev.max.ru, checked 2026-11-15)
- Base `https://platform-api2.max.ru`; header `Authorization: <token>` (no Bearer, no query token).
- Long polling `GET /updates?marker&timeout&types`. Docs call it dev-only; webhooks (`POST /subscriptions`) are for production. Don't mix the two.
- Deep link `https://max.ru/<bot>?start=<payload>` → `bot_started.payload` (≤128 chars).
- `request_contact` → incoming attachment `contact` with `vcf_info` (vCard; the phone is on the TEL line).
- Not verified against a live bot yet:
  - the `POST /answers` body `{notification}` (we send it only with a toast);
  - sending to a dialog by `chat_id`;
  - the upload response shape (we search for the first `token`).

## Rules
- Customer-facing texts are Russian, plain text (no markdown/HTML parse mode), so user input needs no escaping.
- Operators answer by reply only; unrelated group chatter is ignored. Telegram privacy mode can stay ON (the bot sees replies to itself and commands).
