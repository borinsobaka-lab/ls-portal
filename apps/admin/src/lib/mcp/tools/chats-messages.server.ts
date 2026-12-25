import { z } from "zod/v4";

import type { ChatScheduled } from "@/lib/chats/types";

import { chatDocToMarkdown } from "../markdown";
import { zonedIso } from "../time";
import { defineTool, ToolError, zId, zMoment, type ToolContext, type ToolDef } from "../tool";
import {
  chatBody,
  chatName,
  chatsByIds,
  chatUrl,
  explain,
  fileLabel,
  messageBySeq,
  messagesBySeq,
  plainMessage,
  peopleIds,
  sentView,
  targetChat,
  zChat,
  zSeq,
  zText,
  type ChatMessage,
} from "./chats-common.server";

/**
 * «Чаты» — действия с сообщениями: отправка, ответ, правка, удаление,
 * пересылка, реакции, закреп, «прочитано», отложенные, опросы, «Прочитал» у
 * постов канала. Те же RPC, что у кнопок портала; сообщение — «чат + seq».
 */

const zTarget = {
  chat_id: zChat(" (или user_id — одно из двух)").optional(),
  user_id: zId(
    "id человека из people_find — написать ему в личную переписку (она заведётся, если её ещё нет)",
  ).optional(),
};

const send = defineTool({
  name: "chats_send",
  section: "chats",
  title: "Отправить сообщение",
  description: `Пишет сообщение от имени сотрудника: в чат (chat_id) или человеку в личную переписку (user_id).
    Участники получат уведомление, упомянутые и автор сообщения, на которое ответили, — отдельное. Начать личную
    переписку можно не с каждым: кому сотруднику можно писать, показывает people_find (can: «писать»); на отказ
    базы не ищите обход. В канал и в группу «пишут только админы» может писать только владелец или админ. Отправка
    НЕ отмечает чужие сообщения прочитанными: непрочитанное сотрудника остаётся непрочитанным. Подпись упоминания
    портал ставит сам — по id. Возвращает отправленное сообщение с его seq и ссылкой. Файлы приложить нельзя.`,
  write: true,
  input: {
    ...zTarget,
    text: zText("Текст сообщения"),
    reply_to_seq: zSeq("Ответить на сообщение этого чата").optional(),
  },
  async run(a, ctx) {
    const body = await chatBody(ctx, a.text);
    const chatId = await targetChat(ctx, a);
    const sent = await ctx.rpc<ChatMessage>("chat_send", {
      p_chat: chatId,
      p_content: body.content,
      p_text: body.text,
      p_reply_to: a.reply_to_seq ?? null,
      p_attachments: [],
      p_client_id: crypto.randomUUID(),
    });
    return sentView(ctx, sent);
  },
});

const openDirect = defineTool({
  name: "chats_open_direct",
  section: "chats",
  title: "Личный чат с человеком",
  description: `Возвращает id личной переписки сотрудника с человеком; если её ещё нет — заводит пустую (собеседник
    ничего не увидит, пока ему не напишут). Нужен, чтобы читать переписку с человеком (chats_history) или переслать
    ему сообщения; просто написать — chats_send с user_id. Начать переписку можно только с теми, кому сотруднику
    можно писать («Кому можно»); ответить написавшему первым — можно. Свой id — «Избранное» (заметки себе).`,
  write: true,
  idempotent: true,
  input: { user_id: zId("id человека из people_find") },
  async run(a, ctx) {
    const chatId = await ctx.rpc<string>("chat_open_direct", { p_user: a.user_id });
    const [state, names] = await Promise.all([
      ctx.rpc<{ post: boolean }>("chat_direct_state", { p_chat: chatId }),
      ctx.people([a.user_id]),
    ]);
    return {
      chat_id: chatId,
      with: a.user_id === ctx.userId ? "Избранное" : names[a.user_id],
      can_write: state?.post ?? true,
      url: chatUrl(ctx, chatId),
    };
  },
});

