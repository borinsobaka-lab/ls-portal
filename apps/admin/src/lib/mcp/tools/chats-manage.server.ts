import { z } from "zod/v4";

import { sourceText } from "@/lib/chats/content";
import { TOPIC_COLORS } from "@/lib/chats/topics";
import type { ChatFolder, ChatSource } from "@/lib/chats/types";

import { zonedIso } from "../time";
import { defineTool, ToolError, zId, zMoment, type ToolDef } from "../tool";
import { chatName, chatType, chatUrl, explain, loadChat, zChat } from "./chats-common.server";

/** Отказ второго шага действия — словами, для warning в ответе. */
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * «Чаты» — управление: свои настройки чата, группы и каналы, участники,
 * темы, папки, состав из оргструктуры, удаление. Те же RPC, что у кнопок
 * портала; кто что может — решает база (роль в чате, «Кому можно», права).
 */

const zPeople = (what: string) =>
  z.array(zId("id человека из people_find")).max(500).describe(what);

const zSources = z
  .array(
    z.object({
      kind: z.enum(["all", "unit"]).describe("all — вся компания, unit — подразделение"),
      unit_id: zId("id подразделения из chats_source_options (для kind = unit)").optional(),
      scope: z
        .enum(["all", "heads"])
        .default("all")
        .describe("Из подразделения: all — все сотрудники, heads — руководители и заместители"),
      with_subunits: z.boolean().default(true).describe("Вместе с подразделениями ниже"),
    }),
  )
  .max(20);

const sourcesArg = (sources: z.infer<typeof zSources>) =>
  sources.map((s) => {
    if (s.kind === "unit" && !s.unit_id) {
      throw new ToolError("У источника kind = unit нужен unit_id — из chats_source_options");
    }
    return {
      kind: s.kind,
      unit_id: s.kind === "unit" ? s.unit_id : null,
      scope: s.scope,
      with_subunits: s.with_subunits,
    };
  });

const mySettings = defineTool({
  name: "chats_set_my_settings",
  section: "chats",
  title: "Свои настройки чата",
  description: `Личные настройки чата сотрудника (другие участники их не видят): notify — о чём уведомлять (all — обо
    всём, mentions — только упоминания и ответы ему, none — ни о чём); muted_until — тишина до момента (уведомления
    без звука, упоминания приходят), null — снять; pinned — закрепить чат вверху своего списка. Передавайте только
    то, что меняется. У группы с темами уведомления группы строже темы: тишина группы — тишина во всех темах.`,
  write: true,
  idempotent: true,
  input: {
    chat_id: zChat(),
    notify: z.enum(["all", "mentions", "none"]).optional().describe("О чём уведомлять"),
    muted_until: zMoment("Тишина до этого момента")
      .nullable()
      .optional()
      .describe("Тишина до момента — ISO 8601 со смещением; null — снять тишину"),
    pinned: z.boolean().optional().describe("Закрепить чат вверху списка (false — открепить)"),
  },
  async run(a, ctx) {
    if (a.notify === undefined && a.muted_until === undefined && a.pinned === undefined) {
      throw new ToolError("Не передано ни одной настройки");
    }
    if (a.muted_until && Date.parse(a.muted_until) <= Date.now()) {
      throw new ToolError(
        "muted_until уже в прошлом — укажите момент в будущем или null, чтобы снять тишину",
      );
    }
    const current = await loadChat(ctx, a.chat_id);
    let notify = current.notify;
    let mutedUntil = current.muted_until;
    if (a.notify !== undefined || a.muted_until !== undefined) {
      notify = a.notify ?? current.notify;
      mutedUntil =
        a.muted_until === undefined
          ? current.muted_until
          : a.muted_until
            ? new Date(a.muted_until).toISOString()
            : null;
      await ctx.rpc("chat_set_notify", {
        p_chat: a.chat_id,
        p_notify: notify,
        p_muted_until: mutedUntil,
      });
    }
    let pinned = !!current.pinned_at;
    let warning: string | undefined;
    if (a.pinned !== undefined) {
      try {
        await ctx.rpc("chat_set_pinned", { p_chat: a.chat_id, p_on: a.pinned });
        pinned = a.pinned;
      } catch (e) {
        // Уведомления уже сохранены — отказ целиком скрыл бы это от агента.
        if (a.notify === undefined && a.muted_until === undefined) throw e;
        warning = `Уведомления сохранены, а закреп чата в списке не изменён: ${errorText(e)}`;
      }
    }
    return {
      chat_id: current.id,
      notify,
      muted_until: zonedIso(mutedUntil, await ctx.timeZone()),
      pinned,
      warning,
    };
  },
});

