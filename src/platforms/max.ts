import { log } from '../log.ts';
import type { InEvent, OutMessage, Photo, Transport, UserInfo } from '../core/types.ts';
import { ApiError, sleep, Throttle, withRetry } from './throttle.ts';

/**
 * MAX Bot API (https://dev.max.ru/docs-api), raw HTTP.
 * Base platform-api2.max.ru, token in the Authorization header (query tokens are no longer accepted).
 * Limits: 30 rps overall, 2 messages/s per chat, 4000 chars per text.
 */

interface MaxUser {
  user_id: number;
  first_name?: string;
  last_name?: string;
  username?: string | null;
  name?: string;
  is_bot?: boolean;
}
interface MaxAttachment {
  type: string;
  payload?: { url?: string; token?: string; photo_id?: number; vcf_info?: string; max_info?: MaxUser };
}
export interface MaxMessage {
  sender?: MaxUser;
  recipient: { chat_id: number | null; chat_type: 'dialog' | 'chat' | 'channel'; user_id?: number | null };
  timestamp: number;
  link?: { type: 'reply' | 'forward'; message?: { mid?: string } } | null;
  body?: { mid: string; seq?: number; text?: string | null; attachments?: MaxAttachment[] | null } | null;
}
export type MaxUpdate =
  | { update_type: 'message_created'; timestamp: number; message: MaxMessage }
  | { update_type: 'message_callback'; timestamp: number; callback: { callback_id: string; payload?: string; user: MaxUser }; message: MaxMessage | null }
  | { update_type: 'bot_started'; timestamp: number; chat_id: number; user: MaxUser; payload?: string | null }
  | { update_type: 'bot_added'; timestamp: number; chat_id: number; user: MaxUser; is_channel?: boolean }
  | { update_type: string; timestamp: number };

const userOf = (u: MaxUser | undefined): UserInfo => ({
  id: String(u?.user_id ?? 0),
  name: [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.name || 'Без имени',
  username: u?.username ?? undefined,
});

/** Pulls the phone out of a vCard (TEL line). */
export function phoneFromVcf(vcf: string): string | null {
  const m = /^TEL[^:\n]*:(.+)$/im.exec(vcf.replace(/\\r\\n/g, '\n'));
  return m?.[1]?.trim() ?? null;
}

/** Pure translation of a MAX update into a desk event (exported for tests). */
export function normalizeMax(u: MaxUpdate): InEvent | null {
  switch (u.update_type) {
    case 'bot_started': {
      const s = u as Extract<MaxUpdate, { update_type: 'bot_started' }>;
      return { kind: 'start', platform: 'max', chatId: String(s.chat_id), user: userOf(s.user), payload: s.payload ?? undefined };
    }
    case 'bot_added': {
      const a = u as Extract<MaxUpdate, { update_type: 'bot_added' }>;
      if (a.is_channel) return null;
      return { kind: 'added_to_group', platform: 'max', chatId: String(a.chat_id), user: userOf(a.user) };
    }
    case 'message_callback': {
      const c = u as Extract<MaxUpdate, { update_type: 'message_callback' }>;
      if (!c.message?.recipient.chat_id || !c.callback.payload) return null;
      return {
        kind: 'button',
        platform: 'max',
        chatId: String(c.message.recipient.chat_id),
        chatType: c.message.recipient.chat_type === 'dialog' ? 'private' : 'group',
        user: userOf(c.callback.user),
        data: c.callback.payload,
        callbackId: c.callback.callback_id,
        messageId: c.message.body?.mid,
      };
    }
    case 'message_created': {
      const m = (u as Extract<MaxUpdate, { update_type: 'message_created' }>).message;
      if (!m.sender || m.sender.is_bot || m.recipient.chat_type === 'channel' || m.recipient.chat_id == null || !m.body) return null;
      const base = { platform: 'max' as const, chatId: String(m.recipient.chat_id), user: userOf(m.sender) };
      const isPrivate = m.recipient.chat_type === 'dialog';
      const atts = m.body.attachments ?? [];
      const contact = atts.find((a) => a.type === 'contact');
      if (isPrivate && contact?.payload?.vcf_info) {
        const phone = phoneFromVcf(contact.payload.vcf_info);
        if (phone) return { ...base, kind: 'contact', phone };
      }
      const text = m.body.text ?? '';
      if (isPrivate) {
        const start = /^\/start(?:\s+(\S+))?/.exec(text);
        if (start) return { ...base, kind: 'start', payload: start[1] };
      }
      const photos: Photo[] = atts.filter((a) => a.type === 'image' && a.payload?.url).map((a) => ({ ref: a.payload!.url!, platform: 'max' as const }));
      if (!text && !photos.length) return null;
      return {
        ...base,
        kind: 'message',
        chatType: isPrivate ? 'private' : 'group',
        messageId: m.body.mid,
        text,
        photos,
        replyTo: m.link?.type === 'reply' ? m.link.message?.mid : undefined,
      };
    }
    default:
      return null;
  }
}

/** Builds the message body attachments: inline keyboard (with request_contact when asked). Exported for tests. */
export function maxKeyboard(msg: OutMessage): Record<string, unknown>[] {
  const rows: Record<string, unknown>[][] = (msg.buttons ?? []).map((row) => row.map((b) => ({ type: 'callback', text: b.text, payload: b.data })));
  if (msg.requestContact) rows.push([{ type: 'request_contact', text: '📱 Отправить мой номер' }]);
  return rows.length ? [{ type: 'inline_keyboard', payload: { buttons: rows } }] : [];
}

/** Finds the first "token" string in the upload response (documented as photos.<id>.token). */
export function findToken(o: unknown): string | null {
  if (!o || typeof o !== 'object') return null;
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (k === 'token' && typeof v === 'string') return v;
    const t = findToken(v);
    if (t) return t;
  }
  return null;
}

