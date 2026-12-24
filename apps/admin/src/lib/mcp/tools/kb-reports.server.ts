import { z } from "zod/v4";

import {
  formatDuration,
  percentText,
  type KbOverview,
  type KbPersonDetail,
  type KbPersonRow,
  type KbReader,
  type KbReportRow,
  type KbSearchStats,
} from "@/lib/kb/analytics";
import type { KbRatingsReport } from "@/lib/kb/ratings";

import { zonedIso } from "../time";
import { defineTool, ToolError, zId, zLimit, type ToolDef } from "../tool";
import {
  loadBase,
  loadNode,
  loadTitles,
  nodeUrl,
  STATUS_LABEL,
  zBase,
  zNode,
} from "./kb-shared.server";

/**
 * «База знаний» — аналитика чтения (только чтение; редакторам базы и
 * администраторам баз — проверяет база, `kb_analytics_guard`). Те же RPC,
 * что у страницы `/kb/<база>/analytics`. Чтение статей агентом в эти цифры
 * не попадает — инструменты раздела учёт чтения не вызывают.
 */

const EDITOR_ONLY =
  "Только редактору базы и администратору баз (уровень edit или manage в kb_bases).";
const AUDIENCE_HELP =
  "Считаются сотрудники, которым открыта база (без администраторов баз), у статьи — без её автора.";
const READ_STATE: Record<string, string> = {
  current: "прочитал",
  outdated: "читал прежнюю версию",
  unread: "не открывал",
};
const SCORE: Record<number, string> = { 1: "не помогла", 2: "так себе", 3: "помогла" };

const zDays = z
  .number()
  .int()
  .min(1)
  .max(366)
  .default(30)
  .describe(
    "Период — последние N дней, сегодня включительно (дни по Москве); в портале — 7, 30, 90",
  );
const zOffsetRows = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe("Сколько строк пропустить (следующая страница)");

const activity = (a: { views: number; readers: number; seconds: number } | undefined) =>
  a ? { views: a.views, readers: a.readers, reading_time: formatDuration(a.seconds) } : undefined;

const overview = defineTool({
  name: "kb_report_overview",
  section: "kb",
  title: "Аналитика чтения базы: обзор",
  description: `Сводка чтения базы знаний за период — вкладки «Обзор» и «Поиск» аналитики базы. ${EDITOR_ONLY}
    part = reading: сколько сотрудников и статей, доля прочитанного (актуальную версию / прежнюю версию / не
    открывали), активность за период и за предыдущий такой же (просмотры, читатели, время), разделы с долей
    прочитанного, статьи «прочитали не все», популярные статьи, что ищут и что не находят. part = search — только
    поиск: частые запросы и запросы без результатов. ${AUDIENCE_HELP} По статьям — kb_report_articles, по людям —
    kb_report_people.`,
  input: {
    base_id: zBase(),
    days: zDays,
    part: z.enum(["reading", "search"]).default("reading").describe("Что показать"),
    daily: z.boolean().default(false).describe("Добавить активность по дням (part = reading)"),
  },
  async run(a, ctx) {
    const base = await loadBase(ctx, a.base_id);
    const url = ctx.link(`/kb/${base.id}/analytics`);
    const tz = await ctx.timeZone();
    const queries = (s: Pick<KbSearchStats, "top_queries" | "zero_queries">) => ({
      top_queries: (s.top_queries ?? []).map((q) => ({
        query: q.query,
        times: q.count,
        people: q.users,
        found: q.results,
        opened: q.clicks,
      })),
      not_found_queries: (s.zero_queries ?? []).map((q) => ({
        query: q.query,
        times: q.count,
        people: q.users,
        last_at: zonedIso(q.last_at, tz),
      })),
    });
    if (a.part === "search") {
      const s = await ctx.rpc<KbSearchStats>("kb_analytics_search", {
        p_base: base.id,
        p_days: a.days,
      });
      return {
        base: base.title,
        period: { from: s.from, to: s.to, days: s.days },
        searches: s.current?.searches,
        searches_without_results: s.current?.zero_searches,
        previous_period: {
          searches: s.previous?.searches,
          searches_without_results: s.previous?.zero_searches,
        },
        ...queries(s),
        url: `${url}?tab=search`,
      };
    }
    const o = await ctx.rpc<KbOverview>("kb_analytics_overview", {
      p_base: base.id,
      p_days: a.days,
    });
    return {
      base: base.title,
      period: { from: o.from, to: o.to, days: o.days },
      people: o.people,
      articles: o.articles,
      reading: {
        pairs: o.pairs,
        pairs_note: "пар «статья × кто должен прочитать»",
        read_current: o.read_current,
        read_outdated: o.read_outdated,
        not_opened: o.pairs - o.read_current - o.read_outdated,
        read_share: percentText(o.read_current, o.pairs),
        read_to_end: o.completed,
        articles_nobody_opened: o.never_read,
      },
      activity: {
        ...activity(o.current),
        searches: o.current?.searches,
        searches_without_results: o.current?.zero_searches,
      },
      previous_period: {
        ...activity(o.previous),
        searches: o.previous?.searches,
        searches_without_results: o.previous?.zero_searches,
      },
      daily: a.daily
        ? (o.daily ?? []).map((d) => ({
            day: d.day,
            views: d.views,
            readers: d.readers,
            minutes: Math.round(d.seconds / 60),
          }))
        : undefined,
      sections: (o.sections ?? []).map((s) => ({
        id: s.id,
        title: s.title,
        articles: s.articles,
        read_share: percentText(s.read_current, s.pairs),
        read_outdated: s.read_outdated || undefined,
      })),
      not_read_by_all: (o.attention ?? []).map((x) => ({
        id: x.id,
        title: x.title,
        published_at: zonedIso(x.published_at, tz),
        audience: x.audience,
        read_current: x.read_current,
        read_outdated: x.read_outdated || undefined,
      })),
      top_articles: (o.top_articles ?? []).map((x) => ({
        id: x.id,
        title: x.title,
        views: x.views,
        readers: x.readers,
        reading_time: formatDuration(x.seconds),
      })),
      ...queries(o),
      url,
    };
  },
});

