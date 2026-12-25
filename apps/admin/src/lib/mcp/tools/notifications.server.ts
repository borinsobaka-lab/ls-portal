import { z } from "zod/v4";

import {
  channelEnabled,
  NOTIF_KIND_BY_KEY,
  NOTIF_KINDS,
  withChannel,
  type NotifChannel,
  type NotifPrefs,
} from "@/lib/notifications/kinds";
import { notifLine, notifView } from "@/lib/notifications/view";

import { zonedIso } from "../time";
import {
  defineTool,
  ToolError,
  zId,
  zLimit,
  zMoment,
  type ToolContext,
  type ToolDef,
} from "../tool";

/**
 * «Уведомления»: лента сотрудника, счётчик непрочитанных, отметка
 * «прочитано» и личные настройки (пояс, «Не беспокоить», тихие часы, каналы
 * по видам) — те же RPC, что у раздела (`notif_*`, `portal_settings_*`).
 * Устройства для пушей, проверочные уведомления и вход в ботов мессенджеров —
 * только в портале.
 */

type NotifRow = {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  url: string | null;
  actor_id: string | null;
  actor_name: string | null;
  count: number;
  created_at: string;
  updated_at: string;
  read_at: string | null;
};
type Settings = {
  timezone: string;
  timezone_auto?: boolean;
  workday_end: string;
  prefs: NotifPrefs | null;
  dnd_until: string | null;
  quiet_enabled: boolean;
  quiet_from: string;
  quiet_to: string;
  quiet_weekends: boolean;
  email: string | null;
};

/** Виды, которые человек видит в настройках (служебные — нет). */
const KINDS = NOTIF_KINDS.filter((k) => !k.hidden);
/** Разделы видов: первая часть ключа («task») → подпись блока настроек («Задачи»). */
const GROUPS = new Map(KINDS.map((k) => [k.key.split(".")[0], k.group]));
const CHANNELS = ["push", "email", "messenger"] as const;
/** «Не беспокоить» агент ставит не дальше этого: забытая тишина на год — потерянные пуши. */
const DND_MAX_DAYS = 30;
const CHANNEL_LABEL: Record<NotifChannel, string> = {
  push: "пуш",
  email: "почта",
  messenger: "мессенджер",
};
const KIND_HELP = `Раздел — ${[...GROUPS].map(([key, label]) => `${key} («${label}»)`).join(", ")}; вид — ключ вида (например task.overdue), полный список — notifications_settings`;

const zTime = (what: string) =>
  z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "нужно время ЧЧ:ММ")
    .describe(`${what} — ЧЧ:ММ в часовом поясе сотрудника`);

function kindLabel(kind: string): string | undefined {
  const k = NOTIF_KIND_BY_KEY.get(kind);
  return k ? `${k.group}: ${k.label}` : undefined;
}

function settingsView(s: Settings, tz: string) {
  const prefs = s.prefs ?? {};
  const dndActive = !!s.dnd_until && Date.parse(s.dnd_until) > Date.now();
  return {
    timezone: s.timezone,
    timezone_mode:
      s.timezone_auto === false
        ? "выбран вручную"
        : "автоматически — по устройству, с которого открыт портал",
    workday_end: s.workday_end,
    do_not_disturb: dndActive ? { until: zonedIso(s.dnd_until, tz) } : "выключено",
    quiet_hours: s.quiet_enabled
      ? { from: s.quiet_from, to: s.quiet_to, all_weekends: s.quiet_weekends }
      : "выключены",
    email: s.email ?? "у сотрудника нет почты — письма не уходят",
    channels_note:
      "push — пуш на устройства, где сотрудник включил уведомления портала; email — письмо на почту; messenger — копия в Telegram или MAX, если сотрудник вошёл в бота личных уведомлений. Лента портала получает всё и не отключается.",
    kinds: KINDS.map((k) => ({
      kind: k.key,
      group: k.group,
      label: k.label,
      hint: k.hint,
      push: channelEnabled(prefs, k.key, "push"),
      email: channelEnabled(prefs, k.key, "email"),
      messenger: channelEnabled(prefs, k.key, "messenger"),
    })),
  };
}

