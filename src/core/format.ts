import type { DeskSettings } from '../config.ts';
import type { Stats } from './store.ts';
import type { PlatformId, Ticket } from './types.ts';

export const PLATFORM_LABEL: Record<PlatformId, string> = { telegram: 'Telegram', max: 'MAX', demo: 'Веб-чат' };

/** Normalizes a Russian phone to +7XXXXXXXXXX; other countries are kept as +digits. Null if it does not look like a phone. */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  if (digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))) return `+7${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('9')) return `+7${digits}`;
  if (input.trim().startsWith('+') && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return null;
}

export function pointLabel(settings: DeskSettings, point: string | null): string | null {
  if (!point) return null;
  return settings.points[point] ?? point;
}

const STATUS_LABEL = { open: '🟡 новое', in_work: '🔵 в работе', closed: '✅ закрыто' } as const;

export function ticketCard(t: Ticket, settings: DeskSettings): string {
  const lines = [`🔔 Обращение №${t.id} · ${PLATFORM_LABEL[t.platform]}`];
  const point = pointLabel(settings, t.point);
  if (point) lines.push(`Точка: ${point}`);
  lines.push(`Клиент: ${t.userName}`);
  lines.push(`Телефон: ${t.phone}`);
  lines.push(`Заказ: ${t.orderNo ?? 'не указан'}`);
  lines.push(t.delivery ? `Доставка: ${t.address ?? '—'}` : 'Получение: в зале / самовывоз');
  lines.push('', `Проблема: ${t.problem}`, '');
  let status: string = STATUS_LABEL[t.status];
  if (t.operator && t.status !== 'open') status += ` — ${t.operator}`;
  lines.push(`Статус: ${status}`);
  if (t.rating != null) lines.push(`Оценка клиента: ${'★'.repeat(t.rating)}${'☆'.repeat(5 - t.rating)}`);
  if (t.status !== 'closed') lines.push('', '↩️ Ответьте на это сообщение, чтобы написать клиенту.');
  return lines.join('\n');
}

export function cardButtons(t: Ticket) {
  if (t.status === 'closed') return [];
  const row = [];
  if (t.status === 'open') row.push({ text: '✋ Взять в работу', data: `take:${t.id}` });
  row.push({ text: '✅ Закрыть', data: `close:${t.id}` });
  return [row];
}

export function summary(d: FormAnswers, settings: DeskSettings): string {
  const lines = ['Проверьте, пожалуйста:', ''];
  const point = pointLabel(settings, d.point ?? null);
  if (point) lines.push(`Точка: ${point}`);
  lines.push(`Заказ: ${d.orderNo ?? 'не указан'}`);
  lines.push(`Телефон: ${d.phone ?? '—'}`);
  lines.push(d.delivery ? `Адрес доставки: ${d.address ?? '—'}` : 'Получение: в зале / самовывоз');
  lines.push(`Проблема: ${d.problem ?? ''}${d.photos?.length ? ` (+ фото: ${d.photos.length})` : ''}`);
  return lines.join('\n');
}

export interface FormAnswers {
  point?: string | null;
  orderNo?: string | null;
  phone?: string;
  delivery?: boolean;
  address?: string;
  problem?: string;
  photos?: { ref: string; platform: PlatformId }[];
}

export function minutes(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} с`;
  if (sec < 3600) return `${Math.round(sec / 60)} мин`;
  return `${(sec / 3600).toFixed(1)} ч`;
}

export function statsText(day: Stats, week: Stats): string {
  const one = (title: string, s: Stats) =>
    [
      `${title}: обращений ${s.total} (новых ${s.open}, в работе ${s.inWork}, закрыто ${s.closed})`,
      `  первый ответ в среднем: ${s.avgFirstReplySec == null ? '—' : minutes(s.avgFirstReplySec)}`,
      `  оценка: ${s.avgRating == null ? '—' : `${s.avgRating.toFixed(1)} из 5 (${s.rated})`}`,
    ].join('\n');
  return `📊 Статистика\n\n${one('За 24 часа', day)}\n\n${one('За 7 дней', week)}`;
}

export function openList(tickets: Ticket[], now: number): string {
  if (!tickets.length) return 'Открытых обращений нет 🎉';
  return [
    `Открытые обращения (${tickets.length}):`,
    ...tickets.map((t) => {
      const ago = minutes((now - t.createdAt) / 1000);
      const who = t.status === 'in_work' && t.operator ? ` — ${t.operator}` : '';
      return `№${t.id} · ${STATUS_LABEL[t.status]}${who} · ${ago} назад · ${t.problem.slice(0, 40)}`;
    }),
  ].join('\n');
}
