import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALEX, DESK_CHAT, SETTINGS, setup } from './helpers.ts';

test('full form creates a ticket card in the operators group', async () => {
  const s = setup();
  const card = await s.fullForm();
  assert.match(card.msg.text, /Обращение №1 · Telegram/);
  assert.match(card.msg.text, /Точка: ул\. Ленина, 10/);
  assert.match(card.msg.text, /Клиент: Анна \(@anna\)/);
  assert.match(card.msg.text, /Телефон: \+79161234567/);
  assert.match(card.msg.text, /Заказ: 4821/);
  assert.match(card.msg.text, /Доставка: ул\. Пушкина, 5, кв\. 3/);
  assert.match(card.msg.text, /Проблема: Привезли холодную пиццу/);
  assert.deepEqual(card.msg.buttons?.[0]?.map((b) => b.data), ['take:1', 'close:1']);
  assert.match(s.client.last(s.C).msg.text, /Обращение №1 принято/);
  assert.equal(s.store.getSession('telegram', s.C), null, 'session cleared after submit');
  assert.equal(s.store.getTicket(1)?.cardMessageId, card.id);
});

test('form asks the questions in order, with a contact button for the phone', async () => {
  const s = setup();
  await s.start('lenina');
  assert.match(s.client.to(s.C)[0]!.msg.text, /Пицца «Тест» \(ул\. Ленина, 10\)/);
  assert.match(s.client.last(s.C).msg.text, /^1\/4/);
  await s.say('№ 4821');
  assert.equal(s.client.last(s.C).msg.requestContact, true);
  await s.say('позвоните мне');
  assert.match(s.client.last(s.C).msg.text, /Не получилось распознать номер/);
  await s.say('8 (916) 123-45-67');
  const sent = s.client.to(s.C);
  assert.equal(sent[sent.length - 2]!.msg.removeKeyboard, true);
  assert.match(sent[sent.length - 2]!.msg.text, /\+79161234567/);
  assert.match(s.client.last(s.C).msg.text, /^3\/4/);
  await s.say('доставка'); // buttons only here
  assert.match(s.client.last(s.C).msg.text, /^3\/4/);
  assert.equal(s.store.getSession('telegram', s.C)?.data.orderNo, '4821');
});

test('pickup without an order number skips the address', async () => {
  const s = setup();
  await s.start();
  await s.press('skip_order');
  await s.contact('+7 916 000-00-01');
  await s.press('kind:pickup');
  assert.match(s.client.last(s.C).msg.text, /^4\/4/);
  await s.say('Нет соуса');
  assert.match(s.client.last(s.C).msg.text, /Заказ: не указан[\s\S]*Получение: в зале/);
  await s.press('send');
  const card = s.ops.to(DESK_CHAT)[0]!;
  assert.match(card.msg.text, /Заказ: не указан/);
  assert.doesNotMatch(card.msg.text, /Точка:/);
});

test('restart from the summary begins again and keeps the point', async () => {
  const s = setup();
  await s.start('lenina');
  await s.say('1');
  await s.contact('+79160000000');
  await s.press('kind:pickup');
  await s.say('проблема');
  await s.press('restart');
  const sess = s.store.getSession('telegram', s.C);
  assert.equal(sess?.step, 'order');
  assert.equal(sess?.data.point, 'lenina');
});

test('operator reply to the card reaches the customer and marks first reply', async () => {
  let now = 1_000_000;
  const s = setup({ now: () => now });
  const card = await s.fullForm();
  now += 90_000;
  await s.opSay('Анна, извините! Уже везём новую пиццу.', card.id);
  assert.match(s.client.last(s.C).msg.text, /Оператор:\nАнна, извините/);
  const t = s.store.getTicket(1)!;
  assert.equal(t.status, 'in_work');
  assert.equal(t.operator, 'Мария');
  assert.equal(t.firstReplyAt, now);
  assert.match(s.ops.edits.at(-1)!.msg.text, /в работе — Мария/);
});

test('customer follow-ups are relayed as replies to the card and can be answered', async () => {
  const s = setup();
  const card = await s.fullForm();
  await s.say('Курьер уже уехал?');
  const relayed = s.ops.last(DESK_CHAT);
  assert.equal(relayed.msg.replyTo, card.id);
  assert.match(relayed.msg.text, /Клиент, №1:\nКурьер уже уехал\?/);
  await s.opSay('Да, будет через 15 минут', relayed.id);
  assert.match(s.client.last(s.C).msg.text, /будет через 15 минут/);
});

test('operators ignore unrelated group chatter', async () => {
  const s = setup();
  await s.fullForm();
  const before = s.client.sent.length + s.ops.sent.length;
  await s.opSay('кто на смене?');
  await s.opSay('ответ не на то', 'unknown-message');
  assert.equal(s.client.sent.length + s.ops.sent.length, before);
});

test('take button assigns once; second operator gets a toast', async () => {
  const s = setup();
  await s.fullForm();
  await s.opPress('take:1');
  assert.equal(s.store.getTicket(1)?.operator, 'Мария');
  assert.match(s.client.last(s.C).msg.text, /Оператор Мария занимается/);
  assert.deepEqual(s.ops.edits.at(-1)!.msg.buttons?.[0]?.map((b) => b.data), ['close:1']);
  await s.opPress('take:1', ALEX);
  assert.equal(s.ops.toasts.at(-1), 'Уже у: Мария');
  assert.equal(s.store.getTicket(1)?.operator, 'Мария');
});

