import { isWorkingTime, type DeskSettings } from '../config.ts';
import { log } from '../log.ts';
import { cardButtons, normalizePhone, openList, PLATFORM_LABEL, pointLabel, statsText, summary, ticketCard, type FormAnswers } from './format.ts';
import type { Store } from './store.ts';
import type { Button, InEvent, OutMessage, Photo, PlatformId, Ticket, Transport } from './types.ts';

type Step = 'order' | 'phone' | 'kind' | 'address' | 'problem' | 'confirm';

const MAX_TEXT = 1500;
const DAY = 24 * 3600 * 1000;

export interface DeskOptions {
  store: Store;
  settings: DeskSettings;
  transports: Transport[];
  desk: { platform: PlatformId; chatId: string | null };
  now?: () => number;
}

/**
 * The whole support flow, independent of the messenger:
 * customer form → ticket card in the operators' group → replies relayed both ways → close → rating.
 */
export class Desk {
  private readonly store: Store;
  private readonly settings: DeskSettings;
  private readonly transports = new Map<PlatformId, Transport>();
  private readonly deskRef: { platform: PlatformId; chatId: string | null };
  private readonly now: () => number;

  constructor(o: DeskOptions) {
    this.store = o.store;
    this.settings = o.settings;
    for (const t of o.transports) this.transports.set(t.platform, t);
    this.deskRef = { ...o.desk };
    this.now = o.now ?? Date.now;
    if (!this.transports.has(this.deskRef.platform)) {
      throw new Error(`Operators work in ${this.deskRef.platform}, but that bot is not configured`);
    }
  }

  private tr(p: PlatformId): Transport {
    const t = this.transports.get(p);
    if (!t) throw new Error(`no transport for ${p}`);
    return t;
  }

  private get deskTransport(): Transport {
    return this.tr(this.deskRef.platform);
  }

  private isDeskChat(e: InEvent): boolean {
    return e.platform === this.deskRef.platform && this.deskRef.chatId != null && e.chatId === this.deskRef.chatId;
  }

  async handle(e: InEvent): Promise<void> {
    if (e.kind === 'added_to_group') return this.onAddedToGroup(e);
    if (this.isDeskChat(e)) return this.onDesk(e);
    if ((e.kind === 'message' || e.kind === 'button') && e.chatType === 'group') {
      if (e.kind === 'message' && /^\/chatid\b/.test(e.text)) await this.reply(e, `ID этого чата: ${e.chatId}`);
      if (e.kind === 'button') await this.tr(e.platform).answer(e.callbackId);
      return;
    }
    return this.onClient(e);
  }

  // ───────────────────────── customer side ─────────────────────────