const edit = defineTool({
  name: "chats_edit_message",
  section: "chats",
  title: "Изменить своё сообщение",
  description: `Заменяет текст своего сообщения (чужое изменить нельзя); у сообщения появится пометка «изменено».
    Текст заменяется целиком, прежний не восстановить. Вложения остаются. Опрос так не правится.`,
  write: true,
  destructive: true,
  input: { chat_id: zChat(), seq: zSeq(), text: zText("Новый текст целиком") },
  async run(a, ctx) {
    const body = await chatBody(ctx, a.text);
    const m = plainMessage(await messageBySeq(ctx, a.chat_id, a.seq), "изменить");
    if (m.poll) {
      throw new ToolError(
        `Сообщение №${a.seq} — опрос: его текст не правится (вопрос и варианты остались бы прежними). Закрыть — chats_poll_close, удалить — chats_delete_message`,
      );
    }
    const next = await ctx.rpc<ChatMessage>("chat_edit", {
      p_message: m.id,
      p_content: body.content,
      p_text: body.text,
    });
    return sentView(ctx, next);
  },
});

const remove = defineTool({
  name: "chats_delete_message",
  section: "chats",
  title: "Удалить сообщение",
  description: `Удаляет сообщение у всех участников — безвозвратно, вместе с файлами, реакциями и закрепом; в
    переписке останется строка «сообщение удалено». Своё — в любом чате; чужое — только владелец и админы группы.
    Только по прямой просьбе сотрудника.`,
  write: true,
  destructive: true,
  input: { chat_id: zChat(), seq: zSeq() },
  async run(a, ctx) {
    const m = await messageBySeq(ctx, a.chat_id, a.seq);
    await ctx.rpc("chat_delete_message", { p_message: m.id });
    return { deleted: true, chat_id: a.chat_id, seq: a.seq };
  },
});

const forward = defineTool({
  name: "chats_forward",
  section: "chats",
  title: "Переслать сообщения",
  description: `Пересылает сообщения одного чата в другие чаты сотрудника — с пометкой «Переслано от …» и с
    вложениями. comment — своё сообщение перед пересланным. Человеку в личную переписку: сначала chats_open_direct —
    он вернёт chat_id. Служебные строки и удалённые сообщения не пересылаются. Участники чатов-получателей получат
    уведомления.`,
  write: true,
  input: {
    chat_id: zChat(" — откуда пересылать"),
    seqs: z.array(zSeq()).min(1).max(50).describe("Номера сообщений этого чата"),
    to_chat_ids: z.array(zChat(" — куда")).min(1).max(20).describe("Чаты-получатели"),
    comment: zText("Сопроводительное сообщение").optional(),
  },
  async run(a, ctx) {
    const body = a.comment ? await chatBody(ctx, a.comment) : null;
    const messages = (await messagesBySeq(ctx, a.chat_id, a.seqs)).map((m) =>
      plainMessage(m, "переслать"),
    );
    const count = await ctx.rpc<number>("chat_forward", {
      p_messages: messages.map((m) => m.id),
      p_to: a.to_chat_ids,
      p_comment: body?.content ?? null,
      p_comment_text: body?.text ?? null,
    });
    return {
      forwarded: Number(count),
      to: a.to_chat_ids.map((id) => ({ chat_id: id, url: chatUrl(ctx, id) })),
    };
  },
});

const react = defineTool({
  name: "chats_react",
  section: "chats",
  title: "Поставить или снять реакцию",
  description: `Реакция-эмодзи сотрудника на сообщение (👍 ❤️ 😂 🔥 🙏 👀 ✅ или любой другой эмодзи); on = false —
    снять свою. Реакцию видят все участники, уведомление не уходит. Возвращает сообщение с реакциями.`,
  write: true,
  idempotent: true,
  input: {
    chat_id: zChat(),
    seq: zSeq(),
    emoji: z.string().min(1).max(16).describe("Эмодзи"),
    on: z.boolean().default(true).describe("true — поставить, false — снять"),
  },
  async run(a, ctx) {
    const m = plainMessage(await messageBySeq(ctx, a.chat_id, a.seq), "поставить реакцию");
    const next = await ctx.rpc<ChatMessage>("chat_react", {
      p_message: m.id,
      p_emoji: a.emoji,
      p_on: a.on,
    });
    return sentView(ctx, next, { detailed: true });
  },
});

const pin = defineTool({
  name: "chats_pin_message",
  section: "chats",
  title: "Закрепить или открепить сообщение",
  description: `Закрепляет сообщение в чате у всех участников (on = false — открепить). В группе закреплять может
    владелец и админы, а если в правилах группы разрешено — все. Закреплённые — chats_pinned.`,
  write: true,
  idempotent: true,
  input: {
    chat_id: zChat(),
    seq: zSeq(),
    on: z.boolean().default(true).describe("true — закрепить, false — открепить"),
  },
  async run(a, ctx) {
    const found = await messageBySeq(ctx, a.chat_id, a.seq);
    const m = a.on ? plainMessage(found, "закрепить") : found;
    await ctx.rpc("chat_pin", { p_message: m.id, p_on: a.on });
    return { chat_id: a.chat_id, seq: a.seq, pinned: a.on };
  },
});

