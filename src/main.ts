import { loadConfig } from './config.ts';
import { Desk } from './core/desk.ts';
import { Store } from './core/store.ts';
import type { Transport } from './core/types.ts';
import { DEMO_DESK_CHAT, DemoTransport } from './demo/demo.ts';
import { log } from './log.ts';
import { MaxTransport } from './platforms/max.ts';
import { TelegramTransport } from './platforms/telegram.ts';

const demo = process.argv.includes('--demo');
const cfg = loadConfig();
const transports: Transport[] = [];

if (demo) {
  // The simulator plays both the customer's messenger and the operators' group.
  transports.push(new DemoTransport(cfg.demoPort, cfg.settings.points));
  cfg.desk = { platform: 'demo', chatId: DEMO_DESK_CHAT };
  cfg.dbPath = process.env.DB_PATH ?? ':memory:';
} else {
  if (cfg.telegramToken) transports.push(new TelegramTransport(cfg.telegramToken));
  if (cfg.maxToken) transports.push(new MaxTransport(cfg.maxToken));
  if (!transports.length) {
    log.error('Set TELEGRAM_TOKEN and/or MAX_TOKEN in .env, or run `npm run demo`.');
    process.exit(1);
  }
  if (!cfg.desk.chatId) {
    log.warn('DESK_CHAT_ID is empty: add the bot to the operators\' group, it will post the id there.');
  }
}

const store = new Store(cfg.dbPath);
const desk = new Desk({ store, settings: cfg.settings, transports, desk: cfg.desk });

for (const t of transports) await t.start((e) => desk.handle(e));
log.info(`Operators' desk: ${cfg.desk.platform} ${cfg.desk.chatId ?? '(not set)'}`);

const shutdown = async () => {
  log.info('stopping');
  for (const t of transports) await t.stop();
  store.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