// ---------------------------------------------------------------- группы и каналы

const create = defineTool({
  name: "chats_create",
  section: "chats",
  title: "Создать группу или канал",
  description: `Создаёт групповой чат; сотрудник — его владелец. channel = true — канал: пишут только владелец и
    админы, у постов отметка «Прочитал» (нужно право «Каналы и объявления» — у кого его нет, получит отказ).
    member_ids — кого добавить сразу (только те, кому сотруднику можно писать, — people_find, can); sources — состав
    из оргструктуры: вся компания или подразделения (chats_source_options), такие участники добавляются и
    убираются сами. Возвращает id и ссылку. Картинку группы ставят в портале.`,
  write: true,
  input: {
    title: z.string().min(1).max(100).describe("Название"),
    description: z.string().max(1000).optional().describe("Описание"),
    channel: z.boolean().default(false).describe("Канал, а не группа"),
    member_ids: zPeople("Участники").optional(),
    sources: zSources.optional().describe("Состав из оргструктуры"),
  },
  async run(a, ctx) {
    const sources = sourcesArg(a.sources ?? []);
    const call = ctx.rpc<string>("chat_create_ex", {
      p: {
        title: a.title,
        description: a.description,
        channel: a.channel,
        members: a.member_ids ?? [],
        sources,
      },
    });
    // Отказ в канале база отдаёт тем же кодом, что и чужое подразделение.
    const id = await (a.channel && sources.length === 0
      ? explain(call, {
          chat_sources_forbidden:
            "Создавать каналы может только сотрудник с правом «Каналы и объявления»",
        })
      : call);
    const c = await loadChat(ctx, id);
    return {
      id,
      type: chatType(c),
      title: c.title,
      members: c.member_count,
      url: chatUrl(ctx, id),
    };
  },
});

const WHO = z.enum(["admins", "all"]);

