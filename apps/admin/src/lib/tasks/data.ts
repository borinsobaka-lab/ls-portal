/**
 * Задачи — запросы и кэш (RPC task_* из db/migrations/2026-11-08_zz_tasks.sql).
 *
 * - Под ключом ["tasks", …] — только то, что меняют события задач: список —
 *   ["tasks", "list", параметры], карточка — ["tasks", "card", номер],
 *   история — ["tasks", "history", id], счётчики — ["tasks", "counters"],
 *   «Мой план», список проектов (в нём счётчики задач), отчёт руководителя.
 * - Справочники раздела — под ["tasks-ref", …] (фильтры, проект,
 *   регулярные, теги) и ["tasks-calendar", …]: событие задачи их не трогает,
 *   обновляют их свои записи (invalidateTaskRefs) — иначе каждая отметка
 *   пункта перезапрашивала бы и их.
 * - После записи в задачу — invalidateTasks (весь ["tasks"]). Живое
 *   обновление: событие Realtime «task» в личной теме (lib/chats/realtime.ts)
 *   делает то же; нет соединения — опрос (список раз в 30 с, карточка раз в
 *   15 с).
 * - Срок и «день» — в поясе человека (настройки уведомлений:
 *   portal_settings_get — timezone, workday_end); производственный
 *   календарь — work_calendar_range.
 */
