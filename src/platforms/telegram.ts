import { log } from '../log.ts';
import type { InEvent, OutMessage, Photo, Transport } from '../core/types.ts';
import { ApiError, sleep, Throttle, withRetry } from './throttle.ts';

interface TgUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  is_bot?: boolean;
}
interface TgChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
}
export interface TgMessage {
  message_id: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  caption?: string;
  photo?: { file_id: string; width: number; height: number }[];
  contact?: { phone_number: string; user_id?: number };
  reply_to_message?: { message_id: number };
  migrate_to_chat_id?: number;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: { id: string; from: TgUser; message?: TgMessage; data?: string };
  my_chat_member?: { chat: TgChat; from: TgUser; new_chat_member: { status: string } };
}

const userOf = (u: TgUser | undefined) => ({
  id: String(u?.id ?? 0),
  name: [u?.first_name, u?.last_name].filter(Boolean).join(' ') || 'Без имени',
  username: u?.username,
});

/** Pure translation of a Telegram update into a desk event (exported for tests). */
export function normalizeTelegram(u: TgUpdate): InEvent | null {
  if (u.my_chat_member) {
    const m = u.my_chat_member;
    const isGroup = m.chat.type === 'group' || m.chat.type === 'supergroup';
    if (isGroup && ['member', 'administrator'].includes(m.new_chat_member.status)) {
      return { kind: 'added_to_group', platform: 'telegram', chatId: String(m.chat.id), user: userOf(m.from), title: m.chat.title };
    }
    return null;
  }
  if (u.callback_query) {
    const q = u.callback_query;
    if (!q.message || !q.data) return null;
    return {
      kind: 'button',
      platform: 'telegram',
      chatId: String(q.message.chat.id),
      chatType: q.message.chat.type === 'private' ? 'private' : 'group',
      user: userOf(q.from),
      data: q.data,
      callbackId: q.id,
      messageId: String(q.message.message_id),
    };
  }
  const m = u.message;
  if (!m || m.chat.type === 'channel' || m.from?.is_bot) return null;
  if (m.migrate_to_chat_id) {
    log.warn(`Telegram group ${m.chat.id} became a supergroup ${m.migrate_to_chat_id}: update DESK_CHAT_ID`);
    return null;
  }
  const base = { platform: 'telegram' as const, chatId: String(m.chat.id), user: userOf(m.from) };
  const isPrivate = m.chat.type === 'private';
  if (isPrivate && m.contact) return { ...base, kind: 'contact', phone: m.contact.phone_number };
  const text = m.text ?? m.caption ?? '';
  if (isPrivate) {
    const start = /^\/start(?:\s+(\S+))?/.exec(text);
    if (start) return { ...base, kind: 'start', payload: start[1] };
  }
  const photos: Photo[] = [];
  if (m.photo?.length) {
    const biggest = m.photo.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
    photos.push({ ref: biggest.file_id, platform: 'telegram' });
  }
  if (!text && !photos.length) return null;
  return {
    ...base,
    kind: 'message',
    chatType: isPrivate ? 'private' : 'group',
    messageId: String(m.message_id),
    text: text.replace(/^(\/\w+)@\w+/, '$1'),
    photos,
    replyTo: m.reply_to_message ? String(m.reply_to_message.message_id) : undefined,
  };
}

