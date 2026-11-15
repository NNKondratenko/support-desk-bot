/**
 * Regenerates docs/screenshots/*.png: starts the demo simulator, plays a scripted day of support
 * (three customers), and captures the page in headless Chrome over CDP. Windows path to Chrome by default.
 *
 *   npm run qr && node scripts/screenshots.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 8091;
const CDP = 9333;
const OUT = 'docs/screenshots';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const base = `http://127.0.0.1:${PORT}`;

const post = (path: string, body: Record<string, unknown>) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(() => sleep(250));

/** Id of the newest ticket card in the operators' group. */
async function lastCard(): Promise<string> {
  const all = (await (await fetch(base + '/messages')).json()) as { id: string; chatId: string; fromBot: boolean; text: string }[];
  return all.filter((m) => m.chatId === 'desk' && m.fromBot && m.text.startsWith('🔔')).at(-1)!.id;
}

async function scenario() {
  const olga = { client: 3, name: 'Ольга' };
  const igor = { client: 2, name: 'Игорь' };
  const anna = { client: 1, name: 'Анна' };

  // Ольга: pickup in the restaurant, solved and rated.
  await post('/api/client/start', { ...olga, payload: 'mira' });
  await post('/api/client/message', { ...olga, text: '1187' });
  await post('/api/client/contact', { ...olga, phone: '+7 903 555-12-40' });
  await post('/api/client/button', { ...olga, data: 'kind:pickup' });
  await post('/api/client/message', { ...olga, text: 'В заказе не было соуса и двух напитков' });
  await post('/api/client/button', { ...olga, data: 'send' });
  await post('/api/desk/button', { operator: 'alex', data: 'take:1' });
  await post('/api/desk/message', { operator: 'alex', replyTo: await lastCard(), text: 'Ольга, извините за накладку. Вернули 240 ₽ на карту, напитки — за наш счёт в следующем заказе.' });
  await post('/api/client/message', { ...olga, text: 'Спасибо, быстро!' });
  await post('/api/desk/button', { operator: 'alex', data: 'close:1' });
  await post('/api/client/button', { ...olga, data: 'rate:1:5' });

  // Игорь: late delivery, nobody has picked it up yet.
  await post('/api/client/start', { ...igor, payload: 'online' });
  await post('/api/client/button', { ...igor, data: 'skip_order' });
  await post('/api/client/message', { ...igor, text: '89261234455' });
  await post('/api/client/button', { ...igor, data: 'kind:delivery' });
  await post('/api/client/message', { ...igor, text: 'пр. Мира, 25, подъезд 2, кв. 41' });
  await post('/api/client/message', { ...igor, text: 'Ждём уже час, курьер не отвечает' });
  await post('/api/client/button', { ...igor, data: 'send' });

  // Анна: wrong pizza, operator replies, conversation continues.
  await post('/api/client/start', { ...anna, payload: 'lenina' });
  await post('/api/client/message', { ...anna, text: '4821' });
  await post('/api/client/contact', { ...anna, phone: '+7 916 123-45-17' });
  await post('/api/client/button', { ...anna, data: 'kind:delivery' });
  await post('/api/client/message', { ...anna, text: 'ул. Пушкина, 5, кв. 3' });
  await post('/api/client/message', { ...anna, text: 'Привезли холодную пиццу, и вместо «Маргариты» — «Пепперони»' });
  await post('/api/client/button', { ...anna, data: 'send' });
}

interface Cdp {
  send(method: string, params?: Record<string, unknown>): Promise<{ result?: Record<string, unknown> }>;
  ev<T = unknown>(expr: string): Promise<T>;
  close(): void;
}