async function loadSettings(ctx: ToolContext): Promise<Settings> {
  return ctx.rpc<Settings>("portal_settings_get");
}

// ================================================================ лента

const list = defineTool({
  name: "notifications_list",
  section: "notifications",
  title: "Лента уведомлений",
  description: `Уведомления портала сотрудника от новых к старым — как лента раздела «Уведомления»: о чём (title),
    что случилось (event), подробности (кто, срок, проект, время встречи), цитата (комментарий, сообщение,
    результат), время, прочитано ли, ссылка на предмет (задача, чат, встреча). Несколько событий по одному
    предмету собраны в одну строку (count). Сообщений обычных чатов в ленте нет — только упоминания, ответы,
    посты каналов; сами сообщения — в инструментах чатов. Хранится 90 дней. Следующая страница — before =
    next_before. Чтение ленты ничего не отмечает прочитанным.`,
  input: {
    unread_only: z.boolean().default(false).describe("Только непрочитанные"),
    kind: z.string().max(60).optional().describe(`Только один раздел или вид. ${KIND_HELP}`),
    limit: zLimit(100, 30),
    before: zMoment("Уведомления раньше этого момента (next_before прошлой страницы)").optional(),
  },
  async run(a, ctx) {
    const kind = a.kind?.trim();
    if (kind && !GROUPS.has(kind) && !NOTIF_KIND_BY_KEY.has(kind)) {
      throw new ToolError(`Нет такого раздела или вида уведомлений: «${kind}». ${KIND_HELP}`);
    }
    const [rows, unread, tz] = await Promise.all([
      ctx.rpc<NotifRow[]>("notif_list", {
        p_before: a.before ?? null,
        p_limit: a.limit,
        p_unread_only: a.unread_only,
        p_kinds: kind ? [kind] : null,
      }),
      ctx.rpc<number>("notif_unread_count"),
      ctx.timeZone(),
    ]);
    const items = rows ?? [];
    const full = items.length >= a.limit;
    return {
      unread_total: unread ?? 0,
      // Курсор — время строки как отдала база (с долями секунды), иначе строки на границе потеряются.
      next_before: full ? items[items.length - 1].updated_at : undefined,
      notifications: items.map((n) => {
        const view = notifView(n);
        const line = notifLine(view, n.actor_name);
        return {
          id: n.id,
          kind: n.kind,
          section: view.sectionLabel,
          title: line.title,
          event: line.event,
          details: line.meta,
          quote: line.quote,
          overdue: view.overdue || undefined,
          actor: n.actor_id ? { id: n.actor_id, name: n.actor_name ?? "Сотрудник" } : undefined,
          count: n.count > 1 ? n.count : undefined,
          at: zonedIso(n.updated_at, tz),
          unread: n.read_at ? undefined : true,
          url: n.url ? ctx.link(n.url) : undefined,
        };
      }),
    };
  },
});

const unread = defineTool({
  name: "notifications_unread_count",
  section: "notifications",
  title: "Сколько непрочитанных уведомлений",
  description: `Число непрочитанных уведомлений в ленте сотрудника — то же, что на значке «Уведомлений» в портале.
    Сами уведомления — notifications_list.`,
  input: {},
  async run(_a, ctx) {
    const count = (await ctx.rpc<number>("notif_unread_count")) ?? 0;
    return { unread: count, url: ctx.link("/notifications") };
  },
});