export class MaxTransport implements Transport {
  readonly platform = 'max' as const;
  private readonly token: string;
  private readonly api: string;
  private readonly throttle = new Throttle(550);
  private running = false;
  private marker: number | null = null;

  constructor(token: string, api = 'https://platform-api2.max.ru') {
    this.token = token;
    this.api = api;
  }

  private async call<T>(method: 'GET' | 'POST' | 'PUT', path: string, query: Record<string, string | number | undefined> = {}, body?: unknown): Promise<T> {
    const url = new URL(path, this.api);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    const res = await fetch(url, {
      method,
      headers: { Authorization: this.token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const j = (await res.json().catch(() => ({}))) as T & { success?: boolean; code?: string; message?: string };
    // Some methods answer 200 with success:false, others use 4xx with {code, message}.
    if (!res.ok || j.success === false) {
      throw new ApiError(`MAX ${method} ${path}: ${j.code ?? res.status} ${j.message ?? ''}`.trim(), res.ok ? 400 : res.status, res.status === 429 ? 1 : null);
    }
    return j;
  }

  private async uploadImage(file: { bytes: Uint8Array; mime: string }): Promise<string> {
    const { url } = await this.call<{ url: string }>('POST', '/uploads', { type: 'image' });
    const form = new FormData();
    form.append('data', new Blob([file.bytes], { type: file.mime }), 'photo.jpg');
    const res = await fetch(url, { method: 'POST', body: form });
    if (!res.ok) throw new Error(`MAX image upload: HTTP ${res.status}`);
    const token = findToken(await res.json());
    if (!token) throw new Error('MAX image upload: no token in response');
    return token;
  }

  async send(chatId: string, msg: OutMessage): Promise<string> {
    const attachments = maxKeyboard(msg);
    if (msg.photo) attachments.unshift({ type: 'image', payload: { token: await this.uploadImage(msg.photo) } });
    const body: Record<string, unknown> = { text: msg.text.slice(0, 4000) };
    if (attachments.length) body.attachments = attachments;
    if (msg.replyTo) body.link = { type: 'reply', mid: msg.replyTo };
    return this.throttle.run(chatId, async () => {
      // A just-uploaded file may not be processed yet ("attachment.not.ready"): back off and retry.
      for (let i = 0; ; i++) {
        try {
          const r = await withRetry(() => this.call<{ message: MaxMessage }>('POST', '/messages', { chat_id: chatId }, body));
          return r.message.body?.mid ?? '';
        } catch (err) {
          if (i < 4 && /attachment\.not\.ready/.test((err as Error).message)) await sleep(500 * 2 ** i);
          else throw err;
        }
      }
    });
  }

  async edit(chatId: string, messageId: string, msg: OutMessage): Promise<void> {
    await this.throttle.run(chatId, () =>
      withRetry(() => this.call('PUT', '/messages', { message_id: messageId }, { text: msg.text.slice(0, 4000), attachments: maxKeyboard(msg) })),
    );
  }

  async answer(callbackId: string, toast?: string): Promise<void> {
    // The answer body must carry a message or a notification; without a toast there is nothing to say.
    if (!toast) return;
    await this.call('POST', '/answers', { callback_id: callbackId }, { notification: toast }).catch((err: Error) => log.warn(err.message));
  }

  async download(photo: Photo): Promise<{ bytes: Uint8Array; mime: string }> {
    const res = await fetch(photo.ref);
    if (!res.ok) throw new Error(`MAX image download: HTTP ${res.status}`);
    return { bytes: new Uint8Array(await res.arrayBuffer()), mime: res.headers.get('content-type') ?? 'image/jpeg' };
  }

  async start(onEvent: (e: InEvent) => Promise<void>): Promise<void> {
    const me = await this.call<{ username?: string; first_name?: string }>('GET', '/me');
    log.info(`MAX: ${me.username ?? me.first_name} is up (long polling)`);
    this.running = true;
    void (async () => {
      while (this.running) {
        try {
          const r = await this.call<{ updates: MaxUpdate[]; marker: number | null }>('GET', '/updates', {
            timeout: 30,
            limit: 100,
            marker: this.marker ?? undefined,
            types: 'message_created,message_callback,bot_started,bot_added',
          });
          if (r.marker != null) this.marker = r.marker;
          for (const u of r.updates) {
            const e = normalizeMax(u);
            if (e) await onEvent(e).catch((err: Error) => log.error(`max event: ${err.stack ?? err.message}`));
          }
        } catch (err) {
          log.warn(`MAX polling: ${(err as Error).message}`);
          await sleep(3000);
        }
      }
    })();
  }

  async stop(): Promise<void> {
    this.running = false;
  }
}