const articles = defineTool({
  name: "kb_report_articles",
  section: "kb",
  title: "Аналитика чтения: статьи и кто прочитал",
  description: `Отчёт по статьям базы (вкладка «Статьи» аналитики) или, с node_id, — кто прочитал одну статью.
    ${EDITOR_ONLY} По базе (base_id): у каждой статьи — статус, кто и когда публиковал, есть ли неопубликованные
    правки, сколько человек должны прочитать (audience), сколько прочитали актуальную версию, прежнюю версию,
    дочитали до конца, среднее время, просмотры за 30 дней, когда читали в последний раз. По статье (node_id):
    сотрудники с состоянием (прочитал / читал прежнюю версию / не открывал), когда и сколько раз открывал, время,
    докуда прокрутил. ${AUDIENCE_HELP}`,
  input: {
    base_id: zBase("База — отчёт по её статьям").optional(),
    node_id: zNode("Статья — кто её прочитал (вместо base_id)").optional(),
    filter: z
      .enum(["all", "not_read_by_all", "nobody_opened", "with_draft", "unpublished"])
      .default("all")
      .describe(
        "По базе: все; прочитали не все; никто не открывал; с неопубликованными правками; не опубликованные",
      ),
    state: z
      .enum(["all", "read", "outdated", "unread"])
      .default("all")
      .describe("По статье: все; прочитали; читали прежнюю версию; не открывали"),
    sort: z
      .enum(["least_read", "most_viewed", "updated", "title"])
      .default("least_read")
      .describe(
        "По базе: сначала наименее прочитанные; самые просматриваемые; недавно обновлённые; по названию",
      ),
    limit: zLimit(200, 50),
    offset: zOffsetRows,
  },
  async run(a, ctx) {
    const tz = await ctx.timeZone();
    if (a.node_id) {
      const node = await loadNode(ctx, a.node_id);
      const readers = await ctx.rpc<KbReader[]>("kb_article_readers", { p_node: node.id });
      const wanted = { all: null, read: "current", outdated: "outdated", unread: "unread" }[
        a.state
      ];
      const list = (readers ?? []).filter((r) => !wanted || r.state === wanted);
      const count = (s: string) => (readers ?? []).filter((r) => r.state === s).length;
      return {
        article: { id: node.id, title: node.title, url: nodeUrl(ctx, node) },
        audience: (readers ?? []).length,
        read_current: count("current"),
        read_outdated: count("outdated"),
        not_opened: count("unread"),
        people: list.slice(a.offset, a.offset + a.limit).map((r) => ({
          id: r.user_id,
          name: r.full_name ?? "Сотрудник",
          state: READ_STATE[r.state] ?? r.state,
          last_read_at: zonedIso(r.last_read_at, tz),
          first_read_at: zonedIso(r.first_read_at, tz),
          opened_times: r.read_count || undefined,
          reading_time: r.seconds ? formatDuration(r.seconds) : undefined,
          scrolled_percent: r.max_scroll || undefined,
          read_to_end: r.completed_at ? true : undefined,
        })),
        has_more: list.length > a.offset + a.limit || undefined,
      };
    }
    if (!a.base_id) throw new ToolError("Укажите base_id (база из kb_bases) или node_id (статья)");
    const base = await loadBase(ctx, a.base_id);
    const report = (await ctx.rpc<KbReportRow[]>("kb_report", { p_base: base.id })) ?? [];
    const share = (r: KbReportRow) => (r.access_count > 0 ? r.readers_count / r.access_count : 1);
    const list = report
      .filter((r) => {
        if (a.filter === "not_read_by_all")
          return r.status === "published" && r.readers_count < r.access_count;
        if (a.filter === "nobody_opened")
          return r.status === "published" && r.readers_count + r.outdated_count === 0;
        if (a.filter === "with_draft") return r.has_draft;
        if (a.filter === "unpublished") return r.status !== "published";
        return true;
      })
      .sort((x, y) => {
        if (a.sort === "title") return x.title.localeCompare(y.title, "ru");
        if (a.sort === "most_viewed") return y.views_30d - x.views_30d;
        if (a.sort === "updated") return y.updated_at.localeCompare(x.updated_at);
        return share(x) - share(y) || y.access_count - x.access_count;
      });
    const page = list.slice(a.offset, a.offset + a.limit);
    const titles = await loadTitles(
      ctx,
      page.map((r) => r.parent_id ?? ""),
    );
    return {
      base: base.title,
      total: list.length,
      articles: page.map((r) => ({
        id: r.id,
        title: r.title || "Без названия",
        folder: r.parent_id ? titles.get(r.parent_id) : undefined,
        status: r.status === "published" ? undefined : STATUS_LABEL[r.status],
        has_draft: r.has_draft || undefined,
        published_at: zonedIso(r.published_at, tz),
        published_by: r.published_by_name,
        updated_at: zonedIso(r.updated_at, tz),
        updated_by: r.updated_by_name,
        audience: r.access_count,
        read_current: r.readers_count,
        read_outdated: r.outdated_count || undefined,
        read_share: percentText(r.readers_count, r.access_count),
        read_to_end: r.completed_count || undefined,
        avg_reading_time: r.avg_seconds ? formatDuration(r.avg_seconds) : undefined,
        views_30d: r.views_30d || undefined,
        last_read_at: zonedIso(r.last_read_at, tz),
      })),
      has_more: list.length > a.offset + a.limit || undefined,
      next_offset: list.length > a.offset + a.limit ? a.offset + page.length : undefined,
      url: ctx.link(`/kb/${base.id}/analytics?tab=articles`),
    };
  },
});

