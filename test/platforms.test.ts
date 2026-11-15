import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWorkingTime, parseSettings } from '../src/config.ts';
import { normalizePhone } from '../src/core/format.ts';
import { parseDataUrl } from '../src/demo/demo.ts';
import { findToken, maxKeyboard, normalizeMax, phoneFromVcf, type MaxUpdate } from '../src/platforms/max.ts';
import { normalizeTelegram, telegramMarkup } from '../src/platforms/telegram.ts';
import { Throttle } from '../src/platforms/throttle.ts';

const anna = { id: 100, first_name: 'Анна', last_name: 'К.', username: 'anna' };

test('telegram: /start with deep-link payload', () => {
  const e = normalizeTelegram({ update_id: 1, message: { message_id: 5, chat: { id: 100, type: 'private' }, from: anna, text: '/start lenina' } });
  assert.deepEqual(e, { kind: 'start', platform: 'telegram', chatId: '100', user: { id: '100', name: 'Анна К.', username: 'anna' }, payload: 'lenina' });
});

test('telegram: shared contact, largest photo, reply, bot command suffix', () => {
  const c = normalizeTelegram({ update_id: 1, message: { message_id: 6, chat: { id: 100, type: 'private' }, from: anna, contact: { phone_number: '79161234567' } } });
  assert.equal(c?.kind === 'contact' && c.phone, '79161234567');

  const p = normalizeTelegram({
    update_id: 2,
    message: {
      message_id: 7,
      chat: { id: -1001, type: 'supergroup' },
      from: anna,
      caption: 'вот',
      photo: [
        { file_id: 'small', width: 90, height: 90 },
        { file_id: 'big', width: 1280, height: 960 },
      ],
      reply_to_message: { message_id: 3 },
    },
  });
  assert.ok(p?.kind === 'message');
  assert.equal(p.chatType, 'group');
  assert.equal(p.text, 'вот');
  assert.equal(p.replyTo, '3');
  assert.deepEqual(p.photos, [{ ref: 'big', platform: 'telegram' }]);

  const cmd = normalizeTelegram({ update_id: 3, message: { message_id: 8, chat: { id: -1001, type: 'supergroup' }, from: anna, text: '/stats@my_bot' } });
  assert.equal(cmd?.kind === 'message' && cmd.text, '/stats');
});

test('telegram: callback, added to group, bots and channels ignored', () => {
  const b = normalizeTelegram({ update_id: 1, callback_query: { id: 'q1', from: anna, data: 'take:1', message: { message_id: 9, chat: { id: -1001, type: 'supergroup' } } } });
  assert.deepEqual(b && { kind: b.kind, chatType: b.kind === 'button' && b.chatType, data: b.kind === 'button' && b.data }, { kind: 'button', chatType: 'group', data: 'take:1' });
  const added = normalizeTelegram({ update_id: 2, my_chat_member: { chat: { id: -1002, type: 'group', title: 'Ops' }, from: anna, new_chat_member: { status: 'member' } } });
  assert.equal(added?.kind, 'added_to_group');
  const left = normalizeTelegram({ update_id: 3, my_chat_member: { chat: { id: -1002, type: 'group' }, from: anna, new_chat_member: { status: 'left' } } });
  assert.equal(left, null);
  assert.equal(normalizeTelegram({ update_id: 4, message: { message_id: 1, chat: { id: 1, type: 'private' }, from: { ...anna, is_bot: true }, text: 'x' } }), null);
});

test('telegram: markup', () => {
  assert.deepEqual(telegramMarkup({ text: '', buttons: [[{ text: 'A', data: 'a' }]] }), { inline_keyboard: [[{ text: 'A', callback_data: 'a' }]] });
  assert.equal((telegramMarkup({ text: '', requestContact: true }) as { keyboard: { request_contact: boolean }[][] }).keyboard[0]![0]!.request_contact, true);
  assert.deepEqual(telegramMarkup({ text: '', removeKeyboard: true }), { remove_keyboard: true });
  assert.equal(telegramMarkup({ text: '' }), undefined);
});

const maxUser = { user_id: 42, first_name: 'Анна', username: null };

test('max: bot_started payload and bot_added', () => {
  const s = normalizeMax({ update_type: 'bot_started', timestamp: 1, chat_id: 777, user: maxUser, payload: 'mira' });
  assert.deepEqual(s, { kind: 'start', platform: 'max', chatId: '777', user: { id: '42', name: 'Анна', username: undefined }, payload: 'mira' });
  assert.equal(normalizeMax({ update_type: 'bot_added', timestamp: 1, chat_id: -900, user: maxUser, is_channel: false })?.chatId, '-900');
  assert.equal(normalizeMax({ update_type: 'bot_added', timestamp: 1, chat_id: -901, user: maxUser, is_channel: true }), null);
});

