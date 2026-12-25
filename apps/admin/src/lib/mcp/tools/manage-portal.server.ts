import { z } from "zod/v4";

import { effectiveDiff } from "@/lib/access/logic";
import type { AccessLogRow, Effective } from "@/lib/access/types";
import {
  formatMetric,
  formatMs,
  formatShare,
  METRICS,
  pageRows,
  periodDays,
  requestLabel,
  routeLabel,
  slowShare,
  type TelemetryOverview,
} from "@/lib/telemetry/report";

import { isMcpSection, MCP_SECTION_LABEL } from "../sections";
import { zonedIso } from "../time";
import { defineTool, ToolError, zId, zLimit, type ToolContext, type ToolDef } from "../tool";
import {
  fitRows,
  loadCatalog,
  loadKbBaseNames,
  loadStudios,
  nameMap,
  person,
  rows,
} from "./manage-common.server";

/**
 * «Управление»: «Журнал» доступа, «Знания» (базы знаний), «Портал» —
 * «Скорость и ошибки», подключения ИИ-агентов, чат-боты (только обзор). Базы
 * знаний портал ведёт таблицей `kb_bases` под RLS (`kb_is_admin`) — так же и
 * здесь; остальное — RPC страниц.
 */

// ================================================================ журнал

/** Подписи действий журнала — как в `components/access/log-list.tsx`. */
const ACTION_LABEL: Record<string, string> = {
  effective: "Права пересчитаны",
  assign: "Выдана роль",
  "assign.update": "Изменено назначение",
  unassign: "Снята роль",
  "personal.update": "Личные права",
  "role.create": "Новая роль",
  "role.update": "Изменена роль",
  "role.reach": "Кому можно — роль",
  "user.deny": "Личные запреты",
  "role.delete": "Удалена роль",
  "user.create": "Добавлен в портал",
  "user.update": "Изменены данные",
  "user.block": "Заблокирован",
  "user.unblock": "Разблокирован",
  "user.remove": "Убран из портала",
  "unit.create": "Новое подразделение",
  "unit.update": "Подразделение",
  "unit.delete": "Удалено подразделение",
  "member.set": "Состав подразделения",
  "position.save": "Должность",
  "position.delete": "Удалена должность",
  "brand.save": "Бренд",
  "brand.delete": "Удалён бренд",
  "studio.update": "Клуб",
  "studio.create": "Новый клуб",
  "studio.owners": "Собственники клуба",
  import: "Перенос «Доступов»",
};

/** Фильтр «Что» страницы журнала. */
const LOG_GROUPS: Record<string, string[]> = {
  roles: ["role.create", "role.update", "role.reach", "role.delete"],
  assign: ["assign", "assign.update", "unassign", "personal.update", "user.deny"],
  users: ["user.create", "user.update", "user.block", "user.unblock", "user.remove"],
  structure: [
    "unit.create",
    "unit.update",
    "unit.delete",
    "member.set",
    "position.save",
    "position.delete",
    "brand.save",
    "brand.delete",
    "studio.update",
    "studio.create",
    "studio.owners",
  ],
  effective: ["effective", "import"],
};