const markRead = defineTool({
  name: "notifications_mark_read",
  section: "notifications",
  title: "Отметить уведомления прочитанными",
  description: `Отмечает прочитанными выбранные уведомления (ids из notifications_list) или все сразу (all: true —
    как «Прочитать все» в портале). Вызывайте только по прямой просьбе сотрудника: прочитанное пропадает из
    его непрочитанных и со значка, вернуть отметку нельзя. Просто пересказать ленту — не повод отмечать.
    Возвращает, сколько строк ленты отмечено и сколько непрочитанных осталось.`,
  write: true,
  idempotent: true,
  input: {
    ids: z
      .array(zId("id уведомления из notifications_list"))
      .min(1)
      .max(200)
      .optional()
      .describe("Какие уведомления отметить"),
    all: z.boolean().default(false).describe("Отметить все непрочитанные (вместо ids)"),
  },
  async run(a, ctx) {
    if (a.all === !!a.ids) {
      throw new ToolError(
        "Передайте либо ids (какие отметить), либо all: true (все) — что-то одно",
      );
    }
    // Считаем по видимой ленте: база отмечает и скрытые строки (сообщения чатов,
    // которые в ленту не попадают) — её число сотруднику ничего не говорит.
    const before = (await ctx.rpc<number>("notif_unread_count")) ?? 0;
    await ctx.rpc<number>("notif_mark_read", { p_ids: a.all ? null : a.ids });
    const left = (await ctx.rpc<number>("notif_unread_count")) ?? 0;
    return { marked: Math.max(before - left, 0), unread_left: left };
  },
});

// ================================================================ настройки

const settings = defineTool({
  name: "notifications_settings",
  section: "notifications",
  title: "Настройки уведомлений",
  description: `Личные настройки уведомлений сотрудника: часовой пояс и конец рабочего дня, «Не беспокоить» (до
    какого момента), тихие часы, почта для писем и по каждому виду уведомлений — включены ли пуш, почта и
    мессенджер (kinds: ключ вида, раздел, название). Менять — notifications_settings_update. Устройства для
    пушей и вход в бота Telegram / MAX настраиваются только в портале (ссылка url).`,
  input: {},
  async run(_a, ctx) {
    const [s, tz] = await Promise.all([loadSettings(ctx), ctx.timeZone()]);
    return { ...settingsView(s, tz), url: ctx.link("/notifications/settings") };
  },
});