import { keepPreviousData, queryOptions, useQuery, type QueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { supabase } from "@/integrations/supabase/client";
import { playSound } from "@/lib/sounds";
import { useRealtimeConnected } from "@/lib/chats/realtime-state";
import { usePortalSettings } from "@/lib/notifications/data";
import { effectiveTimezone } from "@/lib/notifications/settings-logic";
import { unwrap } from "@/lib/query";
import { LIVE_GUARD_MS } from "@/lib/shell/batch";
import { refreshShellSoon, useShellPart } from "@/lib/shell/counts";
import type { PortalUserRow } from "@/lib/access/types";
import { addDays, localDay, filtersToParams, type WorkCalendar } from "./logic";
import type { TeamReport } from "./team-report";
import type {
  ChecklistItem,
  Project,
  ProjectFull,
  Recurrence,
  RecurrenceTask,
  SavedFilter,
  TaskCounters,
  TaskEvent,
  TaskFilters,
  TaskFull,
  PlanCard,
  TaskPlan,
  TaskRow,
  TaskTagInfo,
  TaskTemplate,
} from "./types";
import type { DayKind } from "./work-calendar";

export const TASK_BUCKET = "task-files";

export async function taskRpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T> {
  return (await unwrap<T>(supabase.rpc(fn, args))) as T;
}

/** Справочники раздела: событие задачи их не меняет. */
const REFS = "tasks-ref";
const cardKey = (number: number) => ["tasks", "card", number] as const;
const LIST_KEY = ["tasks", "list"] as const;
const PLAN_KEY = ["tasks", "plan"] as const;

/**
 * Когда эта вкладка последний раз перезапросила задачи после своей записи.
 * Собственное событие Realtime приходит следом — второй раз за тем же не идём
 * (`isOwnEcho`).
 */
let ownRefreshAt = 0;
const OWN_ECHO_MS = 3_000;

/**
 * Событие вызвано записью этой же вкладки, после которой задачи уже
 * перезапрошены: автор события — я, и запись была только что. Моё действие с
 * другого устройства (здесь записи не было) и чужие события — не эхо.
 */
export function isOwnEcho(by: unknown, me: string | null, now = Date.now()): boolean {
  return !!me && by === me && ownRefreshAt > 0 && now - ownRefreshAt < OWN_ECHO_MS;
}

/**
 * Отметить момент своего перезапроса; 0 — «не было»: запись, после которой
 * списки не перезапрашиваются (комментарий), ждёт своего события.
 */
export function markOwnRefresh(at = Date.now()) {
  ownRefreshAt = at;
}

/** Сроки моих задач на сетке «Календаря» (`useCalendarOverlays`) — следом за задачами. */
const invalidateCalendarTasks = (qc: QueryClient) =>
  void qc.invalidateQueries({ queryKey: ["cal", "overlays"] });

/** Задачи: списки, карточки, история, счётчики, план, счётчики проектов. */
export const invalidateTasks = (qc: QueryClient) => {
  markOwnRefresh();
  invalidateCalendarTasks(qc);
  return qc.invalidateQueries({ queryKey: ["tasks"] });
};

/** Проект, стадии, участники, регулярные, фильтры, теги. */
export const invalidateTaskRefs = (qc: QueryClient) => qc.invalidateQueries({ queryKey: [REFS] });

/** То же, что invalidateTasks, но без карточки, которую только что положили в кэш. */
const invalidateTasksExceptCard = (qc: QueryClient, number: number) => {
  markOwnRefresh();
  invalidateCalendarTasks(qc);
  return qc.invalidateQueries({
    queryKey: ["tasks"],
    predicate: (q) => !(q.queryKey[1] === "card" && q.queryKey[2] === number),
  });
};

/**
 * Событие Realtime «task» (task_broadcast: task_id и number задачи): списки,
 * счётчики, план — как invalidateTasks, а карточка и история — только этой
 * задачи и тех, где она родительская или подзадача. Не чаще раза в 500 мс
 * (массовая постановка — один дозапрос); событие без номера — весь ["tasks"].
 * Счётчики идут общим запросом счётчиков каркаса — вместе с уведомлением,
 * которое обычно приходит с тем же событием (refreshShellSoon). Эхо своей
 * записи (в событии `by` — автор) пропускаем: задачи уже перезапрошены.
 */
export type TaskEventPayload = {
  task_id?: string | null;
  number?: number | string | null;
  by?: string | null;
};

let eventTimer: ReturnType<typeof setTimeout> | null = null;
let eventAll = false;
const eventNumbers = new Set<number>();
const eventIds = new Set<string>();

export function invalidateTaskEvent(
  qc: QueryClient,
  e?: TaskEventPayload | null,
  me: string | null = null,
) {
  if (isOwnEcho(e?.by, me)) return;
  const number = Number(e?.number);
  if (e?.task_id && Number.isFinite(number) && number > 0) {
    eventNumbers.add(number);
    eventIds.add(e.task_id);
  } else eventAll = true;
  refreshShellSoon(qc, ["tasks"]);
  if (eventTimer) return;
  eventTimer = setTimeout(() => {
    eventTimer = null;
    const all = eventAll;
    const numbers = new Set(eventNumbers);
    const ids = new Set(eventIds);
    eventAll = false;
    eventNumbers.clear();
    eventIds.clear();
    invalidateCalendarTasks(qc);
    void qc.invalidateQueries({
      queryKey: ["tasks"],
      predicate: (q) => {
        const [, kind, key] = q.queryKey;
        if (kind === "counters") return false;
        if (all) return true;
        if (kind === "history" || kind === "comments")
          return typeof key === "string" && ids.has(key);
        if (kind !== "card") return true;
        if (typeof key === "number" && numbers.has(key)) return true;
        const card = q.state.data as TaskFull | undefined;
        if (!card) return true;
        return (
          (!!card.parent && "id" in card.parent && ids.has(card.parent.id)) ||
          card.subtasks.some((x) => ids.has(x.id))
        );
      },
    });
  }, 500);
}

const normalize = <T extends TaskRow>(t: T): T => ({
  ...t,
  number: Number(t.number),
  check_total: Number(t.check_total),
  check_done: Number(t.check_done),
  files_count: Number(t.files_count),
  comments_count: Number(t.comments_count ?? 0),
});

// ---- Чтение ----------------------------------------------------------------------

const PAGE_SIZE = 100;

type ListData = { rows: TaskRow[]; hasMore: boolean };

/**
 * Список задач: `pages` страниц по PAGE_SIZE. Страницы запрашиваются по
 * очереди со смещением (база отдаёт не больше 200 строк за вызов); строка,
 * съехавшая между запросами на соседнюю страницу, не задваивается.
 * При дозапросе страницы, которые уже были в прошлом ответе, идут
 * одновременно (доска — до 5 вызовов): разбор — в том же порядке, страницы
 * после первой «дальше нет» отбрасываются.
 */
export function useTaskList(filters: TaskFilters, pages = 1, enabled = true) {
  const live = useRealtimeConnected();
  const params = filtersToParams(filters, 0, PAGE_SIZE);
  return useQuery({
    queryKey: [...LIST_KEY, params, pages],
    queryFn: async ({ client, queryKey }): Promise<ListData> => {
      const load = (page: number) =>
        taskRpc<{ rows: TaskRow[]; has_more: boolean }>("task_list", {
          p: { ...params, offset: page * PAGE_SIZE },
        });
      const prev = client.getQueryData<ListData>(queryKey);
      const known = !prev
        ? 0
        : prev.hasMore
          ? pages
          : Math.min(pages, Math.max(1, Math.ceil(prev.rows.length / PAGE_SIZE)));
      const ahead: (Awaited<ReturnType<typeof load>> | undefined)[] =
        known > 1 ? await Promise.all(Array.from({ length: known }, (_, i) => load(i))) : [];
      // Первая загрузка доски: первая страница, остальные — разом, а не по очереди.
      if (!prev && pages > 1) {
        const first = await load(0);
        ahead[0] = first;
        if (first.has_more) {
          const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => load(i + 1)));
          rest.forEach((r, i) => (ahead[i + 1] = r));
        }
      }
      const rows: TaskRow[] = [];
      const seen = new Set<string>();
      let hasMore = true;
      for (let page = 0; page < pages && hasMore; page++) {
        const r = ahead[page] ?? (await load(page));
        for (const row of r.rows) {
          if (seen.has(row.id)) continue;
          seen.add(row.id);
          rows.push(normalize(row));
        }
        hasMore = r.has_more;
      }
      return { rows, hasMore };
    },
    placeholderData: keepPreviousData,
    enabled,
    // С Realtime список обновляют события задач; опрос — редкая страховка.
    refetchInterval: live ? LIVE_GUARD_MS : 30_000,
    refetchOnWindowFocus: !live,
    meta: { errorMessage: "Не удалось загрузить задачи" },
  });
}