const update = defineTool({
  name: "chats_update",
  section: "chats",
  title: "Изменить группу или канал",
  description: `Название, описание и правила группы или канала — может владелец и админы. Правила: who_posts — кто
    пишет, who_pins — кто закрепляет сообщения, who_adds — кто добавляет участников (admins — владелец и админы, all —
    все участники; в канале пишут всегда только админы). topics — включить или выключить темы группы (как в
    Telegram: темы — отдельные ленты внутри группы; выключить можно, когда тем нет; в канале тем не бывает),
    topic_create — кто заводит темы. Передавайте только то, что меняется. Переименование видно в чате служебной
    строкой.`,
  write: true,
  input: {
    chat_id: zChat(" (группа или канал)"),
    title: z.string().min(1).max(100).optional().describe("Новое название"),
    description: z
      .string()
      .max(1000)
      .nullable()
      .optional()
      .describe("Новое описание; null — убрать"),
    who_posts: WHO.optional().describe("Кто пишет"),
    who_pins: WHO.optional().describe("Кто закрепляет сообщения"),
    who_adds: WHO.optional().describe("Кто добавляет участников"),
    topics: z.boolean().optional().describe("Темы в группе: включить или выключить"),
    topic_create: WHO.optional().describe("Кто заводит темы"),
  },
  async run(a, ctx) {
    const p: Record<string, unknown> = {};
    if (a.title !== undefined) p.title = a.title;
    if (a.description !== undefined) p.description = a.description;
    if (a.who_posts || a.who_pins || a.who_adds) {
      p.settings = { post: a.who_posts, pin: a.who_pins, add: a.who_adds };
    }
    const topics = a.topics !== undefined || a.topic_create !== undefined;
    if (Object.keys(p).length === 0 && !topics) {
      throw new ToolError("Не передано ни одного поля для изменения");
    }
    const updated = Object.keys(p).length > 0;
    if (updated) await ctx.rpc("chat_update", { p_chat: a.chat_id, p });
    let warning: string | undefined;
    if (topics) {
      try {
        const on = a.topics ?? !!(await loadChat(ctx, a.chat_id)).settings?.topics;
        await ctx.rpc("chat_topics_enable", {
          p_chat: a.chat_id,
          p_on: on,
          p_create: a.topic_create ?? null,
        });
      } catch (e) {
        // Название и правила уже сохранены — отказ целиком скрыл бы это от агента.
        if (!updated) throw e;
        warning = `Название, описание и правила сохранены, а настройка тем не изменена: ${errorText(e)}`;
      }
    }
    const c = await loadChat(ctx, a.chat_id);
    const s = c.settings ?? {};
    return {
      id: c.id,
      type: chatType(c),
      title: c.title,
      description: c.description,
      who_posts: s.post ?? "all",
      who_pins: s.pin ?? "admins",
      who_adds: s.add ?? "admins",
      topics: !!s.topics,
      topic_create: s.topics ? (s.topic_create ?? "admins") : undefined,
      warning,
      url: chatUrl(ctx, c.id),
    };
  },
});

const membersAdd = defineTool({
  name: "chats_members_add",
  section: "chats",
  title: "Добавить участников",
  description: `Добавляет людей в группу или канал (в темы группы они попадают сами). Может владелец и админы, а
    если правила группы разрешают — любой участник; добавить можно только тех, кому сотруднику можно писать
    (people_find, can). Новые участники не видят в счётчике прежнюю переписку как непрочитанную. В чате появится
    служебная строка «добавил(а)». Возвращает, сколько человек добавлено (уже состоявшие не считаются).`,
  write: true,
  input: {
    chat_id: zChat(" (группа или канал)"),
    user_ids: zPeople("Кого добавить").min(1).describe("Кого добавить — id людей из people_find"),
  },
  async run(a, ctx) {
    const added = await ctx.rpc<number>("chat_members_add", {
      p_chat: a.chat_id,
      p_users: a.user_ids,
    });
    return { added: Number(added), chat_id: a.chat_id };
  },
});

const memberRemove = defineTool({
  name: "chats_member_remove",
  section: "chats",
  title: "Убрать участника",
  description: `Исключает человека из группы или канала (и из всех тем группы): он перестаёт видеть чат. Может
    владелец (кого угодно, кроме себя — для себя chats_leave) и админ (обычных участников). Участника из оргструктуры
    (auto в chats_get) так не убрать — состав меняется в оргструктуре. В чате появится строка «исключил(а)».`,
  write: true,
  destructive: true,
  input: {
    chat_id: zChat(" (группа или канал)"),
    user_id: zId("id участника из chats_get"),
  },
  async run(a, ctx) {
    if (a.user_id === ctx.userId) {
      throw new ToolError("Себя из группы убирает chats_leave");
    }
    await explain(ctx.rpc("chat_member_remove", { p_chat: a.chat_id, p_user: a.user_id }), {
      chat_not_group: "Убрать участника можно только из группы или канала",
    });
    return { removed: true, chat_id: a.chat_id, user_id: a.user_id };
  },
});