async function chrome(): Promise<{ cdp: Cdp; proc: ChildProcess; profile: string }> {
  const profile = mkdtempSync(join(tmpdir(), 'sdb-shots-'));
  const proc = spawn(CHROME, ['--headless=new', '--hide-scrollbars', '--no-first-run', '--disable-extensions', `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let list: { type: string; webSocketDebuggerUrl: string }[] = [];
  for (let i = 0; i < 80 && !list.length; i++) {
    try {
      list = (await (await fetch(`http://127.0.0.1:${CDP}/json`)).json()) as typeof list;
    } catch {
      await sleep(250);
    }
  }
  const ws = new WebSocket(list.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const waits = new Map<number, (m: { result?: Record<string, unknown> }) => void>();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number; result?: Record<string, unknown> };
    if (m.id && waits.has(m.id)) {
      waits.get(m.id)!(m);
      waits.delete(m.id);
    }
  });
  const send: Cdp['send'] = (method, params = {}) =>
    new Promise((r) => {
      const i = ++id;
      waits.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const ev: Cdp['ev'] = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return (r.result?.result as { value: never } | undefined)?.value as never;
  };
  await send('Page.enable');
  return { cdp: { send, ev, close: () => ws.close() }, proc, profile };
}

async function shot(cdp: Cdp, file: string, clipSelector?: string) {
  let clip: Record<string, number> | undefined;
  if (clipSelector) {
    const r = await cdp.ev<{ x: number; y: number; width: number; height: number }>(
      `(() => { const b = document.querySelector(${JSON.stringify(clipSelector)}).getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`,
    );
    clip = { ...r, scale: 1 };
  }
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip, captureBeyondViewport: true } : {}) });
  writeFileSync(join(OUT, file), Buffer.from(String(r.result?.data), 'base64'));
  console.log(`  ${OUT}/${file}`);
}

async function viewport(cdp: Cdp, width: number, height: number, mobile = false) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
}

async function open(cdp: Cdp, url: string) {
  await cdp.send('Page.navigate', { url });
  await sleep(1500);
}

const selectClient = (cdp: Cdp, n: number) =>
  cdp.ev(`(() => { const s = document.getElementById('clientSel'); while (s.options.length < ${n}) document.getElementById('newClient').click(); s.value = '${n}'; s.dispatchEvent(new Event('change')); return true; })()`);

const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/main.ts', '--demo'], {
  env: { ...process.env, DEMO_PORT: String(PORT), DB_PATH: ':memory:' },
  stdio: 'inherit',
});
mkdirSync(OUT, { recursive: true });
const { cdp, proc, profile } = await chrome();
try {
  for (let i = 0; i < 40; i++) {
    if (await fetch(base + '/config').then((r) => r.ok, () => false)) break;
    await sleep(250);
  }
  await scenario();
  // Anna's ticket: operator Мария answers from the group (reply to the card), Anna writes back.
  await post('/api/desk/message', { operator: 'maria', replyTo: await lastCard(), text: 'Анна, простите! Уже везём горячую «Маргариту», курьер будет минут через 20. «Пепперони» оставьте себе 🙂' });
  await post('/api/client/message', { client: 1, name: 'Анна', text: 'Спасибо, ждём!' });

  await viewport(cdp, 1440, 900);
  await open(cdp, base);
  await shot(cdp, '01-overview.png');

  await selectClient(cdp, 3);
  await sleep(300);
  await cdp.ev(`document.getElementById('clientFeed').scrollTop = 1e6`);
  await shot(cdp, '03-rating.png', '#client');

  await cdp.ev(`(async () => { const P = (b) => fetch('/api/desk/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operator: 'maria', ...b }) }); await P({ text: '/open' }); await new Promise((r) => setTimeout(r, 300)); await P({ text: '/stats' }); await new Promise((r) => setTimeout(r, 500)); return true; })()`);
  await shot(cdp, '04-commands.png', '#desk');

  await viewport(cdp, 390, 844, true);
  await open(cdp, base);
  await selectClient(cdp, 1);
  await sleep(300);
  await cdp.ev(`document.getElementById('clientFeed').scrollTop = 0`);
  await shot(cdp, '02-form-mobile.png', '#client');

  await viewport(cdp, 900, 1240);
  await open(cdp, pathToFileURL(resolve('out/qr/cards.html')).href);
  await shot(cdp, '05-qr-card.png', '.card');
} finally {
  cdp.close();
  proc.kill();
  server.kill();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
}