/**
 * Завершённые задачи для колонки «Готово» досок: копятся все (решение
 * владельца 2026-12-18), с сервера — по 100, новые первыми; следующие — когда
 * колонку долистали до конца (`BoardColumn onLoadMore`).
 */
export function useDoneTasks(filters: TaskFilters, enabled = true) {
  const [pages, setPages] = useState(1);
  const key = JSON.stringify(filters);
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setPages(1);
  }
  const { data, isPending, isFetching } = useTaskList(
    { ...filters, doneDays: undefined, done: undefined, status: ["done"] },
    pages,
    enabled,
  );
  const hasMore = !!data?.hasMore;
  const loadMore = useCallback(() => {
    if (!isFetching && hasMore) setPages((n) => n + 1);
  }, [isFetching, hasMore]);
  return { rows: data?.rows ?? EMPTY_ROWS, isPending, hasMore, loadMore };
}
const EMPTY_ROWS: TaskRow[] = [];

/** Сколько страниц грузят доски («Сроки», канбан проекта): до 500 задач. */
export const BOARD_PAGES = 5;

export const taskCardQuery = (number: number) =>
  queryOptions({
    queryKey: cardKey(number),
    queryFn: async () => normalize(await taskRpc<TaskFull>("task_get", { p_number: number })),
    retry: false,
  });

export function useTaskCard(number: number | null) {
  const live = useRealtimeConnected();
  return useQuery({
    ...taskCardQuery(number ?? 0),
    enabled: !!number,
    refetchInterval: live ? false : 15_000,
  });
}

export function useTaskHistory(taskId: string | null) {
  return useQuery({
    queryKey: ["tasks", "history", taskId],
    queryFn: () => taskRpc<TaskEvent[]>("task_history", { p_task: taskId }),
    enabled: !!taskId,
    meta: { errorMessage: "Не удалось загрузить историю" },
  });
}

/** Счётчики задач — часть общего запроса счётчиков каркаса (lib/shell/counts.ts). */
export function useTaskCounters(enabled = true): TaskCounters {
  return useShellPart("tasks", enabled).data ?? { overdue: 0, review: 0, unseen: 0, badge: 0 };
}

export const taskFiltersQuery = queryOptions({
  queryKey: [REFS, "filters"],
  queryFn: async () => (await taskRpc<SavedFilter[] | null>("task_filters_list")) ?? [],
  staleTime: 5 * 60_000,
});