const leave = defineTool({
  name: "chats_leave",
  section: "chats",
  title: "Выйти из группы",
  description: `Сотрудник выходит из группы или канала: чат пропадает из его списка, вернуться можно, только если
    его снова добавят. Если он владелец — владельцем станет админ или самый давний участник; если он последний
    участник — группа удаляется с перепиской. Из личной переписки, «Избранного», чата проекта и из состава по
    оргструктуре выйти нельзя. Только по прямой просьбе сотрудника.`,
  write: true,
  destructive: true,
  input: { chat_id: zChat(" (группа или канал)") },
  async run(a, ctx) {
    await explain(ctx.rpc("chat_member_remove", { p_chat: a.chat_id, p_user: ctx.userId }), {
      chat_not_group: "Выйти можно только из группы или канала",
    });
    return { left: true, chat_id: a.chat_id };
  },
});

const memberRole = defineTool({
  name: "chats_member_set_role",
  section: "chats",
  title: "Назначить или снять админа",
  description: `Меняет роль участника группы или канала: admin — админ (пишет в канале, закрепляет, добавляет и
    убирает участников, правит группу), member — обычный участник. Может только владелец группы. Роль действует и в
    темах группы.`,
  write: true,
  idempotent: true,
  input: {
    chat_id: zChat(" (группа или канал)"),
    user_id: zId("id участника из chats_get"),
    role: z.enum(["admin", "member"]).describe("Новая роль"),
  },
  async run(a, ctx) {
    await explain(
      ctx.rpc("chat_member_set_role", { p_chat: a.chat_id, p_user: a.user_id, p_role: a.role }),
      { chat_role_invalid: "Роль меняют участнику этого чата, кроме владельца" },
    );
    return { chat_id: a.chat_id, user_id: a.user_id, role: a.role };
  },
});

const deleteChat = defineTool({
  name: "chats_delete_chat",
  section: "chats",
  title: "Удалить чат",
  description: `Удаляет чат целиком и БЕЗВОЗВРАТНО — у всех участников, со всей перепиской и файлами. Личная
    переписка: удалить может любой из двух собеседников, она исчезнет У ОБОИХ (следующее сообщение заведёт новый
    пустой чат). Группа или канал: только владелец; вместе с ней удаляются все её темы. Тема группы: её автор,
    владелец или админы группы. «Избранное» и чат проекта так не удаляются. Только по прямой и однозначной просьбе
    сотрудника; назовите ему, что именно будет удалено, до вызова.`,
  write: true,
  destructive: true,
  input: { chat_id: zChat() },
  async run(a, ctx) {
    const c = await loadChat(ctx, a.chat_id);
    const title = chatName(c, [], await ctx.people([c.peer_id]));
    if (c.kind === "direct") {
      await ctx.rpc("chat_delete_direct", { p_chat: c.id });
    } else if (c.kind === "group") {
      await ctx.rpc("chat_delete_group", { p_chat: c.id });
    } else if (c.kind === "topic") {
      await explain(ctx.rpc("chat_topic_delete", { p_topic: c.id }), {
        chat_forbidden: "Удалить тему может её автор, владелец и админы группы",
      });
    } else {
      throw new ToolError(
        c.kind === "self"
          ? "«Избранное» не удаляется"
          : "Чат проекта удаляется только вместе с проектом в «Задачах»",
      );
    }
    return { deleted: true, type: chatType(c), title };
  },
});

// ---------------------------------------------------------------- темы

const COLORS = Object.keys(TOPIC_COLORS) as [string, ...string[]];
const COLOR_HELP = Object.entries(TOPIC_COLORS)
  .map(([key, c]) => `${key} — ${c.label.toLowerCase()}`)
  .join(", ");