const markRead = defineTool({
  name: "chats_mark_read",
  section: "chats",
  title: "Отметить прочитанным",
  description: `Отмечает чаты прочитанными от имени сотрудника: гаснут счётчики и уведомления чата, собеседник
    видит «прочитано». Вызывайте, ТОЛЬКО когда сотрудник прямо попросил отметить прочитанным, — чтение переписки
    инструментами ничего не отмечает, и так должно оставаться: иначе сотрудник пропустит сообщения, которые сам не
    видел. Один чат — можно до сообщения up_to_seq (не назад); несколько — целиком. Тема группы — отдельный чат:
    чтобы погасить группу с темами, передайте и id тем (chats_unread, chats_get).`,
  write: true,
  idempotent: true,
  input: {
    chat_ids: z.array(zChat()).min(1).max(200).describe("Чаты, которые отметить прочитанными"),
    up_to_seq: zSeq("Только для одного чата: прочитано до этого сообщения").optional(),
  },
  async run(a, ctx) {
    if (a.up_to_seq !== undefined && a.chat_ids.length !== 1) {
      throw new ToolError("up_to_seq — только когда в chat_ids один чат");
    }
    if (a.chat_ids.length === 1) {
      const seq = await ctx.rpc<number>("chat_mark_read", {
        p_chat: a.chat_ids[0],
        p_seq: a.up_to_seq ?? null,
      });
      return { chat_id: a.chat_ids[0], read_up_to_seq: Number(seq) };
    }
    const count = await ctx.rpc<number>("chat_mark_all_read", { p_chats: a.chat_ids });
    return { marked_chats: Number(count) };
  },
});

// ---------------------------------------------------------------- отложенные

async function scheduledView(ctx: ToolContext, rows: ChatScheduled[]) {
  const chats = await chatsByIds(
    ctx,
    rows.map((s) => s.chat_id),
  );
  const [names, tz] = await Promise.all([
    ctx.people(peopleIds(chats.map((c) => ({ peer_id: c.peer_id })))),
    ctx.timeZone(),
  ]);
  const byId = new Map(chats.map((c) => [c.id, c]));
  return rows.map((s) => {
    const c = byId.get(s.chat_id);
    return {
      id: s.id,
      chat_id: s.chat_id,
      chat: c ? chatName(c, chats, names) : undefined,
      send_at: zonedIso(s.send_at, tz),
      text: chatDocToMarkdown(s.content) || s.text,
      reply_to_seq: s.reply_to_seq ? Number(s.reply_to_seq) : undefined,
      files: (s.attachments ?? []).map(fileLabel),
      status: s.status === "failed" ? "не отправлено" : "ждёт отправки",
      error: s.error,
      url: ctx.link(`/chats/${s.chat_id}?scheduled=1`),
    };
  });
}

async function ownScheduled(ctx: ToolContext, id: string): Promise<ChatScheduled> {
  const rows =
    (await ctx.rpc<ChatScheduled[] | null>("chat_scheduled_list", { p_chat: null })) ?? [];
  const found = rows.find((s) => s.id === id);
  if (!found) {
    throw new ToolError(
      "Отложенное сообщение не найдено: уже отправлено или удалено [chat_scheduled_not_found]",
    );
  }
  return found;
}

const schedule = defineTool({
  name: "chats_schedule",
  section: "chats",
  title: "Отложить сообщение",
  description: `Ставит сообщение в очередь: портал сам отправит его от имени сотрудника в send_at (не раньше чем
    через минуту и не позже чем через год; до 100 ждущих). До отправки его видит только сотрудник; не отправилось
    (например, его убрали из чата) — ему придёт уведомление. В чат (chat_id) или человеку (user_id). Список —
    chats_scheduled.`,
  write: true,
  input: {
    ...zTarget,
    text: zText("Текст сообщения"),
    send_at: zMoment("Когда отправить"),
    reply_to_seq: zSeq("Ответить на сообщение этого чата").optional(),
  },
  async run(a, ctx) {
    const body = await chatBody(ctx, a.text);
    const chatId = await targetChat(ctx, a);
    const s = await ctx.rpc<ChatScheduled>("chat_schedule", {
      p_chat: chatId,
      p_content: body.content,
      p_text: body.text,
      p_send_at: new Date(a.send_at).toISOString(),
      p_reply_to: a.reply_to_seq ?? null,
      p_attachments: [],
    });
    return (await scheduledView(ctx, [s]))[0];
  },
});