/** Пояс (по устройству или выбранный в настройках) и конец рабочего дня человека. */
export function useTaskClock() {
  const { data } = usePortalSettings();
  return {
    tz: effectiveTimezone(data),
    workdayEnd: data?.workday_end ?? "18:00",
  };
}

/** Производственный календарь на полгода от сегодня (и месяц назад). */
export const workCalendarQuery = (tz: string) => {
  const today = localDay(new Date(), tz);
  const from = addDays(today, -31);
  const to = addDays(today, 200);
  return queryOptions({
    queryKey: ["tasks-calendar", from.slice(0, 7)],
    queryFn: () =>
      taskRpc<{ day: string; kind: DayKind }[]>("work_calendar_range", { p_from: from, p_to: to }),
    staleTime: 6 * 60 * 60_000,
  });
};

export function useWorkCalendar(tz: string): WorkCalendar {
  const { data } = useQuery(workCalendarQuery(tz));
  return useMemo(() => new Map((data ?? []).map((d) => [d.day, d.kind])), [data]);
}

// ---- Проекты, «Подчинённые», регулярные (веха 4) ------------------------------------

export const projectsQuery = queryOptions({
  queryKey: ["tasks", "projects"],
  queryFn: async () =>
    ((await taskRpc<Project[] | null>("task_projects_list")) ?? []).map((p) => ({
      ...p,
      member_count: Number(p.member_count),
      open_count: Number(p.open_count),
      overdue_count: Number(p.overdue_count),
    })),
  staleTime: 60_000,
  meta: { errorMessage: "Не удалось загрузить проекты" },
});

/** Проекты, где я участник и которые не в архиве, — для выбора в формах. */
export function useMyProjects() {
  const { data = [] } = useQuery(projectsQuery);
  return useMemo(() => data.filter((p) => p.my_role && !p.archived_at), [data]);
}

export const projectQuery = (id: string) =>
  queryOptions({
    queryKey: [REFS, "project", id],
    queryFn: () => taskRpc<ProjectFull>("task_project_get", { p_project: id }),
    retry: false,
    // Стадии и участников меняют только записи проекта (они сбрасывают кэш сами).
    staleTime: 30_000,
  });

/** Строка задачи из уже загруженных списков и «Моего плана» — по номеру. */
function cachedRow(qc: QueryClient, number: number): TaskRow | undefined {
  for (const [, data] of qc.getQueriesData<ListData>({ queryKey: LIST_KEY })) {
    const row = data?.rows.find((r) => r.number === number);
    if (row) return row;
  }
  return qc.getQueryData<TaskPlan>(PLAN_KEY)?.cards.find((c) => c.task.number === number)?.task;
}

/**
 * Карточку открывают из списка: проект задачи (поле «Стадия») известен по
 * строке списка — запрашиваем его одновременно с карточкой, а не после неё.
 */
export function warmTaskCard(qc: QueryClient, number: number) {
  if (qc.getQueryData(cardKey(number))) return;
  const row = cachedRow(qc, number);
  if (!row?.project_id) return;
  if (row.my_roles.includes("project") || row.my_roles.includes("manager"))
    void qc.prefetchQuery(projectQuery(row.project_id));
}