const log = defineTool({
  name: "manage_access_log",
  section: "manage",
  title: "Журнал доступа",
  description: `Журнал изменений доступа — «Управление» → «Журнал»: кто, когда и что менял в ролях, назначениях, людях и
    структуре, от новых к старым. У строки «Права пересчитаны» — что у человека добавилось (added) и что ушло (removed).
    Фильтры: человек (user_id — история в его карточке), вид изменений, поиск по тексту. Весь журнал открыт с правом
    «Журнал изменений доступа» или «Создаёт и меняет роли»; историю одного человека видит и тот, кто им управляет.
    Просматриваются последние 1000 записей; постранично — next_offset (длинная страница может вернуть меньше limit).`,
  rights: ["audit.view", "roles.manage", "users.manage"],
  input: {
    user_id: zId("Только записи об этом человеке (id из manage_users_list)").optional(),
    group: z
      .enum(["roles", "assign", "users", "structure", "effective"])
      .optional()
      .describe(
        "Что менялось: roles — роли, assign — назначения, личные права и запреты, users — люди (данные, блокировка), structure — структура и сеть клубов, effective — пересчёт прав",
      ),
    query: z.string().max(200).optional().describe("Поиск: кто менял, о ком, что"),
    limit: zLimit(200, 50),
    offset: z.number().int().min(0).default(0).describe("Сколько записей пропустить"),
  },
  async run(a, ctx) {
    const filtered = !!(a.group || a.query);
    const [all, catalog, studios, bases, tz] = await Promise.all([
      ctx.rpc<AccessLogRow[]>("access_log_list", {
        p_user: a.user_id ?? null,
        p_limit: filtered ? 1000 : Math.min(1000, a.offset + a.limit + 1),
      }),
      loadCatalog(ctx),
      loadStudios(ctx),
      loadKbBaseNames(ctx),
      ctx.timeZone(),
    ]);
    const term = (a.query ?? "").trim().toLowerCase();
    const actions = a.group ? LOG_GROUPS[a.group] : null;
    const found = (all ?? []).filter(
      (r) =>
        (!actions || actions.includes(r.action)) &&
        (!term ||
          `${r.summary ?? ""} ${r.actor_name ?? ""} ${r.target_name ?? ""} ${ACTION_LABEL[r.action] ?? ""}`
            .toLowerCase()
            .includes(term)),
    );
    const slice = found.slice(a.offset, a.offset + a.limit);
    const names = {
      studio: nameMap(studios, (s) => s.name),
      kbBase: nameMap(bases, (b) => b.title),
      perm: new Map(catalog.map((p) => [p.key, p.label])),
    };
    // Записи, что помещаются в ответ: остальные — следующей страницей.
    const page = fitRows(
      slice.map((r) => {
        const diff =
          r.action === "effective"
            ? effectiveDiff(
                (r.details?.before ?? null) as Effective | null,
                (r.details?.after ?? null) as Effective | null,
                names,
              )
            : null;
        const label = ACTION_LABEL[r.action] ?? r.action;
        return {
          id: r.id,
          at: zonedIso(r.at, tz),
          action: label,
          summary: r.summary && r.summary !== label ? r.summary : undefined,
          by: r.actor_id ? { id: r.actor_id, name: r.actor_name } : "автоматически",
          about: r.target_user ? { id: r.target_user, name: r.target_name } : undefined,
          role_id: r.target_role,
          reason: typeof r.details?.reason === "string" ? r.details.reason : undefined,
          added: diff?.added,
          removed: diff?.removed,
        };
      }),
    );
    const more = found.length > a.offset + page.length;
    return {
      has_more: more || undefined,
      next_offset: more ? a.offset + page.length : undefined,
      url: ctx.link(a.user_id ? `/access/users/${a.user_id}` : "/access/log"),
      entries: page,
    };
  },
});

// ================================================================ базы знаний

type KbBaseRow = {
  id: string;
  title: string;
  rail_title: string;
  icon: string;
  description: string;
  sort_order: number;
  protect_content: boolean;
  brand_color: string | null;
};
const KB_COLUMNS =
  "id, title, rail_title, icon, description, sort_order, protect_content, brand_color";

/** Иконки базы — ключи набора портала (`KB_ICONS` в lib/kb/icons.ts). */
const KB_ICON_LABEL: Record<string, string> = {
  notebook: "блокнот",
  book: "книга",
  book2: "книга с закладкой",
  "book-bookmark": "справочник",
  academic: "обучение",
  diploma: "диплом",
  documents: "документы",
  case: "бизнес",
  money: "финансы",
  users: "команда",
  chat: "общение",
  dumbbell: "тренировки",
  "hand-heart": "сервис",
  heart: "забота",
  lightbulb: "идеи",
  target: "цели",
  rocket: "запуск",
  flag: "стандарты",
  crown: "франшиза",
  star: "звезда",
  shield: "правила",
};
const KB_ICON_KEYS = Object.keys(KB_ICON_LABEL) as [string, ...string[]];
const zKbIcon = z.enum(KB_ICON_KEYS).describe(
  `Иконка базы: ${Object.entries(KB_ICON_LABEL)
    .map(([key, label]) => `${key} — ${label}`)
    .join(", ")}`,
);
const zKbColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "цвет — в формате #RRGGBB")
  .describe(
    "Фирменный цвет базы, #RRGGBB: им красятся иконка, надзаголовки, выделение внутри базы",
  );