  private async onClient(e: InEvent): Promise<void> {
    const t = this.tr(e.platform);
    if (e.kind === 'button') {
      await t.answer(e.callbackId);
      const rate = /^rate:(\d+):([1-5])$/.exec(e.data);
      if (rate) return this.onRate(e, Number(rate[1]), Number(rate[2]));
      if (e.data === 'new') return this.beginForm(e.platform, e.chatId, null);
    }

    const session = this.store.getSession(e.platform, e.chatId);
    const active = this.store.activeTicketFor(e.platform, e.chatId);

    if (e.kind === 'start') {
      const point = e.payload && this.settings.points[e.payload] ? e.payload : null;
      if (active) {
        await t.send(e.chatId, {
          text: `У вас уже открыто обращение №${active.id}. Просто напишите сюда — оператор увидит сообщение.`,
          buttons: [[{ text: '➕ Новое обращение', data: 'new' }]],
        });
        return;
      }
      return this.beginForm(e.platform, e.chatId, point);
    }

    if (!session) {
      if (active && e.kind === 'message') return this.relayToDesk(e, active);
      if (active) return;
      return this.beginForm(e.platform, e.chatId, null);
    }

    const step = session.step as Step;
    const d = session.data as FormAnswers;
    const save = (next: Step) => this.store.setSession(e.platform, e.chatId, { step: next, data: d as Record<string, unknown> });

    if (e.kind === 'button' && e.data === 'restart') return this.beginForm(e.platform, e.chatId, d.point ?? null);

    switch (step) {
      case 'order': {
        if (e.kind === 'button' && e.data === 'skip_order') d.orderNo = null;
        else if (e.kind === 'message' && e.text.trim()) {
          const v = e.text.trim();
          if (v.length > 30) return void (await t.send(e.chatId, { text: 'Номер заказа слишком длинный. Пришлите только номер, например 4821.' }));
          d.orderNo = v.replace(/^№\s*/, '');
        } else return this.askOrder(e.platform, e.chatId);
        save('phone');
        return this.askPhone(e.platform, e.chatId);
      }
      case 'phone': {
        const raw = e.kind === 'contact' ? e.phone : e.kind === 'message' ? e.text : '';
        const phone = normalizePhone(raw);
        if (!phone) {
          await t.send(e.chatId, { text: 'Не получилось распознать номер. Нажмите «Отправить мой номер» или напишите его в формате +7 999 123-45-67.', requestContact: true });
          return;
        }
        d.phone = phone;
        save('kind');
        await t.send(e.chatId, { text: `Телефон: ${phone} ✅`, removeKeyboard: true });
        return this.askKind(e.platform, e.chatId);
      }
      case 'kind': {
        if (e.kind === 'button' && (e.data === 'kind:delivery' || e.data === 'kind:pickup')) {
          d.delivery = e.data === 'kind:delivery';
          if (d.delivery) {
            save('address');
            return void (await t.send(e.chatId, { text: 'Напишите адрес доставки: улица, дом, квартира.' }));
          }
          save('problem');
          return this.askProblem(e.platform, e.chatId);
        }
        return this.askKind(e.platform, e.chatId);
      }
      case 'address': {
        if (e.kind === 'message' && e.text.trim().length >= 5) {
          d.address = e.text.trim().slice(0, 300);
          save('problem');
          return this.askProblem(e.platform, e.chatId);
        }
        return void (await t.send(e.chatId, { text: 'Адрес нужен, чтобы мы нашли заказ. Напишите улицу и дом.' }));
      }
      case 'problem':
      case 'confirm': {
        if (e.kind === 'button' && e.data === 'send' && step === 'confirm') return this.submit(e.platform, e.chatId, e.user.name, e.user.username, d);
        if (e.kind === 'message') {
          const text = e.text.trim();
          if (e.photos.length) d.photos = [...(d.photos ?? []), ...e.photos].slice(0, 5);
          if (text) d.problem = d.problem && step === 'confirm' ? `${d.problem}\n${text}`.slice(0, MAX_TEXT) : text.slice(0, MAX_TEXT);
          if (!d.problem && d.photos?.length) d.problem = '(см. фото)';
          if (!d.problem || d.problem.length < 3) return this.askProblem(e.platform, e.chatId);
          save('confirm');
          return void (await t.send(e.chatId, {
            text: summary(d, this.settings),
            buttons: [[{ text: '✅ Отправить', data: 'send' }], [{ text: '✏️ Заполнить заново', data: 'restart' }]],
          }));
        }
        return step === 'problem' ? this.askProblem(e.platform, e.chatId) : undefined;
      }
    }
  }

  private async beginForm(platform: PlatformId, chatId: string, point: string | null): Promise<void> {
    this.store.setSession(platform, chatId, { step: 'order', data: { point } });
    const where = pointLabel(this.settings, point);
    await this.tr(platform).send(chatId, {
      text: `Здравствуйте! Это служба поддержки ${this.settings.brand}${where ? ` (${where})` : ''}.\nОтветьте на несколько вопросов — и оператор подключится к диалогу здесь же.`,
    });
    return this.askOrder(platform, chatId);
  }

  private askOrder(p: PlatformId, chatId: string) {
    return this.tr(p).send(chatId, { text: '1/4. Номер заказа?', buttons: [[{ text: 'Не помню номер', data: 'skip_order' }]] }).then(() => {});
  }

  private askPhone(p: PlatformId, chatId: string) {
    return this.tr(p).send(chatId, { text: '2/4. Телефон для связи — нажмите кнопку ниже или напишите номер.', requestContact: true }).then(() => {});
  }

  private askKind(p: PlatformId, chatId: string) {
    return this.tr(p)
      .send(chatId, {
        text: '3/4. Как вы получали заказ?',
        buttons: [[{ text: '🛵 Доставка', data: 'kind:delivery' }], [{ text: '🍽 В зале / самовывоз', data: 'kind:pickup' }]],
      })
      .then(() => {});
  }

  private askProblem(p: PlatformId, chatId: string) {
    return this.tr(p).send(chatId, { text: '4/4. Опишите проблему. Можно приложить фото.' }).then(() => {});
  }