/** Отчёт руководителя: `all` — вся компания («Администратор задач»). */
export const teamReportQuery = (from: string, to: string, all: boolean) =>
  queryOptions({
    queryKey: ["tasks", "team-report", from, to, all],
    queryFn: () => taskRpc<TeamReport>("task_team_report", { p: { from, to, all } }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    meta: { errorMessage: "Не удалось загрузить отчёт" },
  });

export const recurrencesQuery = queryOptions({
  queryKey: [REFS, "recurrences"],
  queryFn: async () => (await taskRpc<Recurrence[] | null>("task_recurrences_list")) ?? [],
  meta: { errorMessage: "Не удалось загрузить регулярные задачи" },
});

/** Шаблоны задач: мои, моих проектов и общие. */
export const templatesQuery = queryOptions({
  queryKey: [REFS, "templates"],
  queryFn: async () => (await taskRpc<TaskTemplate[] | null>("task_templates_list")) ?? [],
  staleTime: 5 * 60_000,
  meta: { errorMessage: "Не удалось загрузить шаблоны задач" },
});

/** Люди с отделами и ролями — итог «Кому доступен» (право «Шаблоны задач для всех»). */
export type TemplatePerson = Pick<
  PortalUserRow,
  "user_id" | "full_name" | "avatar_url" | "portal" | "units" | "roles"
>;
export const templatePeopleQuery = queryOptions({
  queryKey: [REFS, "template-people"],
  queryFn: async () => (await taskRpc<TemplatePerson[] | null>("task_template_people")) ?? [],
  staleTime: 60_000,
  meta: { errorMessage: "Не удалось загрузить список сотрудников" },
});

/** «Сохранить как шаблон» — личный, под названием задачи. */
export const saveAsTemplate = (qc: QueryClient, task: RecurrenceTask) =>
  taskAction(qc, "task_template_save", {
    p_id: null,
    p: { name: task.title.trim().slice(0, 120), scope: "personal", task },
  });

// ---- Теги (2026-11-08_zzzzzzzzz_task_tags.sql) --------------------------------------

export const tagsQuery = queryOptions({
  queryKey: [REFS, "tags"],
  queryFn: async () => (await taskRpc<TaskTagInfo[] | null>("task_tags_list")) ?? [],
  staleTime: 5 * 60_000,
});

/** Новый тег (или тот же по имени) — id. */
export async function createTag(qc: QueryClient, name: string, color: string | null) {
  const id = await taskRpc<string>("task_tag_save", { p_id: null, p_name: name, p_color: color });
  await qc.invalidateQueries({ queryKey: tagsQuery.queryKey });
  return id;
}

/** Переименовать тег или сменить цвет — видно во всех задачах с ним. */
export async function updateTag(qc: QueryClient, id: string, name: string, color: string | null) {
  await taskRpc<string>("task_tag_save", { p_id: id, p_name: name, p_color: color });
  await qc.invalidateQueries({ queryKey: tagsQuery.queryKey });
  void invalidateTasks(qc);
}

/** Удалить тег совсем — он уходит из всех задач. */
export async function deleteTag(qc: QueryClient, id: string) {
  await taskRpc("task_tag_delete", { p_id: id });
  await qc.invalidateQueries({ queryKey: tagsQuery.queryKey });
  void invalidateTasks(qc);
}

export const setTaskTags = async (
  qc: QueryClient,
  t: Pick<TaskFull, "id" | "number">,
  ids: string[],
) => {
  await withCard(qc, t.number, () =>
    taskRpc<TaskFull>("task_set_tags", { p_task: t.id, p_tags: ids }),
  );
  // У тега — число задач с ним.
  void qc.invalidateQueries({ queryKey: tagsQuery.queryKey });
};

// ---- «Мой план» (2026-11-08_zzzzzzz_task_plan.sql) -----------------------------------

export function useTaskPlan() {
  const live = useRealtimeConnected();
  return useQuery({
    queryKey: PLAN_KEY,
    queryFn: async () => {
      const p = await taskRpc<TaskPlan>("task_plan_get");
      return { ...p, cards: p.cards.map((c) => ({ ...c, task: normalize(c.task) })) };
    },
    refetchInterval: live ? LIVE_GUARD_MS : 30_000,
    refetchOnWindowFocus: !live,
    meta: { errorMessage: "Не удалось загрузить план" },
  });
}

/** Сколько завершённых сразу отдаёт `task_plan_get`. */
const PLAN_DONE_FIRST = 50;

/**
 * Завершённые «Моего плана» сверх первых 50: `task_plan_done`, по 100 за раз,
 * когда колонку «Готово» долистали до конца.
 */
export function usePlanDone(firstDone: number) {
  const [extra, setExtra] = useState(0);
  const live = useRealtimeConnected();
  const q = useQuery({
    queryKey: [...PLAN_KEY, "done", extra],
    queryFn: async () => {
      const r = await taskRpc<{ cards: PlanCard[]; has_more: boolean }>("task_plan_done", {
        p_offset: PLAN_DONE_FIRST,
        p_limit: extra,
      });
      return { ...r, cards: r.cards.map((c) => ({ ...c, task: normalize(c.task) })) };
    },
    enabled: extra > 0,
    placeholderData: keepPreviousData,
    refetchInterval: live ? LIVE_GUARD_MS : 30_000,
    refetchOnWindowFocus: !live,
    meta: { errorMessage: "Не удалось загрузить завершённые задачи" },
  });
  const hasMore = extra === 0 ? firstDone >= PLAN_DONE_FIRST : !!q.data?.has_more;
  const loadMore = useCallback(() => {
    if (!q.isFetching && hasMore) setExtra((n) => n + 100);
  }, [q.isFetching, hasMore]);
  return { cards: extra > 0 ? (q.data?.cards ?? EMPTY_CARDS) : EMPTY_CARDS, hasMore, loadMore };
}
const EMPTY_CARDS: PlanCard[] = [];

/** Колонка и порядок карточек после перетаскивания — сразу на экране. */
export async function placePlanCards(qc: QueryClient, column: string | null, taskIds: string[]) {
  qc.setQueryData<TaskPlan>(PLAN_KEY, (p) => {
    if (!p) return p;
    const order = new Map(taskIds.map((id, i) => [id, i]));
    return {
      ...p,
      cards: p.cards.map((c) =>
        order.has(c.task.id) ? { ...c, column_id: column, sort_order: order.get(c.task.id)! } : c,
      ),
    };
  });
  try {
    await taskRpc("task_plan_place", { p_column: column, p_tasks: taskIds });
  } finally {
    // Перенос из «Входящих» меняет статус («В работе») — и списки, и карточки.
    void invalidateTasks(qc);
  }
}

export const planAction = async (qc: QueryClient, fn: string, args: Record<string, unknown>) => {
  const r = await taskRpc(fn, args);
  await qc.invalidateQueries({ queryKey: PLAN_KEY });
  return r;
};

// ---- Ошибки -----------------------------------------------------------------------

export function taskErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const map: Record<string, string> = {
    task_not_found: "Задача не найдена или нет доступа",
    reach_task: "Этому человеку вам нельзя ставить задачи",
    task_forbidden: "Это может только постановщик задачи",
    task_status_forbidden: "Это действие сейчас недоступно",
    task_title_invalid: "Название — от 1 до 300 символов",
    task_reason_required: "Напишите причину переноса срока",
    task_comment_required: "Напишите, что исправить",
    task_comment_empty: "Напишите комментарий или приложите файл",
    task_comment_too_long: "Комментарий — до 10 000 символов",
    task_comment_files_limit: "К комментарию — не больше 10 файлов",
    task_comment_not_found: "Комментарий не найден",
    task_bad_assignee: "Выберите исполнителя",
    task_too_many_assignees: "Не больше 300 исполнителей за раз",
    task_no_deadline: "У задачи нет срока — поставьте время напоминания",
    task_bad_reminder: "Выберите время напоминания",
    task_too_many_reminders: "Не больше 10 напоминаний",
    task_item_invalid: "Пункт — от 1 до 1000 символов",
    task_too_many_items: "Не больше 200 пунктов в чек-листе",
    task_too_many_checklists: "Не больше 20 чек-листов",
    task_too_many_files: "Не больше 200 файлов у задачи",
    task_bad_file: "Файл не подходит",
    task_filter_invalid: "Название фильтра — до 60 символов",
    task_plan_column_invalid: "Название этапа — от 1 до 40 символов",
    task_tag_invalid: "Тег — от 1 до 40 символов",
    task_tag_exists: "Такой тег уже есть",
    task_tag_not_found: "Тег уже удалён",
    task_tag_forbidden: "Этот тег правит тот, кто его завёл",
    task_too_many_tags: "Не больше 10 тегов у задачи",
    task_plan_too_many_columns: "Не больше 10 этапов",
    task_plan_column_not_found: "Этап не найден",
    task_result_required: "Сначала напишите результат — постановщик просил его",
    task_result_invalid: "Результат — до 5000 символов",
    task_parent_invalid: "Задача не может быть подзадачей самой себя или своей подзадачи",
    task_source_invalid: "Сообщение не найдено или вы не в этом чате",
    task_too_many_filters: "Не больше 30 фильтров",
    task_bulk_too_many: "За раз — не больше 200 задач",
    task_bulk_invalid: "Такого действия нет",
    task_transfer_forbidden:
      "Передать задачи может руководитель сотрудника или «Администратор задач»",
    task_transfer_invalid: "Выберите, какие задачи передать",
    task_report_period: "Период — не больше года",
    project_forbidden: "Это может только владелец или модератор проекта",
    task_project_move_forbidden:
      "Перенести задачу в проект может её постановщик или тот, кто ведёт её нынешний проект",
    project_not_found: "Проект не найден или закрыт",
    project_title_invalid: "Название проекта — от 1 до 120 символов",
    project_last_owner: "У проекта должен остаться владелец",
    project_unit_member:
      "Этот человек — из подразделения проекта: уберите его в оргструктуре или отвяжите подразделение",
    project_bad_role: "Такой роли нет",
    stage_title_invalid: "Название этапа — до 60 символов",
    too_many_stages: "Не больше 20 этапов",
    last_stage: "Последний этап не удалить",
    stage_fixed: "Этапы «Входящие» и «Готово» не переименовать, не сдвинуть и не удалить",
    stage_sort_invalid: "Неизвестный порядок карточек",
    task_too_large: "Задача слишком большая — сократите описание",
    recurrence_invalid: "Проверьте расписание",
    recurrence_forbidden: "Это не ваша регулярная задача",
    too_many_recurrences: "Не больше 100 регулярных задач",
    template_name_invalid: "Название шаблона — от 1 до 120 символов",
    template_forbidden: "Этот шаблон может менять только тот, кто его ведёт",
    template_unavailable: "Этот шаблон вам больше недоступен — уберите его или выберите другой",
    template_required: "Заполните обязательные поля шаблона",
    template_targets_required: "Выберите, кому доступен шаблон: отделы, роли или сотрудников",
    template_description_invalid: "Описание шаблона — до 5000 символов",
    template_files_limit: "В шаблоне — не больше 20 файлов",
    task_bad_head: "Руководителем задачи может быть только действующий сотрудник, не исполнитель",
    too_many_templates: "Не больше 200 шаблонов",
  };
  for (const [k, v] of Object.entries(map)) if (msg.includes(k)) return v;
  return msg;
}