const scheduled = defineTool({
  name: "chats_scheduled",
  section: "chats",
  title: "Свои отложенные сообщения",
  description: `Отложенные сообщения сотрудника, которые ещё не ушли (их видит только он): id, чат, когда уйдёт,
    текст; «не отправлено» — с причиной. Все или одного чата.`,
  input: { chat_id: zChat(" — только этого чата").optional() },
  async run(a, ctx) {
    const rows =
      (await ctx.rpc<ChatScheduled[] | null>("chat_scheduled_list", {
        p_chat: a.chat_id ?? null,
      })) ?? [];
    return { scheduled: await scheduledView(ctx, rows) };
  },
});

const reschedule = defineTool({
  name: "chats_scheduled_reschedule",
  section: "chats",
  title: "Перенести или отправить отложенное",
  description: `Меняет время своего отложенного сообщения (send_at) или отправляет его сразу (send_now = true) —
    тогда оно уходит в чат как обычное сообщение. Текст отложенного не меняется: чтобы исправить — удалите
    (chats_scheduled_delete) и отложите заново.`,
  write: true,
  input: {
    id: zId("id отложенного сообщения из chats_scheduled"),
    send_at: zMoment("Новое время отправки").optional(),
    send_now: z.boolean().default(false).describe("Отправить сейчас"),
  },
  async run(a, ctx) {
    if (a.send_now === !!a.send_at) {
      throw new ToolError("Укажите одно из двух: send_at (новое время) или send_now = true");
    }
    if (a.send_now) {
      const s = await ownScheduled(ctx, a.id);
      await explain(ctx.rpc("chat_scheduled_send_now", { p_id: a.id }), {
        chat_scheduled_failed: "Не удалось отправить отложенное сообщение",
      });
      return { sent: true, chat_id: s.chat_id, url: chatUrl(ctx, s.chat_id) };
    }
    const s = await ctx.rpc<ChatScheduled>("chat_scheduled_reschedule", {
      p_id: a.id,
      p_send_at: new Date(a.send_at as string).toISOString(),
    });
    return (await scheduledView(ctx, [s]))[0];
  },
});

const scheduledDelete = defineTool({
  name: "chats_scheduled_delete",
  section: "chats",
  title: "Удалить отложенное сообщение",
  description: `Удаляет своё отложенное сообщение из очереди — оно не будет отправлено. Отправленное так не
    отменить (для него — chats_delete_message).`,
  write: true,
  destructive: true,
  input: { id: zId("id отложенного сообщения из chats_scheduled") },
  async run(a, ctx) {
    const s = await ownScheduled(ctx, a.id);
    await ctx.rpc("chat_scheduled_delete", { p_id: a.id });
    return { deleted: true, chat_id: s.chat_id };
  },
});

// ---------------------------------------------------------------- опросы и «Прочитал»

const pollCreate = defineTool({
  name: "chats_poll_create",
  section: "chats",
  title: "Создать опрос",
  description: `Публикует в чате опрос от имени сотрудника (сообщение «Опрос: …»): вопрос и от 2 до 10 разных
    вариантов. multiple — можно выбрать несколько, anonymous — не видно, кто как голосовал. Участники получат
    уведомление, как о сообщении. Итоги — в chats_history (poll) или chats_message (кто как голосовал).`,
  write: true,
  input: {
    chat_id: zChat(),
    question: z.string().min(1).max(300).describe("Вопрос"),
    options: z
      .array(z.string().min(1).max(100))
      .min(2)
      .max(10)
      .describe("Варианты ответа (разные)"),
    multiple: z.boolean().default(false).describe("Можно выбрать несколько вариантов"),
    anonymous: z.boolean().default(false).describe("Анонимный опрос"),
  },
  async run(a, ctx) {
    const sent = await ctx.rpc<ChatMessage>("chat_poll_create", {
      p_chat: a.chat_id,
      p_question: a.question,
      p_options: a.options,
      p_multiple: a.multiple,
      p_anonymous: a.anonymous,
      p_client_id: crypto.randomUUID(),
    });
    return sentView(ctx, sent);
  },
});

