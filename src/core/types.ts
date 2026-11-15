/** Platform-neutral model. Adapters translate Telegram / MAX updates into these events and back. */

export type PlatformId = 'telegram' | 'max' | 'demo';

export interface UserInfo {
  id: string;
  name: string;
  username?: string;
}

export interface Photo {
  /** Opaque, platform-specific reference (Telegram file_id, MAX image url, demo data URL). */
  ref: string;
  platform: PlatformId;
}

interface EventBase {
  platform: PlatformId;
  chatId: string;
  user: UserInfo;
}

export type InEvent =
  | (EventBase & { kind: 'start'; payload?: string })
  | (EventBase & {
      kind: 'message';
      chatType: 'private' | 'group';
      messageId: string;
      text: string;
      photos: Photo[];
      /** Id of the message this one replies to (same chat). */
      replyTo?: string;
    })
  | (EventBase & { kind: 'contact'; phone: string })
  | (EventBase & {
      kind: 'button';
      chatType: 'private' | 'group';
      data: string;
      callbackId: string;
      messageId?: string;
    })
  /** The bot was added to a group: the adapter tells us the chat id so it can be configured. */
  | (EventBase & { kind: 'added_to_group'; title?: string });

export interface Button {
  text: string;
  data: string;
}

export interface OutMessage {
  text: string;
  /** Inline buttons, rows of columns. */
  buttons?: Button[][];
  /** Show a "share my phone" button (reply keyboard in Telegram, request_contact in MAX). */
  requestContact?: boolean;
  /** Remove a previously shown contact keyboard (Telegram). */
  removeKeyboard?: boolean;
  replyTo?: string;
  photo?: { bytes: Uint8Array; mime: string };
}

export interface Transport {
  readonly platform: PlatformId;
  /** Sends a message and returns its id. */
  send(chatId: string, msg: OutMessage): Promise<string>;
  edit(chatId: string, messageId: string, msg: OutMessage): Promise<void>;
  /** Acknowledges a button press, optionally with a short toast. */
  answer(callbackId: string, toast?: string): Promise<void>;
  /** Downloads a photo sent to the bot so it can be re-sent on any platform. */
  download(photo: Photo): Promise<{ bytes: Uint8Array; mime: string }>;
  start(onEvent: (e: InEvent) => Promise<void>): Promise<void>;
  stop(): Promise<void>;
}

export type TicketStatus = 'open' | 'in_work' | 'closed';

export interface Ticket {
  id: number;
  platform: PlatformId;
  chatId: string;
  userName: string;
  point: string | null;
  orderNo: string | null;
  phone: string;
  delivery: boolean;
  address: string | null;
  problem: string;
  status: TicketStatus;
  operator: string | null;
  cardMessageId: string | null;
  createdAt: number;
  firstReplyAt: number | null;
  closedAt: number | null;
  rating: number | null;
}