const topicSave = defineTool({
  name: "chats_topic_save",
  section: "chats",
  title: "Создать или изменить тему группы",
  description: `Тема — отдельная лента внутри группы (как в Telegram) со своим id чата: в неё пишут chats_send, читают
    chats_history. Новая тема: chat_id группы и title (в группе должны быть включены темы — chats_update, topics;
    заводят темы админы или, если разрешено, все участники). Изменить: topic_id и то, что меняется, — название, цвет,
    closed (закрытая тема: пишут только владелец и админы; false — открыть снова). Правит тему её автор, владелец и
    админы группы. Участники темы — все участники группы. Удалить тему — chats_delete_chat.`,
  write: true,
  input: {
    chat_id: zChat(" группы — для новой темы").optional(),
    topic_id: zId("id темы из chats_get — изменить её").optional(),
    title: z.string().min(1).max(100).optional().describe("Название темы"),
    color: z.enum(COLORS).optional().describe(`Цвет темы: ${COLOR_HELP}`),
    closed: z.boolean().optional().describe("Закрыть тему (только при изменении)"),
  },
  async run(a, ctx) {
    if (!!a.chat_id === !!a.topic_id) {
      throw new ToolError("Укажите одно из двух: chat_id (новая тема в группе) или topic_id");
    }
    let id = a.topic_id;
    if (a.chat_id) {
      if (!a.title) throw new ToolError("Для новой темы нужен title");
      id = await ctx.rpc<string>("chat_topic_create", {
        p_chat: a.chat_id,
        p_title: a.title,
        p_color: a.color ?? null,
      });
    } else {
      const p: Record<string, unknown> = {};
      if (a.title !== undefined) p.title = a.title;
      if (a.color !== undefined) p.color = a.color;
      if (a.closed !== undefined) p.closed = a.closed;
      if (Object.keys(p).length === 0) {
        throw new ToolError("Не передано ни одного поля для изменения");
      }
      await explain(ctx.rpc("chat_topic_update", { p_topic: a.topic_id, p }), {
        chat_forbidden: "Править тему может её автор, владелец и админы группы",
      });
    }
    const t = await loadChat(ctx, id as string);
    return {
      id: t.id,
      title: t.title,
      group: t.parent_title,
      color: t.settings?.color,
      closed: !!t.settings?.closed,
      url: chatUrl(ctx, t.id),
    };
  },
});

// ---------------------------------------------------------------- папки

const FOLDER_COLORS = [
  "green",
  "yellow",
  "orange",
  "red",
  "purple",
  "blue",
  "sky",
  "lime",
  "pink",
  "gray",
] as const;

const folderSave = defineTool({
  name: "chats_folder_save",
  section: "chats",
  title: "Создать или изменить папку чатов",
  description: `Своя папка сотрудника в разделе «Чаты» (до 20 папок, видит только он). Без folder_id — новая папка
    (нужен title). С folder_id — изменить: title, color, chat_ids — список чатов папки ЦЕЛИКОМ (заменяет прежний;
    чтобы добавить один чат, возьмите текущие из chats_folders и допишите). Чаты, где сотрудник не участник, в
    папку не попадут.`,
  write: true,
  input: {
    folder_id: zId("id папки из chats_folders — изменить её").optional(),
    title: z.string().min(1).max(40).optional().describe("Название папки"),
    chat_ids: z.array(zChat()).max(500).optional().describe("Чаты папки — список целиком"),
    color: z.enum(FOLDER_COLORS).optional().describe("Цвет папки"),
  },
  async run(a, ctx) {
    let title = a.title;
    let chatIds = a.chat_ids;
    if (a.folder_id) {
      const all = (await ctx.rpc<ChatFolder[] | null>("chat_folders_list")) ?? [];
      const current = all.find((f) => f.id === a.folder_id);
      if (!current) throw new ToolError("Папка не найдена — id из chats_folders");
      title ??= current.title;
      chatIds ??= current.chat_ids;
    } else if (!title) {
      throw new ToolError("Для новой папки нужен title");
    }
    const id = await ctx.rpc<string>("chat_folder_save", {
      p_id: a.folder_id ?? null,
      p_title: title,
      p_chat_ids: chatIds ?? [],
      p_sort_order: null,
      p_color: a.color ?? null,
    });
    const saved = ((await ctx.rpc<ChatFolder[] | null>("chat_folders_list")) ?? []).find(
      (f) => f.id === id,
    );
    return { id, title: saved?.title, color: saved?.color, chats: saved?.chat_ids.length ?? 0 };
  },
});

