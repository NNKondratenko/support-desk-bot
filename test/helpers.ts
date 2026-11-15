import type { DeskSettings } from '../src/config.ts';
import { Desk } from '../src/core/desk.ts';
import { Store } from '../src/core/store.ts';
import type { InEvent, OutMessage, Photo, PlatformId, Transport, UserInfo } from '../src/core/types.ts';

export interface Sent {
  chatId: string;
  id: string;
  msg: OutMessage;
}

export class FakeTransport implements Transport {
  readonly platform: PlatformId;
  readonly sent: Sent[] = [];
  readonly edits: { chatId: string; messageId: string; msg: OutMessage }[] = [];
  readonly toasts: (string | undefined)[] = [];
  failFor = new Set<string>();
  private seq = 0;

  constructor(platform: PlatformId) {
    this.platform = platform;
  }
  async send(chatId: string, msg: OutMessage) {
    if (this.failFor.has(chatId)) throw new Error('Forbidden: bot was blocked by the user');
    const id = `${this.platform}-${++this.seq}`;
    this.sent.push({ chatId, id, msg });
    return id;
  }
  async edit(chatId: string, messageId: string, msg: OutMessage) {
    this.edits.push({ chatId, messageId, msg });
  }
  async answer(_id: string, toast?: string) {
    this.toasts.push(toast);
  }
  async download(p: Photo) {
    return { bytes: new TextEncoder().encode(p.ref), mime: 'image/jpeg' };
  }
  async start() {}
  async stop() {}

  to(chatId: string) {
    return this.sent.filter((s) => s.chatId === chatId);
  }
  last(chatId: string) {
    const l = this.to(chatId);
    return l[l.length - 1]!;
  }
}

export const SETTINGS: DeskSettings = {
  brand: 'Пицца «Тест»',
  points: { lenina: 'ул. Ленина, 10' },
  hours: null,
  replyPromiseMinutes: 10,
};

export const ANNA: UserInfo = { id: '100', name: 'Анна', username: 'anna' };
export const MARIA: UserInfo = { id: '900', name: 'Мария' };
export const ALEX: UserInfo = { id: '901', name: 'Алексей' };
export const DESK_CHAT = '-1001';

export function setup(opts: { clientPlatform?: PlatformId; deskPlatform?: PlatformId; settings?: DeskSettings; now?: () => number } = {}) {
  const clientPlatform = opts.clientPlatform ?? 'telegram';
  const deskPlatform = opts.deskPlatform ?? 'telegram';
  const transports = new Map<PlatformId, FakeTransport>();
  for (const p of new Set([clientPlatform, deskPlatform])) transports.set(p, new FakeTransport(p));
  const store = new Store(':memory:');
  const desk = new Desk({
    store,
    settings: opts.settings ?? SETTINGS,
    transports: [...transports.values()],
    desk: { platform: deskPlatform, chatId: DESK_CHAT },
    now: opts.now,
  });
  const client = transports.get(clientPlatform)!;
  const ops = transports.get(deskPlatform)!;
  let mid = 0;
  const C = '100';
  const api = {
    store,
    desk,
    client,
    ops,
    C,
    start: (payload?: string) => desk.handle({ kind: 'start', platform: clientPlatform, chatId: C, user: ANNA, payload }),
    say: (text: string, photos: Photo[] = []) =>
      desk.handle({ kind: 'message', platform: clientPlatform, chatId: C, user: ANNA, chatType: 'private', messageId: `c${++mid}`, text, photos }),
    contact: (phone: string) => desk.handle({ kind: 'contact', platform: clientPlatform, chatId: C, user: ANNA, phone }),
    press: (data: string) =>
      desk.handle({ kind: 'button', platform: clientPlatform, chatId: C, user: ANNA, chatType: 'private', data, callbackId: `cb${++mid}` }),
    opSay: (text: string, replyTo?: string, user = MARIA, photos: Photo[] = []) =>
      desk.handle({ kind: 'message', platform: deskPlatform, chatId: DESK_CHAT, user, chatType: 'group', messageId: `o${++mid}`, text, photos, replyTo }),
    opPress: (data: string, user = MARIA) =>
      desk.handle({ kind: 'button', platform: deskPlatform, chatId: DESK_CHAT, user, chatType: 'group', data, callbackId: `ocb${++mid}` }),
    /** Runs the whole form and returns the ticket card message. */
    async fullForm(o: { delivery?: boolean } = {}) {
      await api.start('lenina');
      await api.say('4821');
      await api.contact('+79161234567');
      await api.press(o.delivery === false ? 'kind:pickup' : 'kind:delivery');
      if (o.delivery !== false) await api.say('ул. Пушкина, 5, кв. 3');
      await api.say('Привезли холодную пиццу и не ту');
      await api.press('send');
      return ops.to(DESK_CHAT)[0]!;
    },
  };
  return api;
}

export type Ctx = ReturnType<typeof setup>;
export type { InEvent };