test('max: message with reply link, image and contact', () => {
  const base = { sender: maxUser, timestamp: 1 };
  const reply = normalizeMax({
    update_type: 'message_created',
    timestamp: 1,
    message: {
      ...base,
      recipient: { chat_id: -900, chat_type: 'chat' },
      link: { type: 'reply', message: { mid: 'mid.card' } },
      body: { mid: 'mid.2', text: 'Едем', attachments: [{ type: 'image', payload: { url: 'https://i.example/1.jpg', token: 't' } }] },
    },
  } as MaxUpdate);
  assert.ok(reply?.kind === 'message');
  assert.equal(reply.chatType, 'group');
  assert.equal(reply.replyTo, 'mid.card');
  assert.deepEqual(reply.photos, [{ ref: 'https://i.example/1.jpg', platform: 'max' }]);

  const contact = normalizeMax({
    update_type: 'message_created',
    timestamp: 1,
    message: {
      ...base,
      recipient: { chat_id: 777, chat_type: 'dialog', user_id: 42 },
      body: { mid: 'mid.3', text: null, attachments: [{ type: 'contact', payload: { vcf_info: 'BEGIN:VCARD\r\nVERSION:3.0\r\nTEL;TYPE=cell:79161234567\r\nEND:VCARD' } }] },
    },
  } as MaxUpdate);
  assert.ok(contact?.kind === 'contact');
  assert.equal(contact.phone, '79161234567');
});

test('max: callback in a dialog; channel posts ignored', () => {
  const cb = normalizeMax({
    update_type: 'message_callback',
    timestamp: 1,
    callback: { callback_id: 'cb1', payload: 'kind:pickup', user: maxUser },
    message: { recipient: { chat_id: 777, chat_type: 'dialog' }, timestamp: 1, body: { mid: 'mid.9' } },
  } as MaxUpdate);
  assert.ok(cb?.kind === 'button');
  assert.equal(cb.chatType, 'private');
  assert.equal(cb.data, 'kind:pickup');
  assert.equal(cb.messageId, 'mid.9');
  const ch = normalizeMax({ update_type: 'message_created', timestamp: 1, message: { recipient: { chat_id: -1, chat_type: 'channel' }, timestamp: 1, body: { mid: 'x', text: 'post' } } } as MaxUpdate);
  assert.equal(ch, null);
});

test('max: keyboard, vcf, upload token', () => {
  assert.deepEqual(maxKeyboard({ text: '', buttons: [[{ text: 'A', data: 'a' }]], requestContact: true }), [
    { type: 'inline_keyboard', payload: { buttons: [[{ type: 'callback', text: 'A', payload: 'a' }], [{ type: 'request_contact', text: '📱 Отправить мой номер' }]] } },
  ]);
  assert.deepEqual(maxKeyboard({ text: '' }), []);
  assert.equal(phoneFromVcf('BEGIN:VCARD\\r\\nTEL:+7 916 123-45-67\\r\\nEND:VCARD'), '+7 916 123-45-67');
  assert.equal(findToken({ photos: { photoIds: { token: 'tok' } } }), 'tok');
  assert.equal(findToken({ photos: {} }), null);
});

test('phone normalization', () => {
  assert.equal(normalizePhone('8 (916) 123-45-67'), '+79161234567');
  assert.equal(normalizePhone('+7 916 123 45 67'), '+79161234567');
  assert.equal(normalizePhone('9161234567'), '+79161234567');
  assert.equal(normalizePhone('79161234567'), '+79161234567');
  assert.equal(normalizePhone('+375 29 123 45 67'), '+375291234567');
  assert.equal(normalizePhone('123'), null);
  assert.equal(normalizePhone('позвоните'), null);
});

test('working hours, including overnight ranges', () => {
  const day = { from: '10:00', to: '23:00', tz: 'Europe/Moscow' };
  assert.equal(isWorkingTime(day, new Date('2026-11-15T09:00:00Z')), true); // 12:00 MSK
  assert.equal(isWorkingTime(day, new Date('2026-11-15T20:30:00Z')), false); // 23:30 MSK
  const night = { from: '18:00', to: '02:00', tz: 'Europe/Moscow' };
  assert.equal(isWorkingTime(night, new Date('2026-11-15T22:00:00Z')), true); // 01:00 MSK
  assert.equal(isWorkingTime(night, new Date('2026-11-15T09:00:00Z')), false);
  assert.equal(isWorkingTime(null), true);
});

test('settings validation', () => {
  assert.throws(() => parseSettings({ points: { 'ул. Ленина': 'x' } }), /latin/);
  assert.throws(() => parseSettings({ hours: { from: '25:00', to: '10:00' } }), /HH:MM/);
  assert.deepEqual(parseSettings({}).points, {});
});

test('throttle keeps order and the gap per key', async () => {
  const t = new Throttle(40);
  const order: number[] = [];
  const started = Date.now();
  await Promise.all([1, 2, 3].map((n) => t.run('chat', async () => order.push(n))));
  assert.deepEqual(order, [1, 2, 3]);
  assert.ok(Date.now() - started >= 75, 'three calls need at least two gaps');
});

test('demo data URL parsing', () => {
  const r = parseDataUrl('data:image/png;base64,aGk=');
  assert.equal(r.mime, 'image/png');
  assert.equal(new TextDecoder().decode(r.bytes), 'hi');
});