const people = defineTool({
  name: "kb_report_people",
  section: "kb",
  title: "Аналитика чтения: сотрудники",
  description: `Кто как читает базу знаний (вкладка «Сотрудники» аналитики) или, с user_id, — карточка чтения одного
    сотрудника. ${EDITOR_ONLY} По базе: у каждого сотрудника с доступом — сколько статей должен прочитать
    (required), сколько прочитал актуальных и прежних версий, дочитал до конца, время чтения всего и за период,
    дни активности, последняя прочитанная статья, последний вход в портал. По сотруднику (user_id из этого списка
    или people_find): его статьи с состоянием, активность по дням за 30 дней, последние поисковые запросы.
    ${AUDIENCE_HELP}`,
  input: {
    base_id: zBase(),
    user_id: zId("Сотрудник — карточка его чтения").optional(),
    days: zDays,
    sort: z
      .enum(["least_read", "most_active", "name"])
      .default("least_read")
      .describe("По базе: сначала прочитавшие меньше всего; самые активные за период; по имени"),
    state: z
      .enum(["all", "read", "outdated", "unread"])
      .default("all")
      .describe(
        "По сотруднику: все статьи; прочитанные; прочитанные в прежней версии; не открытые",
      ),
    limit: zLimit(300, 100),
    offset: zOffsetRows,
  },
  async run(a, ctx) {
    const base = await loadBase(ctx, a.base_id);
    const tz = await ctx.timeZone();
    if (a.user_id) {
      const [d, names] = await Promise.all([
        ctx.rpc<KbPersonDetail>("kb_analytics_person", { p_base: base.id, p_user: a.user_id }),
        ctx.people([a.user_id]),
      ]);
      const wanted = { all: null, read: "current", outdated: "outdated", unread: "unread" }[
        a.state
      ];
      const list = (d.articles ?? []).filter((x) => !wanted || x.state === wanted);
      const required = (d.articles ?? []).filter((x) => x.required);
      const days = (d.daily ?? []).filter((x) => x.views > 0);
      return {
        base: base.title,
        person: { id: a.user_id, name: names[a.user_id] ?? "Сотрудник" },
        required: required.length,
        read_current: required.filter((x) => x.state === "current").length,
        read_outdated: required.filter((x) => x.state === "outdated").length,
        articles: list.slice(a.offset, a.offset + a.limit).map((x) => ({
          id: x.id,
          title: x.title || "Без названия",
          required: x.required ? undefined : false,
          state: READ_STATE[x.state] ?? x.state,
          last_read_at: zonedIso(x.last_read_at, tz),
          opened_times: x.read_count || undefined,
          reading_time: x.seconds ? formatDuration(x.seconds) : undefined,
          scrolled_percent: x.max_scroll || undefined,
          read_to_end: x.completed_at ? true : undefined,
        })),
        has_more: list.length > a.offset + a.limit || undefined,
        active_days_30d: days.map((x) => ({
          day: x.day,
          views: x.views,
          minutes: Math.round(x.seconds / 60),
        })),
        recent_searches: (d.searches ?? []).map((s) => ({
          query: s.query,
          found: s.results,
          opened: s.clicked_node_id ? true : undefined,
          at: zonedIso(s.created_at, tz),
        })),
      };
    }
    const list = (
      (await ctx.rpc<KbPersonRow[]>("kb_analytics_people", { p_base: base.id, p_days: a.days })) ??
      []
    ).sort((x, y) => {
      if (a.sort === "name") return (x.full_name ?? "").localeCompare(y.full_name ?? "", "ru");
      if (a.sort === "most_active") return y.seconds_period - x.seconds_period;
      const share = (p: KbPersonRow) => (p.required > 0 ? p.read_current / p.required : 1);
      return share(x) - share(y) || (x.full_name ?? "").localeCompare(y.full_name ?? "", "ru");
    });
    return {
      base: base.title,
      period_days: a.days,
      total: list.length,
      people: list.slice(a.offset, a.offset + a.limit).map((p) => ({
        id: p.user_id,
        name: p.full_name ?? "Сотрудник",
        level: p.level === "edit" ? "редактор" : undefined,
        required: p.required,
        read_current: p.read_current,
        read_outdated: p.read_outdated || undefined,
        read_share: percentText(p.read_current, p.required),
        read_to_end: p.completed || undefined,
        reading_time_total: p.seconds_total ? formatDuration(p.seconds_total) : undefined,
        reading_time_period: p.seconds_period ? formatDuration(p.seconds_period) : undefined,
        views_period: p.views_period || undefined,
        active_days: p.active_days || undefined,
        last_read_at: zonedIso(p.last_read_at, tz),
        last_article: p.last_node_title,
        last_sign_in_at: zonedIso(p.last_sign_in_at, tz),
      })),
      has_more: list.length > a.offset + a.limit || undefined,
      url: ctx.link(`/kb/${base.id}/analytics?tab=people`),
    };
  },
});