const folderDelete = defineTool({
  name: "chats_folder_delete",
  section: "chats",
  title: "Удалить папку чатов",
  description: `Удаляет свою папку сотрудника. Сами чаты и переписка остаются — пропадает только папка.`,
  write: true,
  destructive: true,
  input: { folder_id: zId("id папки из chats_folders") },
  async run(a, ctx) {
    const all = (await ctx.rpc<ChatFolder[] | null>("chat_folders_list")) ?? [];
    const current = all.find((f) => f.id === a.folder_id);
    if (!current) throw new ToolError("Папка не найдена — id из chats_folders");
    await ctx.rpc("chat_folder_delete", { p_id: a.folder_id });
    return { deleted: true, title: current.title };
  },
});

// ---------------------------------------------------------------- состав из оргструктуры

const sourceOptions = defineTool({
  name: "chats_source_options",
  section: "chats",
  title: "Из чего собрать состав чата",
  description: `Что сотрудник может привязать к группе или каналу как автоматический состав: всю компанию (company —
    нужно право «Каналы и объявления») и подразделения — с id и названиями (с правом — любые, иначе те, где он
    руководитель или заместитель, и ниже). Участники из такого состава добавляются и убираются сами вслед за
    оргструктурой. Привязать — chats_sources_set или sources в chats_create.`,
  input: {},
  async run(_a, ctx) {
    const [options, units] = await Promise.all([
      ctx.rpc<{ announce: boolean; units: string[] }>("chat_source_options"),
      ctx.rpc<{ id: string; parent_id: string | null; name: string }[] | null>("company_structure"),
    ]);
    const byId = new Map((units ?? []).map((u) => [u.id, u]));
    return {
      company: !!options?.announce,
      can_create_channel: !!options?.announce,
      units: (options?.units ?? []).map((id) => {
        const u = byId.get(id);
        return {
          id,
          name: u?.name,
          parent: u?.parent_id ? byId.get(u.parent_id)?.name : undefined,
        };
      }),
    };
  },
});

const sourcesSet = defineTool({
  name: "chats_sources_set",
  section: "chats",
  title: "Задать состав чата из оргструктуры",
  description: `Заменяет список источников состава группы или канала ЦЕЛИКОМ: вся компания и / или подразделения
    (все сотрудники или только руководители, с подразделениями ниже или без). Люди из источников сразу становятся
    участниками (auto), убранный источник — уходят те, кто был только из него; добавленные вручную остаются. Пустой
    список — отвязать оргструктуру. Может владелец и админы чата; привязать можно только то, что отдаёт
    chats_source_options. Текущие источники — chats_get (members_from_structure).`,
  write: true,
  destructive: true,
  input: {
    chat_id: zChat(" (группа или канал)"),
    sources: zSources.describe("Источники состава — список целиком"),
  },
  async run(a, ctx) {
    await ctx.rpc("chat_sources_save", { p_chat: a.chat_id, p_sources: sourcesArg(a.sources) });
    const [saved, chat] = await Promise.all([
      ctx.rpc<{ sources: ChatSource[] }>("chat_sources_get", { p_chat: a.chat_id }),
      loadChat(ctx, a.chat_id),
    ]);
    return {
      chat_id: a.chat_id,
      members_from_structure: (saved?.sources ?? []).map(sourceText),
      members: chat.member_count,
    };
  },
});

export const CHAT_MANAGE_TOOLS: ToolDef[] = [
  mySettings,
  create,
  update,
  membersAdd,
  memberRemove,
  leave,
  memberRole,
  deleteChat,
  topicSave,
  folderSave,
  folderDelete,
  sourceOptions,
  sourcesSet,
];