const settingsUpdate = defineTool({
  name: "notifications_settings_update",
  section: "notifications",
  title: "Изменить настройки уведомлений",
  description: `Меняет личные настройки уведомлений сотрудника — передавайте только то, что меняется. «Не
    беспокоить» (dnd_until): до этого момента пуши не приходят, уведомления копятся в ленте; null — выключить.
    Тихие часы: каждый день с quiet_from до quiet_to (по поясу сотрудника) пуши не приходят, quiet_weekends — и
    все выходные. channels — включить или выключить канал (push / email / messenger) у вида уведомлений или у
    целого раздела; почта по умолчанию выключена у всех видов, пуш и мессенджер — включены. Лента портала
    получает всё всегда. Часовой пояс влияет на «сегодня», сроки задач и тихие часы во всём портале. Возвращает
    настройки после изменения.`,
  write: true,
  idempotent: true,
  input: {
    dnd_until: zMoment("«Не беспокоить» до этого момента")
      .nullable()
      .optional()
      .describe(
        "«Не беспокоить» до этого момента (ISO 8601 со смещением, в будущем, не дальше 30 дней); null — выключить",
      ),
    quiet_enabled: z.boolean().optional().describe("Тихие часы каждый день: включить / выключить"),
    quiet_from: zTime("Начало тихих часов").optional(),
    quiet_to: zTime("Конец тихих часов").optional(),
    quiet_weekends: z
      .boolean()
      .optional()
      .describe("Тихо все выходные (действует с тихими часами)"),
    channels: z
      .array(
        z.object({
          kind: z.string().min(1).max(60).describe(`Вид или раздел уведомлений. ${KIND_HELP}`),
          channel: z
            .enum(CHANNELS)
            .describe("Канал: push — пуш, email — почта, messenger — Telegram / MAX"),
          enabled: z.boolean().describe("Включить (true) или выключить (false)"),
        }),
      )
      .min(1)
      .max(100)
      .optional()
      .describe("Изменения каналов по видам уведомлений"),
    timezone: z
      .string()
      .max(60)
      .optional()
      .describe(
        "Часовой пояс — имя IANA (Europe/Moscow, Asia/Yekaterinburg…) или auto — определять по устройству, с которого открыт портал",
      ),
    workday_end: zTime("Конец рабочего дня").optional(),
  },
  async run(a, ctx) {
    const p: Record<string, unknown> = {};
    if (a.dnd_until !== undefined) {
      if (a.dnd_until && Date.parse(a.dnd_until) <= Date.now()) {
        throw new ToolError(
          "dnd_until уже в прошлом — укажите момент в будущем или null, чтобы выключить",
        );
      }
      if (a.dnd_until && Date.parse(a.dnd_until) > Date.now() + DND_MAX_DAYS * 86_400_000) {
        throw new ToolError(
          `dnd_until дальше ${DND_MAX_DAYS} дней от сейчас: «Не беспокоить» на такой срок — почти наверняка ошибка в дате. Укажите момент ближе`,
        );
      }
      p.dnd_until = a.dnd_until ? new Date(a.dnd_until).toISOString() : null;
    }
    if (a.quiet_enabled !== undefined) p.quiet_enabled = a.quiet_enabled;
    if (a.quiet_from !== undefined) p.quiet_from = a.quiet_from;
    if (a.quiet_to !== undefined) p.quiet_to = a.quiet_to;
    if (a.quiet_weekends !== undefined) p.quiet_weekends = a.quiet_weekends;
    if (a.workday_end !== undefined) p.workday_end = a.workday_end;
    if (a.timezone !== undefined) {
      if (a.timezone === "auto") {
        p.timezone_auto = true;
      } else {
        try {
          new Intl.DateTimeFormat("en", { timeZone: a.timezone });
        } catch {
          throw new ToolError(
            `Нет такого часового пояса: «${a.timezone}». Нужно имя IANA, например Europe/Moscow`,
          );
        }
        p.timezone = a.timezone;
      }
    }

    const changed: string[] = [];
    if (a.channels) {
      // База заменяет prefs целиком и хранит только отличия от умолчаний —
      // правим текущие, как страница настроек (withChannel).
      let prefs: NotifPrefs = { ...((await loadSettings(ctx)).prefs ?? {}) };
      for (const c of a.channels) {
        const key = c.kind.trim();
        const keys = NOTIF_KIND_BY_KEY.has(key)
          ? [key]
          : GROUPS.has(key)
            ? KINDS.filter((k) => k.key.split(".")[0] === key).map((k) => k.key)
            : [];
        const visible = keys.filter((k) => !NOTIF_KIND_BY_KEY.get(k)?.hidden);
        if (visible.length === 0) {
          throw new ToolError(`Нет такого раздела или вида уведомлений: «${key}». ${KIND_HELP}`);
        }
        for (const k of visible) prefs = withChannel(prefs, k, c.channel, c.enabled);
        const what = NOTIF_KIND_BY_KEY.has(key)
          ? (kindLabel(key) ?? key)
          : `раздел «${GROUPS.get(key)}» (видов: ${visible.length})`;
        changed.push(`${what} — ${CHANNEL_LABEL[c.channel]}: ${c.enabled ? "вкл." : "выкл."}`);
      }
      p.prefs = prefs;
    }
    if (Object.keys(p).length === 0) throw new ToolError("Не передано ни одного изменения");

    const next = await ctx.rpc<Settings>("portal_settings_save", { p });
    return {
      changed_channels: changed,
      settings: { ...settingsView(next, next.timezone), url: ctx.link("/notifications/settings") },
    };
  },
});

export const NOTIFICATION_TOOLS: ToolDef[] = [list, unread, markRead, settings, settingsUpdate];
