import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PlatformId, Ticket, TicketStatus } from './types.ts';

export interface Session {
  step: string;
  data: Record<string, unknown>;
}

interface TicketRow {
  id: number;
  platform: string;
  chat_id: string;
  user_name: string;
  point: string | null;
  order_no: string | null;
  phone: string;
  delivery: number;
  address: string | null;
  problem: string;
  status: string;
  operator: string | null;
  card_message_id: string | null;
  created_at: number;
  first_reply_at: number | null;
  closed_at: number | null;
  rating: number | null;
}

function toTicket(r: TicketRow): Ticket {
  return {
    id: r.id,
    platform: r.platform as PlatformId,
    chatId: r.chat_id,
    userName: r.user_name,
    point: r.point,
    orderNo: r.order_no,
    phone: r.phone,
    delivery: r.delivery === 1,
    address: r.address,
    problem: r.problem,
    status: r.status as TicketStatus,
    operator: r.operator,
    cardMessageId: r.card_message_id,
    createdAt: r.created_at,
    firstReplyAt: r.first_reply_at,
    closedAt: r.closed_at,
    rating: r.rating,
  };
}

export type NewTicket = Pick<Ticket, 'platform' | 'chatId' | 'userName' | 'point' | 'orderNo' | 'phone' | 'delivery' | 'address' | 'problem'>;

export interface Stats {
  total: number;
  open: number;
  inWork: number;
  closed: number;
  avgFirstReplySec: number | null;
  avgRating: number | null;
  rated: number;
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS sessions (
        platform TEXT NOT NULL, chat_id TEXT NOT NULL,
        step TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY (platform, chat_id)
      );
      CREATE TABLE IF NOT EXISTS tickets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT NOT NULL, chat_id TEXT NOT NULL, user_name TEXT NOT NULL,
        point TEXT, order_no TEXT, phone TEXT NOT NULL, delivery INTEGER NOT NULL,
        address TEXT, problem TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open', operator TEXT, card_message_id TEXT,
        created_at INTEGER NOT NULL, first_reply_at INTEGER, closed_at INTEGER, rating INTEGER
      );
      CREATE INDEX IF NOT EXISTS tickets_client ON tickets (platform, chat_id, status);
      -- Every desk message tied to a ticket (the card and relayed customer messages),
      -- so an operator can answer by replying to any of them.
      CREATE TABLE IF NOT EXISTS desk_links (
        message_id TEXT PRIMARY KEY, ticket_id INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
  }

  getSession(platform: PlatformId, chatId: string): Session | null {
    const r = this.db.prepare('SELECT step, data FROM sessions WHERE platform = ? AND chat_id = ?').get(platform, chatId) as
      | { step: string; data: string }
      | undefined;
    return r ? { step: r.step, data: JSON.parse(r.data) as Record<string, unknown> } : null;
  }

  setSession(platform: PlatformId, chatId: string, s: Session): void {
    this.db
      .prepare(
        `INSERT INTO sessions (platform, chat_id, step, data, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (platform, chat_id) DO UPDATE SET step = excluded.step, data = excluded.data, updated_at = excluded.updated_at`,
      )
      .run(platform, chatId, s.step, JSON.stringify(s.data), Date.now());
  }

  clearSession(platform: PlatformId, chatId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE platform = ? AND chat_id = ?').run(platform, chatId);
  }

  createTicket(t: NewTicket, now = Date.now()): Ticket {
    const r = this.db
      .prepare(
        `INSERT INTO tickets (platform, chat_id, user_name, point, order_no, phone, delivery, address, problem, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(t.platform, t.chatId, t.userName, t.point, t.orderNo, t.phone, t.delivery ? 1 : 0, t.address, t.problem, now) as unknown as TicketRow;
    return toTicket(r);
  }

  getTicket(id: number): Ticket | null {
    const r = this.db.prepare('SELECT * FROM tickets WHERE id = ?').get(id) as TicketRow | undefined;
    return r ? toTicket(r) : null;
  }

  /** The customer's latest ticket that is not closed. */
  activeTicketFor(platform: PlatformId, chatId: string): Ticket | null {
    const r = this.db
      .prepare(`SELECT * FROM tickets WHERE platform = ? AND chat_id = ? AND status != 'closed' ORDER BY id DESC LIMIT 1`)
      .get(platform, chatId) as TicketRow | undefined;
    return r ? toTicket(r) : null;
  }

  openTickets(): Ticket[] {
    return (this.db.prepare(`SELECT * FROM tickets WHERE status != 'closed' ORDER BY id`).all() as unknown as TicketRow[]).map(toTicket);
  }

  setCard(id: number, messageId: string): void {
    this.db.prepare('UPDATE tickets SET card_message_id = ? WHERE id = ?').run(messageId, id);
    this.link(messageId, id);
  }

  take(id: number, operator: string): void {
    this.db.prepare(`UPDATE tickets SET status = 'in_work', operator = ? WHERE id = ? AND status != 'closed'`).run(operator, id);
  }

  markReplied(id: number, operator: string, now = Date.now()): void {
    this.db
      .prepare(
        `UPDATE tickets SET first_reply_at = COALESCE(first_reply_at, ?), operator = COALESCE(operator, ?),
         status = CASE WHEN status = 'open' THEN 'in_work' ELSE status END WHERE id = ?`,
      )
      .run(now, operator, id);
  }

  closeTicket(id: number, operator: string, now = Date.now()): boolean {
    const r = this.db
      .prepare(`UPDATE tickets SET status = 'closed', closed_at = ?, operator = COALESCE(operator, ?) WHERE id = ? AND status != 'closed'`)
      .run(now, operator, id);
    return Number(r.changes) > 0;
  }

  /** Stores the first rating only. Returns false if the ticket was already rated. */
  rate(id: number, rating: number): boolean {
    const r = this.db.prepare('UPDATE tickets SET rating = ? WHERE id = ? AND rating IS NULL').run(rating, id);
    return Number(r.changes) > 0;
  }

  link(messageId: string, ticketId: number): void {
    this.db.prepare('INSERT OR REPLACE INTO desk_links (message_id, ticket_id) VALUES (?, ?)').run(messageId, ticketId);
  }

  ticketByDeskMessage(messageId: string): Ticket | null {
    const r = this.db.prepare('SELECT ticket_id FROM desk_links WHERE message_id = ?').get(messageId) as { ticket_id: number } | undefined;
    return r ? this.getTicket(r.ticket_id) : null;
  }

  stats(since: number): Stats {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
          SUM(status = 'open') AS open, SUM(status = 'in_work') AS in_work, SUM(status = 'closed') AS closed,
          AVG(CASE WHEN first_reply_at IS NOT NULL THEN (first_reply_at - created_at) / 1000.0 END) AS avg_reply,
          AVG(rating) AS avg_rating, COUNT(rating) AS rated
         FROM tickets WHERE created_at >= ?`,
      )
      .get(since) as Record<string, number | null>;
    return {
      total: Number(r.total ?? 0),
      open: Number(r.open ?? 0),
      inWork: Number(r.in_work ?? 0),
      closed: Number(r.closed ?? 0),
      avgFirstReplySec: r.avg_reply == null ? null : Number(r.avg_reply),
      avgRating: r.avg_rating == null ? null : Number(r.avg_rating),
      rated: Number(r.rated ?? 0),
    };
  }

  getKv(k: string): string | null {
    const r = this.db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as { v: string } | undefined;
    return r?.v ?? null;
  }

  setKv(k: string, v: string): void {
    this.db.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').run(k, v);
  }

  close(): void {
    this.db.close();
  }
}