const pollVote = defineTool({
  name: "chats_poll_vote",
  section: "chats",
  title: "Проголосовать в опросе",
  description: `Голос самого сотрудника в опросе — ТОЛЬКО по его прямой просьбе и за тот вариант, который он
    назвал: это его мнение, не решайте за него. option_ids — id вариантов из поля poll сообщения; новый вызов
    заменяет прежний выбор, пустой список — отозвать голос. В опросе без multiple — один вариант.`,
  write: true,
  idempotent: true,
  input: {
    chat_id: zChat(),
    seq: zSeq("Сообщение с опросом"),
    option_ids: z
      .array(z.string().min(1).max(10))
      .max(10)
      .describe("id выбранных вариантов (poll.options[].id); пусто — отозвать голос"),
  },
  async run(a, ctx) {
    const m = await messageBySeq(ctx, a.chat_id, a.seq);
    if (!m.poll) throw new ToolError(`В сообщении №${a.seq} нет опроса`);
    if (!m.poll.multiple && a.option_ids.length > 1) {
      throw new ToolError("В этом опросе можно выбрать только один вариант");
    }
    const unknown = a.option_ids.filter((id) => !m.poll?.options.some((o) => o.id === id));
    if (unknown.length) {
      throw new ToolError(
        `В опросе нет вариантов с id: ${unknown.join(", ")} — id из poll.options`,
      );
    }
    const next = await ctx.rpc<ChatMessage>("chat_poll_vote", {
      p_message: m.id,
      p_options: a.option_ids,
    });
    return sentView(ctx, next, { detailed: true });
  },
});

const pollClose = defineTool({
  name: "chats_poll_close",
  section: "chats",
  title: "Закрыть опрос",
  description: `Закрывает опрос: голосовать больше нельзя, итоги остаются. Открыть снова нельзя. Может автор
    опроса, владелец и админы группы.`,
  write: true,
  destructive: true,
  idempotent: true,
  input: { chat_id: zChat(), seq: zSeq("Сообщение с опросом") },
  async run(a, ctx) {
    const m = await messageBySeq(ctx, a.chat_id, a.seq);
    if (!m.poll) throw new ToolError(`В сообщении №${a.seq} нет опроса`);
    const next = await ctx.rpc<ChatMessage>("chat_poll_close", { p_message: m.id });
    return sentView(ctx, next, { detailed: true });
  },
});

const ack = defineTool({
  name: "chats_ack",
  section: "chats",
  title: "Отметить «Прочитал» у поста канала",
  description: `Ставит от имени сотрудника отметку «Прочитал» под постом канала (у сообщения есть read_confirm) —
    автор и админы канала увидят, что сотрудник ознакомился. Снять отметку нельзя. ТОЛЬКО по прямой просьбе
    сотрудника и после того, как он сам узнал содержание поста: это его подтверждение, а не агента.`,
  write: true,
  destructive: true,
  idempotent: true,
  input: { chat_id: zChat(), seq: zSeq("Пост канала") },
  async run(a, ctx) {
    const m = await messageBySeq(ctx, a.chat_id, a.seq);
    const next = await ctx.rpc<ChatMessage>("chat_ack", { p_message: m.id });
    return sentView(ctx, next);
  },
});

const ackRemind = defineTool({
  name: "chats_ack_remind",
  section: "chats",
  title: "Напомнить отметить «Прочитал»",
  description: `Шлёт уведомление «Отметьте „Прочитал“» всем, кто ещё не отметил пост канала. Может автор поста,
    владелец и админы канала, не чаще раза в час на пост. Кто отметил, а кто нет — chats_message. Возвращает, скольким
    ушло напоминание.`,
  write: true,
  input: { chat_id: zChat(), seq: zSeq("Пост канала") },
  async run(a, ctx) {
    const m = await messageBySeq(ctx, a.chat_id, a.seq);
    const count = await ctx.rpc<number>("chat_ack_remind", { p_message: m.id });
    return { reminded_people: Number(count) };
  },
});

export const CHAT_MESSAGE_TOOLS: ToolDef[] = [
  send,
  openDirect,
  edit,
  remove,
  forward,
  react,
  pin,
  markRead,
  schedule,
  scheduled,
  reschedule,
  scheduledDelete,
  pollCreate,
  pollVote,
  pollClose,
  ack,
  ackRemind,
];