const zKbBase = zId("id базы знаний из manage_kb_bases");
const KB_RIGHTS = ["kb.admin"] as const;

const loadKbBases = (ctx: ToolContext) =>
  rows<KbBaseRow>(
    ctx.db.from("kb_bases").select(KB_COLUMNS).order("sort_order").order("created_at"),
  );

const kbBaseView = (b: KbBaseRow, ctx: ToolContext, index?: number) => ({
  id: b.id,
  title: b.title,
  tab_title: b.rail_title !== b.title ? b.rail_title : undefined,
  icon: b.icon,
  description: b.description,
  color: b.brand_color,
  protect_content: b.protect_content || undefined,
  position: index === undefined ? undefined : index + 1,
  url: ctx.link(`/kb/${b.id}`),
});

const kbBases = defineTool({
  name: "manage_kb_bases",
  section: "manage",
  title: "Базы знаний: настройки",
  description: `Все базы знаний с настройками — «Управление» → «Знания»: id, название, подпись вкладки, иконка,
    описание, фирменный цвет, защита содержимого, порядок (так стоят вкладки баз в шапке). Кто видит базу и кто её
    правит, задаётся ролями (право kb.base в manage_role_update), а не здесь. Сколько места занимают файлы —
    manage_kb_storage.`,
  rights: KB_RIGHTS,
  input: {},
  async run(_a, ctx) {
    const bases = await loadKbBases(ctx);
    return {
      bases: bases.map((b, i) => kbBaseView(b, ctx, i)),
      url: ctx.link("/kb-bases"),
    };
  },
});

