import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { PlatformId } from './core/types.ts';

export interface DeskSettings {
  brand: string;
  points: Record<string, string>;
  hours: { from: string; to: string; tz: string } | null;
  replyPromiseMinutes: number;
}

export interface AppConfig {
  settings: DeskSettings;
  telegramToken: string | null;
  maxToken: string | null;
  /** Where operators work. Customers may come from any platform. */
  desk: { platform: PlatformId; chatId: string | null };
  dbPath: string;
  demoPort: number;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseSettings(raw: unknown): DeskSettings {
  const o = (raw ?? {}) as Record<string, unknown>;
  const brand = typeof o.brand === 'string' && o.brand.trim() ? o.brand.trim() : 'Служба поддержки';
  const points: Record<string, string> = {};
  if (o.points && typeof o.points === 'object') {
    for (const [k, v] of Object.entries(o.points as Record<string, unknown>)) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(k)) throw new Error(`points: key "${k}" must be latin letters, digits, _ or - (it goes into the deep link)`);
      points[k] = String(v);
    }
  }
  let hours: DeskSettings['hours'] = null;
  if (o.hours && typeof o.hours === 'object') {
    const h = o.hours as Record<string, unknown>;
    const from = String(h.from ?? '');
    const to = String(h.to ?? '');
    if (!HHMM.test(from) || !HHMM.test(to)) throw new Error('hours.from / hours.to must be HH:MM');
    hours = { from, to, tz: typeof h.tz === 'string' ? h.tz : 'Europe/Moscow' };
  }
  const rp = Number(o.reply_promise_minutes ?? 10);
  return { brand, points, hours, replyPromiseMinutes: Number.isFinite(rp) && rp > 0 ? rp : 10 };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const path = env.DESK_CONFIG ?? 'config/desk.yaml';
  const settings = parseSettings(parse(readFileSync(path, 'utf8')));
  const deskPlatform = (env.DESK_PLATFORM ?? 'telegram') as PlatformId;
  if (!['telegram', 'max', 'demo'].includes(deskPlatform)) throw new Error('DESK_PLATFORM must be telegram or max');
  return {
    settings,
    telegramToken: env.TELEGRAM_TOKEN?.trim() || null,
    maxToken: env.MAX_TOKEN?.trim() || null,
    desk: { platform: deskPlatform, chatId: env.DESK_CHAT_ID?.trim() || null },
    dbPath: env.DB_PATH ?? 'data/desk.db',
    demoPort: Number(env.DEMO_PORT ?? 8080),
  };
}

/** True when `now` falls inside working hours (supports overnight ranges like 18:00–02:00). */
export function isWorkingTime(hours: DeskSettings['hours'], now = new Date()): boolean {
  if (!hours) return true;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: hours.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const hh = Number(parts.find((p) => p.type === 'hour')?.value);
  const mm = Number(parts.find((p) => p.type === 'minute')?.value);
  const cur = hh * 60 + mm;
  const [fh, fm] = hours.from.split(':').map(Number) as [number, number];
  const [th, tm] = hours.to.split(':').map(Number) as [number, number];
  const from = fh * 60 + fm;
  const to = th * 60 + tm;
  return from <= to ? cur >= from && cur < to : cur >= from || cur < to;
}
