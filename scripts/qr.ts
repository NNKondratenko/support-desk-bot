/**
 * Printable QR cards, one per point: out/qr/<point>.svg + out/qr/cards.html (A6 cards ready to print).
 * Deep links: Telegram https://t.me/<bot>?start=<point>, MAX https://max.ru/<bot>?start=<point>.
 *
 *   TELEGRAM_BOT_USERNAME=my_support_bot MAX_BOT_USERNAME=my_support_bot npm run qr
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { parse } from 'yaml';
import { parseSettings } from '../src/config.ts';

const settings = parseSettings(parse(readFileSync(process.env.DESK_CONFIG ?? 'config/desk.yaml', 'utf8')));
const tg = process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '') || 'your_support_bot';
const max = process.env.MAX_BOT_USERNAME?.replace(/^@/, '') || '';
const out = 'out/qr';
mkdirSync(out, { recursive: true });

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const cards: string[] = [];

for (const [key, label] of Object.entries(settings.points)) {
  const links = [{ name: 'Telegram', url: `https://t.me/${tg}?start=${key}` }];
  if (max) links.push({ name: 'MAX', url: `https://max.ru/${max}?start=${key}` });
  const svgs: string[] = [];
  for (const l of links) {
    const svg = await QRCode.toString(l.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#1d2330', light: '#ffffff' } });
    writeFileSync(`${out}/${key}-${l.name.toLowerCase()}.svg`, svg);
    svgs.push(`<figure>${svg}<figcaption>${l.name}</figcaption></figure>`);
  }
  cards.push(`<section class="card">
  <p class="brand">${esc(settings.brand)}</p>
  <h2>Что-то не так с заказом?</h2>
  <p class="lead">Наведите камеру — оператор ответит прямо в мессенджере.</p>
  <div class="codes">${svgs.join('')}</div>
  <p class="point">${esc(label)}</p>
</section>`);
  console.log(`${key}: ${links.map((l) => l.url).join('  ')}`);
}

writeFileSync(
  `${out}/cards.html`,
  `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>QR-карточки</title><style>
  @page { size: A6; margin: 0; }
  body { margin: 0; font-family: system-ui, "Segoe UI", sans-serif; background: #eee; color: #1d2330; }
  .card { width: 105mm; height: 148mm; background: #fff; margin: 8mm auto; padding: 10mm 9mm; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; text-align: center; page-break-after: always; }
  .brand { margin: 0; font-weight: 700; letter-spacing: .04em; color: #e2552d; text-transform: uppercase; font-size: 11pt; }
  h2 { margin: 5mm 0 2mm; font-size: 18pt; line-height: 1.15; }
  .lead { margin: 0 0 5mm; font-size: 10.5pt; color: #4a5263; }
  .codes { display: flex; gap: 5mm; justify-content: center; flex: 1; align-items: center; }
  figure { margin: 0; width: 38mm; } figure svg { width: 100%; height: auto; }
  figcaption { font-size: 9pt; font-weight: 600; margin-top: 1mm; }
  .point { margin: 4mm 0 0; font-size: 9pt; color: #6b7385; }
  @media print { body { background: #fff; } .card { margin: 0; } }
</style></head><body>${cards.join('\n')}</body></html>`,
);
console.log(`\n${Object.keys(settings.points).length} cards -> ${out}/cards.html`);