const bytesText = (n: number) => {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} Б`;
  if (v < 1024 ** 2) return `${(v / 1024).toFixed(1)} КБ`;
  if (v < 1024 ** 3) return `${(v / 1024 ** 2).toFixed(1)} МБ`;
  return `${(v / 1024 ** 3).toFixed(2)} ГБ`;
};

type KbUsage = {
  bases: {
    id: string;
    title: string;
    files: number;
    bytes: number;
    articles: number;
    revisions: number;
  }[];
  templates: { files: number; bytes: number };
  academy?: { files: number; bytes: number; courses: number };
  files_total: number;
  bytes_total: number;
  db_bytes: number;
};

const kbStorage = defineTool({
  name: "manage_kb_storage",
  section: "manage",
  title: "Место баз знаний",
  description: `Блок «Место» в «Управление» → «Знания»: сколько файлов и сколько места занимает каждая база знаний
    (статей и версий в ней), шаблоны и файлы «Академии», всего файлов и размер таблиц в базе данных. Больше 20 ГБ
    файлов — пора выносить их в отдельное хранилище.`,
  rights: KB_RIGHTS,
  input: {},
  async run(_a, ctx) {
    const u = await ctx.rpc<KbUsage>("kb_storage_usage");
    return {
      bases: (u?.bases ?? []).map((b) => ({
        id: b.id,
        title: b.title,
        articles: b.articles,
        versions: b.revisions,
        files: b.files,
        size: bytesText(b.bytes),
      })),
      templates: { files: u?.templates?.files ?? 0, size: bytesText(u?.templates?.bytes ?? 0) },
      academy: u?.academy
        ? {
            courses: u.academy.courses,
            files: u.academy.files,
            size: bytesText(u.academy.bytes),
          }
        : undefined,
      files_total: u?.files_total ?? 0,
      files_size: bytesText(u?.bytes_total ?? 0),
      database_size: bytesText(u?.db_bytes ?? 0),
      warning:
        (u?.bytes_total ?? 0) > 20 * 1024 ** 3
          ? "Файлов больше 20 ГБ — стоит вынести их в отдельное хранилище"
          : undefined,
    };
  },
});

const kbCreate = defineTool({
  name: "manage_kb_base_create",
  section: "manage",
  title: "Создать базу знаний",
  description: `Создаёт базу знаний — «Новая база»: название, иконка, подпись вкладки, описание, цвет, защита
    содержимого. Новая база встаёт последней. По умолчанию её видят только администраторы баз знаний: остальным доступ
    дают ролями (право kb.base на эту базу или на все — manage_role_update). Возвращает базу с id.`,
  write: true,
  rights: KB_RIGHTS,
  input: {
    title: z.string().min(1).max(80).describe("Название базы, например «Стандарты Lady Stretch»"),
    tab_title: z
      .string()
      .max(16)
      .optional()
      .describe("Короткая подпись, до 16 знаков; без неё — начало названия"),
    icon: zKbIcon.default("notebook"),
    description: z.string().max(500).optional().describe("Для чего база и кому она"),
    color: zKbColor.optional(),
    protect_content: z
      .boolean()
      .default(false)
      .describe(
        "Защита содержимого: читатели не копируют текст, не сохраняют картинки, не печатают; поверх — водяной знак",
      ),
  },
  async run(a, ctx) {
    const title = a.title.trim();
    if (!title) throw new ToolError("Укажите название базы");
    const created = await rows<KbBaseRow>(
      ctx.db
        .from("kb_bases")
        .insert({
          title,
          rail_title: (a.tab_title?.trim() || title).slice(0, 16),
          icon: a.icon,
          description: (a.description ?? "").trim(),
          protect_content: a.protect_content,
          brand_color: a.color?.toLowerCase() ?? null,
        })
        .select(KB_COLUMNS),
    );
    if (!created[0]) throw new ToolError("Базу не удалось создать");
    return { created: true, base: kbBaseView(created[0], ctx) };
  },
});

const kbUpdate = defineTool({
  name: "manage_kb_base_update",
  section: "manage",
  title: "Изменить базу знаний",
  description: `Меняет настройки базы знаний: название, подпись вкладки, иконку, описание, фирменный цвет, защиту
    содержимого (у отдельной статьи защита включается и выключается в её настройках). Передавайте только то, что
    меняется. Статьи и доступы не затрагиваются.`,
  write: true,
  idempotent: true,
  rights: KB_RIGHTS,
  input: {
    base_id: zKbBase,
    title: z.string().min(1).max(80).optional().describe("Новое название"),
    tab_title: z.string().min(1).max(16).optional().describe("Короткая подпись, до 16 знаков"),
    icon: zKbIcon.optional(),
    description: z.string().max(500).optional().describe("Описание; пустая строка — убрать"),
    color: zKbColor.nullable().optional().describe("Фирменный цвет, #RRGGBB; null — цвет портала"),
    protect_content: z.boolean().optional().describe("Защита содержимого всей базы"),
  },
  async run(a, ctx) {
    const row: Record<string, unknown> = {};
    if (a.title !== undefined) row.title = a.title.trim();
    if (a.tab_title !== undefined) row.rail_title = a.tab_title.trim();
    if (a.icon !== undefined) row.icon = a.icon;
    if (a.description !== undefined) row.description = a.description.trim();
    if (a.color !== undefined) row.brand_color = a.color?.toLowerCase() ?? null;
    if (a.protect_content !== undefined) row.protect_content = a.protect_content;
    if (Object.keys(row).length === 0) throw new ToolError("Не передано ни одного поля для правки");
    const saved = await rows<KbBaseRow>(
      ctx.db.from("kb_bases").update(row).eq("id", a.base_id).select(KB_COLUMNS),
    );
    if (!saved[0]) throw new ToolError("База знаний не найдена или нет прав на её настройки");
    return { updated: true, base: kbBaseView(saved[0], ctx) };
  },
});

const kbReorder = defineTool({
  name: "manage_kb_bases_reorder",
  section: "manage",
  title: "Порядок баз знаний",
  description: `Меняет порядок баз знаний — так стоят их вкладки в шапке «Базы знаний». Передайте id баз в новом
    порядке; базы, которых нет в списке, встают после них в прежнем порядке. Возвращает новый порядок.`,
  write: true,
  idempotent: true,
  rights: KB_RIGHTS,
  input: {
    base_ids: z.array(zKbBase).min(1).max(200).describe("id баз в нужном порядке"),
  },
  async run(a, ctx) {
    const bases = await loadKbBases(ctx);
    const known = new Set(bases.map((b) => b.id));
    const unknown = a.base_ids.filter((id) => !known.has(id));
    if (unknown.length) {
      throw new ToolError(
        `Нет таких баз знаний: ${unknown.join(", ")} — id смотрите в manage_kb_bases`,
      );
    }
    const first = [...new Set(a.base_ids)];
    const ids = [...first, ...bases.map((b) => b.id).filter((id) => !first.includes(id))];
    await ctx.rpc("kb_reorder_bases", { p_ids: ids });
    const after = await loadKbBases(ctx);
    return {
      saved: true,
      bases: after.map((b, i) => ({ position: i + 1, id: b.id, title: b.title })),
    };
  },
});

const kbDelete = defineTool({
  name: "manage_kb_base_delete",
  section: "manage",
  title: "Удалить базу знаний",
  description: `Удаляет базу знаний навсегда — вместе со всеми её папками и статьями, файлами, историей публикаций,
    отметками о прочтении и выданными доступами. Необратимо: корзины у базы нет. confirm_title — точное название
    базы (manage_kb_bases): спросите его у сотрудника, не подставляйте сами.`,
  write: true,
  destructive: true,
  rights: KB_RIGHTS,
  input: {
    base_id: zKbBase,
    confirm_title: z
      .string()
      .min(1)
      .max(300)
      .describe("Точное название удаляемой базы — подтверждение, что удаляется именно она"),
  },
  async run(a, ctx) {
    const found = await rows<{ id: string; title: string }>(
      ctx.db.from("kb_bases").select("id, title").eq("id", a.base_id),
    );
    if (!found[0]) throw new ToolError("База знаний не найдена или нет прав на её удаление");
    if (found[0].title.trim() !== a.confirm_title.trim()) {
      throw new ToolError(
        "База не удалена: confirm_title не совпал с её названием. Уточните у сотрудника, какую базу удалить",
      );
    }
    const removed = await rows<{ id: string; title: string }>(
      ctx.db.from("kb_bases").delete().eq("id", a.base_id).select("id, title"),
    );
    if (!removed[0]) throw new ToolError("База знаний не найдена или нет прав на её удаление");
    return { deleted: true, base: removed[0] };
  },
});

// ================================================================ портал

const PORTAL_RIGHTS = ["portal.admin"] as const;
const RATING_TEXT = { good: "хорошо", mid: "терпимо", bad: "медленно" } as const;

const speed = defineTool({
  name: "manage_portal_speed",
  section: "manage",
  title: "Скорость и ошибки портала",
  description: `Сводка «Управление» → «Портал» → «Скорость и ошибки» за сутки, 7 или 30 дней: страницы (сначала самые
    медленные: загрузка, переход, отклик, сдвиги, ответ сервера — у трёх посетителей из четырёх не хуже этого, отдельно
    телефон и компьютер), запросы к базе (сначала те, что чаще идут дольше 0,8 с), ошибки в браузерах сотрудников
    (сколько раз, у скольких людей, на каких страницах и версиях). Только чтение. part — нужная часть; limit — сколько
    строк каждой части.`,
  rights: PORTAL_RIGHTS,
  input: {
    period: z
      .enum(["day", "week", "month"])
      .default("week")
      .describe("day — сутки, week — 7 дней, month — 30 дней"),
    part: z
      .enum(["all", "pages", "requests", "errors"])
      .default("all")
      .describe("pages — страницы, requests — запросы к базе, errors — ошибки, all — всё"),
    device: z
      .enum(["desktop", "phone"])
      .default("desktop")
      .describe("Замеры страниц: desktop — компьютер, phone — телефон"),
    stacks: z.boolean().default(false).describe("Показать у ошибок начало стека вызовов"),
    limit: zLimit(50, 15),
  },
  async run(a, ctx) {
    const [data, tz] = await Promise.all([
      ctx.rpc<TelemetryOverview>("portal_telemetry_overview", { p_days: periodDays(a.period) }),
      ctx.timeZone(),
    ]);
    const want = (part: string) => a.part === "all" || a.part === part;
    const pages = pageRows(data?.pages ?? [], a.device, "p75");
    const requests = data?.requests ?? [];
    const errors = data?.errors ?? [];
    return {
      days: data?.days,
      since: zonedIso(data?.since, tz),
      events: data?.events ?? 0,
      pages: want("pages")
        ? {
            total: pages.length,
            device: a.device === "phone" ? "телефон" : "компьютер",
            note: "значения — 75-й перцентиль (у трёх из четырёх не хуже)",
            rows: pages.slice(0, a.limit).map((p) => ({
              page: p.label,
              measurements: p.n,
              rating: p.worst ? RATING_TEXT[p.worst] : undefined,
              ...Object.fromEntries(
                METRICS.filter((m) => p.values[m.key] !== undefined).map((m) => [
                  m.label,
                  formatMetric(m.key, p.values[m.key]),
                ]),
              ),
            })),
          }
        : undefined,
      requests: want("requests")
        ? {
            total: requests.length,
            rows: requests.slice(0, a.limit).map((r) => {
              const label = requestLabel(r.name);
              return {
                name: label.title,
                kind: label.kind === "Функция" ? "функция базы" : "таблица",
                calls: r.n,
                typical: formatMs(r.p50),
                worst_5_percent: formatMs(r.p95),
                max: formatMs(r.max),
                slow_calls: r.slow || undefined,
                slow_share: r.slow ? formatShare(slowShare(r)) : undefined,
              };
            }),
          }
        : undefined,
      errors: want("errors")
        ? {
            total: errors.length,
            rows: errors.slice(0, a.limit).map((e) => ({
              message: e.message,
              times: e.n,
              people: e.users,
              first_at: zonedIso(e.first_at, tz),
              last_at: zonedIso(e.last_at, tz),
              pages: (e.routes ?? []).map(routeLabel),
              versions: e.versions ?? [],
              devices: (e.devices ?? []).map((d) => (d === "phone" ? "телефон" : "компьютер")),
              stack: a.stacks ? e.stack?.slice(0, 800) : undefined,
            })),
          }
        : undefined,
      url: ctx.link("/portal-speed"),
    };
  },
});

type AgentConnection = {
  id: string;
  kind: string;
  name: string;
  redirect_host: string | null;
  sections: string[];
  can_write: boolean;
  created_at: string;
  last_used_at: string | null;
  calls_count: number;
  expires_at: string | null;
  active: boolean;
  user_id: string;
  user_name: string;
  revoked_at: string | null;
  calls_7d: number;
};
type AgentsOverview = { connections: AgentConnection[]; calls_7d: number; errors_7d: number };

const agents = defineTool({
  name: "manage_agents_overview",
  section: "manage",
  title: "Подключения ИИ-агентов",
  description: `Все подключения ИИ-агентов (MCP) сотрудников сети — «Управление» → «Портал» → «ИИ-агенты»: чьё, название
    клиента, способ (OAuth или ключ доступа), какие разделы открыты, «только чтение» или «чтение и действия», когда
    создано и когда им пользовались, вызовов всего и за 7 дней, действует ли. Отключённые видны 30 дней. Внизу — вызовов
    и ошибок за 7 дней по всей сети. Отключить подключение — manage_agent_revoke.`,
  rights: PORTAL_RIGHTS,
  input: {
    user_id: zId("Только подключения этого сотрудника (id из people_find)").optional(),
    include_revoked: z.boolean().default(false).describe("Показать и отключённые, и истёкшие"),
  },
  async run(a, ctx) {
    const [data, tz] = await Promise.all([
      ctx.rpc<AgentsOverview>("mcp_admin_overview"),
      ctx.timeZone(),
    ]);
    const list = (data?.connections ?? []).filter(
      (c) => (!a.user_id || c.user_id === a.user_id) && (a.include_revoked || c.active),
    );
    return {
      connections: list.map((c) => ({
        id: c.id,
        user: { id: c.user_id, name: c.user_name },
        name: c.name,
        kind: c.kind === "key" ? "ключ доступа" : "OAuth",
        client_host: c.redirect_host,
        sections: (c.sections ?? []).map((s) => (isMcpSection(s) ? MCP_SECTION_LABEL[s] : s)),
        mode: c.can_write ? "чтение и действия" : "только чтение",
        active: c.active,
        this_connection: c.id === ctx.connection.id || undefined,
        created_at: zonedIso(c.created_at, tz),
        last_used_at: zonedIso(c.last_used_at, tz),
        expires_at: zonedIso(c.expires_at, tz),
        revoked_at: zonedIso(c.revoked_at, tz),
        calls_total: c.calls_count,
        calls_7d: c.calls_7d,
      })),
      calls_7d: data?.calls_7d ?? 0,
      errors_7d: data?.errors_7d ?? 0,
      url: ctx.link("/mcp-admin"),
    };
  },
});

const agentRevoke = defineTool({
  name: "manage_agent_revoke",
  section: "manage",
  title: "Отключить подключение ИИ-агента",
  description: `Отключает подключение ИИ-агента любого сотрудника: его токены и ключ перестают работать сразу, вернуть
    нельзя — сотруднику придётся подключить агента заново. Не отключайте подключение, через которое работаете сами
    (this_connection в manage_agents_overview), — следующий вызов уже не пройдёт.`,
  write: true,
  destructive: true,
  idempotent: true,
  rights: PORTAL_RIGHTS,
  input: {
    connection_id: zId("id подключения из manage_agents_overview"),
  },
  async run(a, ctx) {
    const before = await ctx.rpc<AgentsOverview>("mcp_admin_overview");
    const conn = (before?.connections ?? []).find((c) => c.id === a.connection_id);
    await ctx.rpc("mcp_admin_revoke", { p_id: a.connection_id });
    return {
      revoked: true,
      connection: conn
        ? {
            id: conn.id,
            name: conn.name,
            user: person(conn.user_id, { [conn.user_id]: conn.user_name }),
          }
        : { id: a.connection_id },
    };
  },
});

type BotRow = {
  id: string;
  messenger: string;
  title: string;
  enabled: boolean;
  for_notifications: boolean;
  has_token: boolean;
  gateway_url: string | null;
  username: string | null;
  name: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  created_at: string;
  chats: number;
  accounts: number;
};

/** На случай, если в тексте ошибки мессенджера оказался адрес с токеном бота. */
const redactToken = (text: string | null) =>
  text ? text.replace(/\d{6,}:[A-Za-z0-9_-]{20,}/g, "<токен скрыт>") : null;

const bots = defineTool({
  name: "manage_chat_bots",
  section: "manage",
  title: "Чат-боты: обзор",
  description: `Чат-боты Telegram и MAX — «Управление» → «Портал» → «Чат-боты», только обзор: мессенджер, название и имя
    бота, включён ли, бот ли он личных уведомлений, задан ли токен, в скольких чатах выбран и сколько людей в него
    вошло, когда последний раз была связь и последняя ошибка; сколько сообщений ждёт отправки и сколько не ушло за
    7 дней. Токены и секреты не показываются; добавить, настроить, выключить и удалить бота можно только в портале.`,
  rights: ["chats.bots", "portal.admin"],
  input: {},
  async run(_a, ctx) {
    const [data, tz] = await Promise.all([
      ctx.rpc<{ bots: BotRow[]; pending: number; failed_7d: number }>("messenger_bots_overview"),
      ctx.timeZone(),
    ]);
    return {
      bots: (data?.bots ?? []).map((b) => ({
        id: b.id,
        messenger:
          b.messenger === "telegram" ? "Telegram" : b.messenger === "max" ? "MAX" : b.messenger,
        title: b.title,
        bot_name: b.name,
        username: b.username,
        enabled: b.enabled,
        for_personal_notifications: b.for_notifications || undefined,
        token_set: b.has_token,
        via_gateway: b.gateway_url ? true : undefined,
        chats: b.chats,
        people_signed_in: b.accounts,
        last_ok_at: zonedIso(b.last_ok_at, tz),
        last_error: redactToken(b.last_error),
        last_error_at: zonedIso(b.last_error_at, tz),
        created_at: zonedIso(b.created_at, tz),
      })),
      pending: data?.pending ?? 0,
      failed_7d: data?.failed_7d ?? 0,
      url: ctx.link("/messengers"),
    };
  },
});

export const MANAGE_PORTAL_TOOLS: ToolDef[] = [
  log,
  kbBases,
  kbStorage,
  kbCreate,
  kbUpdate,
  kbReorder,
  kbDelete,
  speed,
  agents,
  agentRevoke,
  bots,
];