  private async submit(platform: PlatformId, chatId: string, name: string, username: string | undefined, d: FormAnswers): Promise<void> {
    const ticket = this.store.createTicket(
      {
        platform,
        chatId,
        userName: username ? `${name} (@${username})` : name,
        point: d.point ?? null,
        orderNo: d.orderNo ?? null,
        phone: d.phone ?? '—',
        delivery: d.delivery ?? false,
        address: d.address ?? null,
        problem: d.problem ?? '',
      },
      this.now(),
    );
    this.store.clearSession(platform, chatId);
    log.info(`ticket #${ticket.id} from ${platform}`);

    const promise = isWorkingTime(this.settings.hours, new Date(this.now()))
      ? `Оператор ответит здесь же, обычно в течение ${this.settings.replyPromiseMinutes} минут.`
      : `Сейчас операторы не на связи — ответим здесь же после ${this.settings.hours?.from}.`;
    await this.tr(platform).send(chatId, {
      text: `Обращение №${ticket.id} принято ✅\n${promise}\nЕсли хотите что-то добавить — просто напишите.`,
    });

    if (!this.deskRef.chatId) {
      log.warn(`DESK_CHAT_ID is not set: ticket #${ticket.id} saved but not posted to operators`);
      return;
    }
    const cardId = await this.deskTransport.send(this.deskRef.chatId, { text: ticketCard(ticket, this.settings), buttons: cardButtons(ticket) });
    this.store.setCard(ticket.id, cardId);
    for (const p of d.photos ?? []) await this.relayPhoto(p, ticket, `📷 Фото к обращению №${ticket.id}`, cardId);
  }

  private async relayToDesk(e: Extract<InEvent, { kind: 'message' }>, ticket: Ticket): Promise<void> {
    if (!this.deskRef.chatId) return;
    const replyTo = ticket.cardMessageId ?? undefined;
    if (e.text.trim()) {
      const id = await this.deskTransport.send(this.deskRef.chatId, { text: `🙋 Клиент, №${ticket.id}:\n${e.text.trim().slice(0, 3500)}`, replyTo });
      this.store.link(id, ticket.id);
    }
    for (const p of e.photos) await this.relayPhoto(p, ticket, `📷 Клиент, №${ticket.id}`, replyTo);
  }

  private async relayPhoto(p: Photo, ticket: Ticket, caption: string, replyTo?: string): Promise<void> {
    try {
      const file = await this.tr(p.platform).download(p);
      const id = await this.deskTransport.send(this.deskRef.chatId!, { text: caption, photo: file, replyTo });
      this.store.link(id, ticket.id);
    } catch (err) {
      log.warn(`photo relay failed for #${ticket.id}: ${(err as Error).message}`);
      const id = await this.deskTransport.send(this.deskRef.chatId!, { text: `${caption}: не удалось переслать фото`, replyTo });
      this.store.link(id, ticket.id);
    }
  }