// ---- Запись ------------------------------------------------------------------------

export type NewTask = {
  title: string;
  description?: unknown[] | null;
  deadline?: string | null;
  urgent?: boolean;
  requires_review?: boolean;
  assignees: string[];
  /** Руководитель задачи: права постановщика и все уведомления о ней. */
  head?: string | null;
  mode?: "shared" | "separate";
  coassignees?: string[];
  watchers?: string[];
  checklists?: { title: string; items: { text: string; assignee_id?: string | null }[] }[];
  files?: {
    path: string;
    name: string;
    mime: string;
    size: number;
    width?: number;
    height?: number;
    thumb?: string;
  }[];
  reminder?: { remind_at?: string; before_minutes?: number } | null;
  project_id?: string | null;
  /** Теги — ставит сама `task_create`. */
  tags?: string[];
  /** Подзадача к задаче. */
  parent_id?: string | null;
  /** Задача из сообщения чата. */
  source?: { chat_id: string; seq: number } | null;
  result_required?: boolean;
  /** По шаблону: база проверит обязательные поля и откроет его людей и проект. */
  template_id?: string | null;
  /** В описании есть картинки — догрузятся следом (для обязательного описания). */
  has_images?: boolean;
};

export async function createTask(qc: QueryClient, t: NewTask) {
  const r = await taskRpc<{ tasks: { id: string; number: number }[]; batch_id: string | null }>(
    "task_create",
    { p: t },
  );
  if (t.tags?.length) void qc.invalidateQueries({ queryKey: tagsQuery.queryKey });
  void invalidateTasks(qc);
  return { ...r, tasks: r.tasks.map((x) => ({ ...x, number: Number(x.number) })) };
}