/** Builds reply_markup for a message (exported for tests). */
export function telegramMarkup(msg: OutMessage): Record<string, unknown> | undefined {
  if (msg.buttons?.length) return { inline_keyboard: msg.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) };
  if (msg.requestContact) return { keyboard: [[{ text: '📱 Отправить мой номер', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };
  if (msg.removeKeyboard) return { remove_keyboard: true };
  return undefined;
}

export class TelegramTransport implements Transport {
  readonly platform = 'telegram' as const;
  private readonly token: string;
  private readonly api: string;
  private readonly throttle = new Throttle(1100);
  private running = false;
  private offset = 0;

  constructor(token: string, api = 'https://api.telegram.org') {
    this.token = token;
    this.api = api;
  }

  private async call<T>(method: string, body: Record<string, unknown> | FormData, signal?: AbortSignal): Promise<T> {
    const isForm = body instanceof FormData;
    const res = await fetch(`${this.api}/bot${this.token}/${method}`, {
      method: 'POST',
      headers: isForm ? undefined : { 'content-type': 'application/json' },
      body: isForm ? body : JSON.stringify(body),
      signal,
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } };
    if (!j.ok) throw new ApiError(`Telegram ${method}: ${j.description ?? res.status}`, res.status, j.parameters?.retry_after ?? null);
    return j.result as T;
  }

  async send(chatId: string, msg: OutMessage): Promise<string> {
    return this.throttle.run(chatId, () =>
      withRetry(async () => {
        const common: Record<string, unknown> = { chat_id: chatId };
        const markup = telegramMarkup(msg);
        if (markup) common.reply_markup = markup;
        if (msg.replyTo) common.reply_parameters = { message_id: Number(msg.replyTo), allow_sending_without_reply: true };
        if (msg.photo) {
          const form = new FormData();
          for (const [k, v] of Object.entries(common)) form.append(k, typeof v === 'string' ? v : JSON.stringify(v));
          form.append('caption', msg.text.slice(0, 1024));
          form.append('photo', new Blob([msg.photo.bytes], { type: msg.photo.mime }), 'photo.jpg');
          const r = await this.call<TgMessage>('sendPhoto', form);
          return String(r.message_id);
        }
        const r = await this.call<TgMessage>('sendMessage', { ...common, text: msg.text.slice(0, 4096) });
        return String(r.message_id);
      }),
    );
  }

  async edit(chatId: string, messageId: string, msg: OutMessage): Promise<void> {
    await this.throttle.run(chatId, () =>
      withRetry(() =>
        this.call('editMessageText', {
          chat_id: chatId,
          message_id: Number(messageId),
          text: msg.text.slice(0, 4096),
          reply_markup: { inline_keyboard: (msg.buttons ?? []).map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) },
        }),
      ).catch((err: Error) => {
        if (!/message is not modified/.test(err.message)) throw err;
      }),
    );
  }

  async answer(callbackId: string, toast?: string): Promise<void> {
    await this.call('answerCallbackQuery', { callback_query_id: callbackId, ...(toast ? { text: toast } : {}) }).catch((err: Error) =>
      log.warn(err.message),
    );
  }

  async download(photo: Photo): Promise<{ bytes: Uint8Array; mime: string }> {
    const f = await this.call<{ file_path?: string }>('getFile', { file_id: photo.ref });
    if (!f.file_path) throw new Error('Telegram getFile: no file_path');
    const res = await fetch(`${this.api}/file/bot${this.token}/${f.file_path}`);
    if (!res.ok) throw new Error(`Telegram file download: HTTP ${res.status}`);
    return { bytes: new Uint8Array(await res.arrayBuffer()), mime: res.headers.get('content-type') ?? 'image/jpeg' };
  }

  async start(onEvent: (e: InEvent) => Promise<void>): Promise<void> {
    const me = await this.call<TgUser>('getMe', {});
    log.info(`Telegram: @${me.username} is up (long polling)`);
    this.running = true;
    void (async () => {
      while (this.running) {
        try {
          const updates = await this.call<TgUpdate[]>('getUpdates', {
            offset: this.offset,
            timeout: 30,
            allowed_updates: ['message', 'callback_query', 'my_chat_member'],
          });
          for (const u of updates) {
            this.offset = u.update_id + 1;
            const e = normalizeTelegram(u);
            if (e) await onEvent(e).catch((err: Error) => log.error(`telegram event: ${err.stack ?? err.message}`));
          }
        } catch (err) {
          log.warn(`Telegram polling: ${(err as Error).message}`);
          await sleep(3000);
        }
      }
    })();
  }

  async stop(): Promise<void> {
    this.running = false;
  }
}