  private async onRate(e: Extract<InEvent, { kind: 'button' }>, ticketId: number, rating: number): Promise<void> {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket || ticket.platform !== e.platform || ticket.chatId !== e.chatId) return;
    if (!this.store.rate(ticketId, rating)) return;
    await this.tr(e.platform).send(e.chatId, { text: rating >= 4 ? 'Спасибо за оценку! 🙌' : 'Спасибо. Нам жаль, что так вышло — разберём обращение с командой.' });
    await this.refreshCard(ticketId);
  }

  // ───────────────────────── operators' side ─────────────────────────

  private async onDesk(e: InEvent): Promise<void> {
    if (e.kind === 'button') return this.onDeskButton(e);
    if (e.kind !== 'message') return;
    const text = e.text.trim();

    if (e.replyTo) {
      const ticket = this.store.ticketByDeskMessage(e.replyTo);
      if (!ticket) return;
      if (/^\/close\b/.test(text)) return this.closeTicket(ticket.id, e.user.name, e);
      if (ticket.status === 'closed') return void (await this.reply(e, `Обращение №${ticket.id} уже закрыто, клиент сообщение не получит.`));
      return this.relayToClient(e, ticket);
    }

    if (/^\/chatid\b/.test(text)) return void (await this.reply(e, `ID этого чата: ${e.chatId}`));
    if (/^\/stats\b/.test(text)) {
      const now = this.now();
      return void (await this.reply(e, statsText(this.store.stats(now - DAY), this.store.stats(now - 7 * DAY))));
    }
    if (/^\/open\b/.test(text)) return void (await this.reply(e, openList(this.store.openTickets(), this.now())));
    if (/^\/(help|start)\b/.test(text)) {
      return void (await this.reply(
        e,
        [
          'Как работать с обращениями:',
          '• ответьте (reply) на карточку или сообщение клиента — ответ уйдёт клиенту;',
          '• «Взять в работу» — закрепить обращение за собой;',
          '• «Закрыть» или /close в ответе — закрыть и попросить оценку.',
          '',
          'Команды: /open — открытые обращения, /stats — статистика, /chatid — ID чата.',
        ].join('\n'),
      ));
    }
  }

  private async relayToClient(e: Extract<InEvent, { kind: 'message' }>, ticket: Ticket): Promise<void> {
    const client = this.tr(ticket.platform);
    try {
      if (e.text.trim()) await client.send(ticket.chatId, { text: `👩‍💼 Оператор:\n${e.text.trim().slice(0, 3500)}` });
      for (const p of e.photos) {
        const file = await this.tr(p.platform).download(p);
        await client.send(ticket.chatId, { text: '👩‍💼 Оператор отправил фото', photo: file });
      }
    } catch (err) {
      log.warn(`delivery to client #${ticket.id} failed: ${(err as Error).message}`);
      return void (await this.reply(e, `⚠️ Не удалось доставить сообщение клиенту №${ticket.id}: ${(err as Error).message}`));
    }
    const wasOpen = ticket.status === 'open' || ticket.firstReplyAt == null;
    this.store.markReplied(ticket.id, e.user.name, this.now());
    if (wasOpen) await this.refreshCard(ticket.id);
  }

  private async onDeskButton(e: Extract<InEvent, { kind: 'button' }>): Promise<void> {
    const m = /^(take|close):(\d+)$/.exec(e.data);
    const t = this.deskTransport;
    if (!m) return t.answer(e.callbackId);
    const id = Number(m[2]);
    const ticket = this.store.getTicket(id);
    if (!ticket) return t.answer(e.callbackId, 'Обращение не найдено');
    if (m[1] === 'take') {
      if (ticket.status !== 'open') return t.answer(e.callbackId, ticket.operator ? `Уже у: ${ticket.operator}` : 'Уже в работе');
      this.store.take(id, e.user.name);
      await t.answer(e.callbackId, `№${id} — ваше`);
      await this.refreshCard(id);
      await this.tr(ticket.platform).send(ticket.chatId, { text: `Оператор ${e.user.name} занимается вашим обращением №${id}.` }).catch((err: Error) =>
        log.warn(`notify client #${id}: ${err.message}`),
      );
      return;
    }
    await t.answer(e.callbackId, ticket.status === 'closed' ? 'Уже закрыто' : `№${id} закрыто`);
    return this.closeTicket(id, e.user.name);
  }

  private async closeTicket(id: number, operator: string, from?: Extract<InEvent, { kind: 'message' }>): Promise<void> {
    if (!this.store.closeTicket(id, operator, this.now())) {
      if (from) await this.reply(from, `Обращение №${id} уже закрыто.`);
      return;
    }
    await this.refreshCard(id);
    const ticket = this.store.getTicket(id)!;
    const stars: Button[][] = [[1, 2, 3, 4, 5].map((n) => ({ text: `${n}⭐`, data: `rate:${id}:${n}` }))];
    await this.tr(ticket.platform)
      .send(ticket.chatId, { text: `Обращение №${id} закрыто. Пожалуйста, оцените, как мы помогли:`, buttons: stars })
      .catch((err: Error) => log.warn(`rating request #${id}: ${err.message}`));
  }

  private async refreshCard(id: number): Promise<void> {
    const ticket = this.store.getTicket(id);
    if (!ticket?.cardMessageId || !this.deskRef.chatId) return;
    await this.deskTransport
      .edit(this.deskRef.chatId, ticket.cardMessageId, { text: ticketCard(ticket, this.settings), buttons: cardButtons(ticket) })
      .catch((err: Error) => log.warn(`card #${id} edit failed: ${err.message}`));
  }

  // ───────────────────────── setup helpers ─────────────────────────

  private async onAddedToGroup(e: Extract<InEvent, { kind: 'added_to_group' }>): Promise<void> {
    log.info(`added to ${PLATFORM_LABEL[e.platform]} group "${e.title ?? ''}" chat_id=${e.chatId}`);
    const configured = this.isDeskChat(e);
    await this.tr(e.platform).send(e.chatId, {
      text: configured
        ? 'Готово: обращения клиентов будут приходить сюда. /help — как работать.'
        : `Привет! ID этой группы: ${e.chatId}\nЧтобы обращения приходили сюда, укажите DESK_PLATFORM=${e.platform} и DESK_CHAT_ID=${e.chatId} в .env и перезапустите бота.`,
    });
  }

  private async reply(e: InEvent, text: string): Promise<void> {
    const msg: OutMessage = { text };
    if (e.kind === 'message') msg.replyTo = e.messageId;
    await this.tr(e.platform).send(e.chatId, msg);
  }
}