const ratings = defineTool({
  name: "kb_report_ratings",
  section: "kb",
  title: "Аналитика: оценки статей",
  description: `Оценки «Была ли статья полезной?» за период (вкладка «Оценки» аналитики): итог (помогла / так себе /
    не помогла) и сравнение с предыдущим периодом, статьи с оценками, хронология — кто, когда и как оценил.
    ${EDITOR_ONLY} node_id — только оценки одной статьи. outdated — оценивали прежнюю версию статьи.`,
  input: {
    base_id: zBase(),
    days: zDays,
    node_id: zNode("Только оценки этой статьи").optional(),
    limit: zLimit(300, 50).describe("Сколько строк хронологии вернуть (до 300)"),
  },
  async run(a, ctx) {
    const base = await loadBase(ctx, a.base_id);
    const [r, tz] = await Promise.all([
      ctx.rpc<KbRatingsReport>("kb_ratings_report", { p_base: base.id, p_days: a.days }),
      ctx.timeZone(),
    ]);
    const counts = (c: { count: number; good: number; ok: number; bad: number } | undefined) =>
      c ? { total: c.count, helped: c.good, so_so: c.ok, not_helped: c.bad } : undefined;
    const log = (r.log ?? []).filter((x) => !a.node_id || x.node_id === a.node_id);
    return {
      base: base.title,
      period: { from: r.from, to: r.to },
      summary: a.node_id ? undefined : { ...counts(r.current), people: r.current?.people },
      previous_period: a.node_id ? undefined : counts(r.previous),
      articles: (r.articles ?? [])
        .filter((x) => !a.node_id || x.id === a.node_id)
        .map((x) => ({
          id: x.id,
          title: x.title || "Без названия",
          ...counts(x),
          rating_off: x.feedback_enabled ? undefined : true,
          last_at: zonedIso(x.last_at, tz),
        })),
      log: log.slice(0, a.limit).map((x) => ({
        article: x.title,
        node_id: x.node_id,
        by: { id: x.user_id, name: x.full_name ?? "Сотрудник" },
        score: SCORE[x.score] ?? String(x.score),
        at: zonedIso(x.rated_at, tz),
        outdated: x.outdated || undefined,
      })),
      log_more: log.length > a.limit ? log.length - a.limit : undefined,
      url: ctx.link(`/kb/${base.id}/analytics?tab=ratings`),
    };
  },
});

export const KB_REPORT_TOOLS: ToolDef[] = [overview, articles, people, ratings];
