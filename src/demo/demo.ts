import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { log } from '../log.ts';
import type { Button, InEvent, OutMessage, Photo, Transport, UserInfo } from '../core/types.ts';

/**
 * Local simulator: a fake messenger with customer chats and one operators' group,
 * rendered at http://localhost:<port>. Lets you run and screenshot the whole flow without bot tokens.
 */

export const DEMO_DESK_CHAT = 'desk';

interface DemoMessage {
  id: string;
  chatId: string;
  fromBot: boolean;
  author: string;
  text: string;
  buttons?: Button[][];
  requestContact?: boolean;
  replyTo?: string;
  photo?: string;
  at: number;
}

const OPERATORS: Record<string, UserInfo> = {
  maria: { id: 'op-maria', name: 'Мария' },
  alex: { id: 'op-alex', name: 'Алексей' },
};

export function parseDataUrl(url: string): { bytes: Uint8Array; mime: string } {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!m) throw new Error('not a base64 data URL');
  return { mime: m[1]!, bytes: new Uint8Array(Buffer.from(m[2]!, 'base64')) };
}

export class DemoTransport implements Transport {
  readonly platform = 'demo' as const;
  private readonly port: number;
  private readonly points: Record<string, string>;
  private readonly messages: DemoMessage[] = [];
  private readonly sinks = new Set<ServerResponse>();
  private seq = 0;
  private server: Server | null = null;
  private onEvent: ((e: InEvent) => Promise<void>) | null = null;
  /** Serializes incoming events like a real long-polling loop does. */
  private queue: Promise<void> = Promise.resolve();

  constructor(port: number, points: Record<string, string>) {
    this.port = port;
    this.points = points;
  }

  private push(m: DemoMessage, type: 'add' | 'edit' = 'add') {
    const line = `data: ${JSON.stringify({ type, message: m })}\n\n`;
    for (const s of this.sinks) s.write(line);
  }

  private add(m: Omit<DemoMessage, 'id' | 'at'>): DemoMessage {
    const full = { ...m, id: String(++this.seq), at: Date.now() };
    this.messages.push(full);
    this.push(full);
    return full;
  }

  async send(chatId: string, msg: OutMessage): Promise<string> {
    const photo = msg.photo ? `data:${msg.photo.mime};base64,${Buffer.from(msg.photo.bytes).toString('base64')}` : undefined;
    return this.add({ chatId, fromBot: true, author: 'Бот поддержки', text: msg.text, buttons: msg.buttons, requestContact: msg.requestContact, replyTo: msg.replyTo, photo }).id;
  }

  async edit(_chatId: string, messageId: string, msg: OutMessage): Promise<void> {
    const m = this.messages.find((x) => x.id === messageId);
    if (!m) throw new Error('message not found');
    m.text = msg.text;
    m.buttons = msg.buttons;
    this.push(m, 'edit');
  }

  async answer(_callbackId: string, toast?: string): Promise<void> {
    if (toast) for (const s of this.sinks) s.write(`data: ${JSON.stringify({ type: 'toast', text: toast })}\n\n`);
  }

  async download(photo: Photo): Promise<{ bytes: Uint8Array; mime: string }> {
    return parseDataUrl(photo.ref);
  }

  private emit(e: InEvent) {
    this.queue = this.queue.then(() => this.onEvent?.(e)).catch((err: Error) => log.error(`demo event: ${err.stack ?? err.message}`));
    return this.queue;
  }

  async start(onEvent: (e: InEvent) => Promise<void>): Promise<void> {
    this.onEvent = onEvent;
    const page = readFileSync(new URL('./page.html', import.meta.url), 'utf8');
    this.server = createServer((req, res) => {
      this.route(req, res, page).catch((err: Error) => {
        log.error(`demo http: ${err.message}`);
        res.writeHead(500).end(err.message);
      });
    });
    await new Promise<void>((r) => this.server!.listen(this.port, '127.0.0.1', r));
    log.info(`Demo: open http://localhost:${this.port}`);
  }

  private async route(req: IncomingMessage, res: ServerResponse, page: string) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/config') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ points: this.points }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/messages') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(this.messages));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ type: 'init', messages: this.messages })}\n\n`);
      this.sinks.add(res);
      req.on('close', () => this.sinks.delete(res));
      return;
    }
    if (req.method !== 'POST' || !url.pathname.startsWith('/api/')) {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse((await readBody(req)) || '{}') as Record<string, string | undefined>;
    const [, , side, action] = url.pathname.split('/');
    if (side === 'client') this.clientAction(action ?? '', body);
    else if (side === 'desk') this.deskAction(action ?? '', body);
    res.writeHead(204).end();
  }

  private clientAction(action: string, b: Record<string, string | undefined>) {
    const chatId = `client-${b.client ?? '1'}`;
    const user: UserInfo = { id: chatId, name: b.name || 'Анна', username: undefined };
    const base = { platform: 'demo' as const, chatId, user };
    if (action === 'start') {
      this.add({ chatId, fromBot: false, author: user.name, text: '/start' });
      void this.emit({ ...base, kind: 'start', payload: b.payload || undefined });
    } else if (action === 'message') {
      const m = this.add({ chatId, fromBot: false, author: user.name, text: b.text ?? '', photo: b.photo });
      void this.emit({ ...base, kind: 'message', chatType: 'private', messageId: m.id, text: b.text ?? '', photos: b.photo ? [{ ref: b.photo, platform: 'demo' }] : [] });
    } else if (action === 'contact') {
      this.add({ chatId, fromBot: false, author: user.name, text: `📱 ${b.phone}` });
      void this.emit({ ...base, kind: 'contact', phone: b.phone ?? '' });
    } else if (action === 'button') {
      void this.emit({ ...base, kind: 'button', chatType: 'private', data: b.data ?? '', callbackId: `cb${++this.seq}`, messageId: b.messageId });
    }
  }

  private deskAction(action: string, b: Record<string, string | undefined>) {
    const user = OPERATORS[b.operator ?? 'maria'] ?? OPERATORS.maria!;
    const base = { platform: 'demo' as const, chatId: DEMO_DESK_CHAT, user };
    if (action === 'message') {
      const m = this.add({ chatId: DEMO_DESK_CHAT, fromBot: false, author: user.name, text: b.text ?? '', replyTo: b.replyTo, photo: b.photo });
      void this.emit({ ...base, kind: 'message', chatType: 'group', messageId: m.id, text: b.text ?? '', photos: b.photo ? [{ ref: b.photo, platform: 'demo' }] : [], replyTo: b.replyTo });
    } else if (action === 'button') {
      void this.emit({ ...base, kind: 'button', chatType: 'group', data: b.data ?? '', callbackId: `cb${++this.seq}`, messageId: b.messageId });
    }
  }

  async stop(): Promise<void> {
    for (const s of this.sinks) s.end();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 8 * 1024 * 1024) reject(new Error('body too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