/** Удалить задачу навсегда (меню карточки на досках; постановщик). */
export async function deleteTask(qc: QueryClient, t: Pick<TaskRow, "id" | "number">) {
  await taskRpc("task_delete", { p_task: t.id });
  qc.removeQueries({ queryKey: cardKey(t.number), exact: true });
  void invalidateTasks(qc);
}

/**
 * Записать и положить свежую карточку в кэш. Саму карточку после этого не
 * перезапрашиваем — ответ записи и есть свежая карточка.
 */
async function withCard(qc: QueryClient, number: number, run: () => Promise<TaskFull | void>) {
  const card = await run();
  if (!card) {
    void invalidateTasks(qc);
    return;
  }
  // Дозапрос карточки, начатый до записи, принёс бы прежнее состояние.
  await qc.cancelQueries({ queryKey: cardKey(number), exact: true });
  qc.setQueryData(cardKey(number), normalize(card));
  void invalidateTasksExceptCard(qc, number);
}

export const updateTask = (
  qc: QueryClient,
  t: Pick<TaskFull, "id" | "number">,
  patch: Record<string, unknown>,
  reason?: string,
) =>
  withCard(qc, t.number, () =>
    taskRpc<TaskFull>("task_update", { p_task: t.id, p: patch, p_reason: reason ?? null }),
  );

