# Support Desk Bot — customer support for delivery services in Telegram and MAX

**English** · [Русский](README.ru.md)

A customer support bot for a pizzeria, a café or any delivery business. The customer scans a QR code on the box or the receipt, answers 4 questions, and the request arrives in the operators' group. An operator answers with a regular reply, and the customer gets the answer in their own messenger. Two-way conversation, statuses, quality ratings, statistics.

![Customer on the left, operators' group on the right](docs/screenshots/01-overview.png)

## The brief

A pizzeria customer scans a QR code or follows a link and lands in the bot. The bot asks for the order number, phone number, delivery address (if it is a delivery) and a description of the problem. All of this goes to a group with the operators, and from there they reply to the customer directly.

## Features

**For customers**
- A link or QR code with a location tag (`?start=lenina`): the operator sees right away where the code was scanned.
- A 4-step form: order number, or «Не помню номер» ("I don't remember the number"); phone via the «Отправить мой номер» ("Send my number") button or as text; delivery or dine-in; address; the problem, with photos.
- Review before submitting, with a «Заполнить заново» ("Fill in again") button.
- After submitting, the customer keeps writing in the same chat, and the messages go to the operator in the ticket's thread.
- Outside working hours, the bot tells the customer honestly when to expect a reply.
- After the ticket is closed, the bot asks for a rating from 1 to 5 ⭐.

**For operators (a group in Telegram or MAX)**
- Ticket card: location, customer, phone, order, address, problem, status.
- To answer the customer, an operator simply replies to the card or to any of the customer's messages. Photos get through too.
- «Взять в работу» ("Take it") assigns the ticket to the operator and won't let a second one take it. To close: «Закрыть» ("Close") or `/close`.
- `/open` lists open tickets; `/stats` shows statistics for 24 hours and 7 days: average time to first reply, average rating.
- If the customer has blocked the bot, the operator sees that the message was not delivered.

**Cross-platform.** Customers can write in Telegram and in MAX (a Russian messenger by VK), and operators work in one group on either platform. For example, customers are in MAX, while the shift stays in familiar Telegram.

| The form on a phone | Rating after closing | Operator commands |
|---|---|---|
| ![](docs/screenshots/02-form-mobile.png) | ![](docs/screenshots/03-rating.png) | ![](docs/screenshots/04-commands.png) |

Printable A6 QR cards for each location are generated with one command:

<img src="docs/screenshots/05-qr-card.png" width="280" alt="QR card">

## How it's built

```
Telegram ─┐                       ┌─ card in the operators' group
MAX ──────┼─▶ adapter ─▶ Desk ─▶──┤
demo ─────┘   (events)   (core)   └─ replies and ratings ─▶ customer
                           │
                        SQLite: forms, tickets, "message → ticket" links
```

- **The `Desk` core** knows nothing about messengers: it works with `start / message / contact / button` events and the `Transport` interface. That is why the same flow works in Telegram, MAX and the demo simulator, and is tested without a network.
- **Adapters** are thin Bot API clients with no SDK. In Telegram: long polling, a reply keyboard for sharing the contact, `sendPhoto`. In MAX: `platform-api2.max.ru`, `bot_started` with the payload from the deep link, `request_contact` with vCard parsing, photo upload via `/uploads` and a retry on `attachment.not.ready`.
- **Rate limits:** a queue per chat (MAX: 2 messages per second, Telegram: about 1 per second) and a retry on 429 / `retry_after`.
- **Storage:** the built-in `node:sqlite`, with no external dependencies. The data stays on your server, which is convenient under 152-FZ (Russia's personal data law).
- **Stack:** Node.js 22, TypeScript (runs directly, no build step), 2 runtime dependencies (`yaml`, `qrcode`).

## Running

Without tokens: a simulator of the customer and the operators' group in the browser.

```bash
npm install
npm run demo        # http://localhost:8080
```

Production mode:

```bash
cp .env.example .env   # TELEGRAM_TOKEN and/or MAX_TOKEN
npm start
```

1. Create a bot: in Telegram via [@BotFather](https://t.me/BotFather), in MAX via the [partner platform](https://dev.max.ru/docs/chatbots).
2. Add the bot to the operators' group. It will post the group ID: put it in `DESK_CHAT_ID` and the platform in `DESK_PLATFORM`, then restart the bot.
3. Set the brand name and the locations in [`config/desk.yaml`](config/desk.yaml), and print the QR codes:

   ```bash
   TELEGRAM_BOT_USERNAME=my_bot MAX_BOT_USERNAME=my_bot npm run qr   # out/qr/cards.html
   ```

Docker: `docker build -t support-desk-bot . && docker run --env-file .env -v desk-data:/app/data support-desk-bot`.

## Testing

```bash
npm run check   # tsc + 31 tests: the full flow, cross-platform, parsing Telegram and MAX updates
```

CI on GitHub Actions runs the checks and builds the Docker image on every push.

## License

MIT, see [LICENSE](LICENSE).