test('close asks for a rating; the first rating is stored and shown on the card', async () => {
  const s = setup();
  await s.fullForm();
  await s.opPress('close:1');
  const ask = s.client.last(s.C);
  assert.match(ask.msg.text, /Обращение №1 закрыто/);
  assert.deepEqual(ask.msg.buttons?.[0]?.map((b) => b.data), ['rate:1:1', 'rate:1:2', 'rate:1:3', 'rate:1:4', 'rate:1:5']);
  assert.equal(s.ops.edits.at(-1)!.msg.buttons?.length, 0);
  await s.press('rate:1:5');
  assert.equal(s.store.getTicket(1)?.rating, 5);
  assert.match(s.ops.edits.at(-1)!.msg.text, /Оценка клиента: ★★★★★/);
  await s.press('rate:1:1');
  assert.equal(s.store.getTicket(1)?.rating, 5, 'second rating ignored');
});

test('/close in a reply closes; replying to a closed ticket warns the operator', async () => {
  const s = setup();
  const card = await s.fullForm();
  await s.opSay('/close', card.id);
  assert.equal(s.store.getTicket(1)?.status, 'closed');
  const clientCount = s.client.to(s.C).length;
  await s.opSay('ещё вопрос', card.id);
  assert.equal(s.client.to(s.C).length, clientCount);
  assert.match(s.ops.last(DESK_CHAT).msg.text, /уже закрыто/);
});

test('after closing, the next message from the customer starts a new form', async () => {
  const s = setup();
  await s.fullForm();
  await s.opPress('close:1');
  await s.say('Ещё одна проблема');
  assert.match(s.client.last(s.C).msg.text, /^1\/4/);
});

test('/start with an open ticket offers to continue or open a new one', async () => {
  const s = setup();
  await s.fullForm();
  await s.start('lenina');
  const m = s.client.last(s.C);
  assert.match(m.msg.text, /уже открыто обращение №1/);
  await s.press('new');
  assert.match(s.client.last(s.C).msg.text, /^1\/4/);
});

test('photos from the customer are re-sent into the operators group', async () => {
  const s = setup();
  await s.start();
  await s.say('77');
  await s.contact('+79160000000');
  await s.press('kind:pickup');
  await s.say('', [{ ref: 'photo-bytes', platform: 'telegram' }]);
  assert.match(s.client.last(s.C).msg.text, /Проблема: \(см\. фото\) \(\+ фото: 1\)/);
  await s.press('send');
  const photo = s.ops.last(DESK_CHAT);
  assert.equal(new TextDecoder().decode(photo.msg.photo!.bytes), 'photo-bytes');
  assert.match(photo.msg.text, /Фото к обращению №1/);
  assert.equal(s.store.ticketByDeskMessage(photo.id)?.id, 1);
});

test('customer on MAX, operators in Telegram', async () => {
  const s = setup({ clientPlatform: 'max', deskPlatform: 'telegram' });
  const card = await s.fullForm();
  assert.equal(s.client.platform, 'max');
  assert.match(card.msg.text, /· MAX/);
  await s.opSay('Ответ из Telegram', card.id);
  assert.match(s.client.last(s.C).msg.text, /Ответ из Telegram/);
});

test('delivery failure to the customer is reported in the group', async () => {
  const s = setup();
  const card = await s.fullForm();
  s.client.failFor.add(s.C);
  await s.opSay('Алло?', card.id);
  assert.match(s.ops.last(DESK_CHAT).msg.text, /Не удалось доставить сообщение клиенту №1/);
  assert.equal(s.store.getTicket(1)?.firstReplyAt, null);
});

test('outside working hours the customer is told when operators are back', async () => {
  const s = setup({
    settings: { ...SETTINGS, hours: { from: '10:00', to: '23:00', tz: 'Europe/Moscow' } },
    now: () => Date.parse('2026-11-15T00:30:00Z'), // 03:30 MSK
  });
  await s.fullForm();
  assert.match(s.client.last(s.C).msg.text, /ответим здесь же после 10:00/);
});

test('/open and /stats summarize tickets', async () => {
  let now = Date.parse('2026-11-15T12:00:00Z');
  const s = setup({ now: () => now });
  const card = await s.fullForm();
  now += 120_000;
  await s.opSay('Разбираемся', card.id);
  await s.opPress('close:1');
  await s.press('rate:1:4');
  await s.opSay('/open');
  assert.match(s.ops.last(DESK_CHAT).msg.text, /Открытых обращений нет/);
  await s.opSay('/stats');
  const st = s.ops.last(DESK_CHAT).msg.text;
  assert.match(st, /За 24 часа: обращений 1 \(новых 0, в работе 0, закрыто 1\)/);
  assert.match(st, /первый ответ в среднем: 2 мин/);
  assert.match(st, /оценка: 4\.0 из 5 \(1\)/);
});

test('bot added to a group posts the chat id for setup', async () => {
  const s = setup();
  await s.desk.handle({ kind: 'added_to_group', platform: 'telegram', chatId: '-555', user: { id: '1', name: 'Админ' }, title: 'Операторы' });
  assert.match(s.ops.last('-555').msg.text, /DESK_CHAT_ID=-555/);
});