export const setTaskStatus = (
  qc: QueryClient,
  t: Pick<TaskFull, "id" | "number">,
  action: string,
  comment?: string,
) =>
  withCard(qc, t.number, async () => {
    const card = await taskRpc<TaskFull>("task_set_status", {
      p_task: t.id,
      p_action: action,
      p_comment: comment ?? null,
    });
    // Задача выполнена (не «На проверку», не отмена) — звук.
    if (card?.status === "done" && (action === "complete" || action === "accept")) {
      void playSound("success");
    }
    return card;
  });

export const setTaskResult = (qc: QueryClient, t: Pick<TaskFull, "id" | "number">, text: string) =>
  withCard(qc, t.number, () =>
    taskRpc<TaskFull>("task_set_result", { p_task: t.id, p_text: text }),
  );

/** Записи справочников раздела: проект, его участники и стадии, регулярные, фильтры. */
const REF_ACTION = /^task_(project|stages?|recurrence|template|filter)_/;
/** Из них задач не касаются (списки и карточки перезапрашивать незачем). */
const REF_ONLY_ACTION = /^task_(recurrence|template|filter)_/;

export const taskAction = async (qc: QueryClient, fn: string, args: Record<string, unknown>) => {
  const r = await taskRpc(fn, args);
  if (REF_ACTION.test(fn)) void invalidateTaskRefs(qc);
  if (!REF_ONLY_ACTION.test(fn)) void invalidateTasks(qc);
  return r;
};

/**
 * Отметка пункта чек-листа — сразу на экране, до ответа базы. Сбой — отметка
 * возвращается (ошибку показывает вызывающий). Пока идут другие отметки той
 * же задачи, карточку не перезапрашиваем: ответ между двумя записями снял бы
 * вторую галочку.
 */
const pendingChecks = new Map<number, number>();

export async function toggleCheckItem(
  qc: QueryClient,
  t: Pick<TaskFull, "number">,
  item: Pick<ChecklistItem, "id" | "done_at" | "done_by">,
  done: boolean,
  me: string,
) {
  const key = cardKey(t.number);
  const paint = (doneAt: string | null, doneBy: string | null) =>
    qc.setQueryData<TaskFull>(key, (card) => {
      if (!card) return card;
      let delta = 0;
      const checklists = card.checklists.map((l) => ({
        ...l,
        items: l.items.map((i) => {
          if (i.id !== item.id) return i;
          delta = (doneAt ? 1 : 0) - (i.done_at ? 1 : 0);
          return { ...i, done_at: doneAt, done_by: doneBy };
        }),
      }));
      return { ...card, checklists, check_done: card.check_done + delta };
    });
  pendingChecks.set(t.number, (pendingChecks.get(t.number) ?? 0) + 1);
  await qc.cancelQueries({ queryKey: key, exact: true });
  paint(done ? new Date().toISOString() : null, done ? me || null : null);
  if (done) void playSound("tick");
  let failed = false;
  try {
    await taskRpc("task_check_item_toggle", { p_id: item.id, p_done: done });
  } catch (e) {
    failed = true;
    paint(item.done_at, item.done_by);
    throw e;
  } finally {
    const left = (pendingChecks.get(t.number) ?? 1) - 1;
    if (left > 0) pendingChecks.set(t.number, left);
    else pendingChecks.delete(t.number);
    // Последняя отметка: карточка — из базы (кто и когда отметил), списки и счётчики.
    if (left <= 0) void invalidateTasks(qc);
    else if (!failed) void invalidateTasksExceptCard(qc, t.number);
  }
}
