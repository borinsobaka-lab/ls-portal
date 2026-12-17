/**
 * Фильтры страниц запоминаются между заходами (решение владельца 2026-12-17,
 * по ТЗ портала XFIT): вернулся в раздел — список отфильтрован так же, как
 * в прошлый раз, в том числе после перезагрузки и нового входа.
 *
 * Что запоминаем — выбор из списков и переключатели: клуб, город, роль,
 * статус, исполнитель, «за 7 / 90 дней». Что НЕ запоминаем:
 * - набранный текст поиска — человек забывает, что искал, и не понимает,
 *   куда делись строки;
 * - даты периода «с … по …» — завтра открылся бы вчерашний период;
 * - что открыто (задача, диалог, событие) и вкладки разделов.
 *
 * Два вида страниц:
 * - фильтры в адресе (`validateSearch`) — список `URL_FILTERS` ниже: каркас
 *   (`routes/_authenticated/route.tsx`) запоминает их при каждом переходе и
 *   подставляет, когда раздел открыт из меню или ссылкой без фильтров;
 *   внутри страницы пустой адрес — это «Сбросить», его не трогаем;
 * - фильтры в состоянии страницы — `useRememberedState`
 *   (`hooks/use-remembered-state.ts`) вместо `useState`.
 *
 * Хранится на устройстве (localStorage), у каждого вошедшего — своё. Это
 * только удобство интерфейса: данные по-прежнему отдаёт база по RLS.
 */

const STORAGE_PREFIX = "portal_filters:";
const FORMAT = 1;
/** Больше страниц не держим: старые (давно не открывали) уходят первыми. */
export const MAX_PAGES = 120;

export type FilterValues = Record<string, unknown>;

export type FiltersStore = {
  format: typeof FORMAT;
  pages: Record<string, { at: number; values: FilterValues }>;
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function storage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

let currentUser: string | null = null;

/** Кто вошёл — ставит каркас портала до первой страницы. */
export function setFiltersUser(userId: string | null) {
  currentUser = userId;
}

export function emptyStore(): FiltersStore {
  return { format: FORMAT, pages: {} };
}

/** Разобрать сохранённое; чужой формат или мусор — пусто. */
export function parseStore(raw: string | null): FiltersStore {
  if (!raw) return emptyStore();
  try {
    const parsed = JSON.parse(raw) as Partial<FiltersStore>;
    if (parsed.format !== FORMAT || !parsed.pages || typeof parsed.pages !== "object") {
      return emptyStore();
    }
    return { format: FORMAT, pages: parsed.pages };
  } catch {
    return emptyStore();
  }
}

/**
 * Записать фильтры страницы. Пусто — страница забывается (сбросили
 * фильтры — в следующий раз откроется как по умолчанию). Больше `MAX_PAGES`
 * — уходят те, что открывали давнее всех.
 */
export function withPage(
  store: FiltersStore,
  page: string,
  values: FilterValues,
  now: number,
): FiltersStore {
  const pages = { ...store.pages };
  if (Object.keys(values).length === 0) delete pages[page];
  else pages[page] = { at: now, values };
  const keys = Object.keys(pages);
  if (keys.length > MAX_PAGES) {
    keys
      .sort((a, b) => pages[a].at - pages[b].at)
      .slice(0, keys.length - MAX_PAGES)
      .forEach((k) => delete pages[k]);
  }
  return { format: FORMAT, pages };
}

function load(store = storage()): FiltersStore | null {
  if (!store || !currentUser) return null;
  return parseStore(store.getItem(STORAGE_PREFIX + currentUser));
}

export function readFilters(page: string): FilterValues | null {
  return load()?.pages[page]?.values ?? null;
}

export function writeFilters(page: string, values: FilterValues) {
  const store = storage();
  const loaded = load(store);
  if (!store || !loaded || !currentUser) return;
  const before = JSON.stringify(loaded.pages[page]?.values ?? {});
  if (before === JSON.stringify(values)) return;
  try {
    store.setItem(
      STORAGE_PREFIX + currentUser,
      JSON.stringify(withPage(loaded, page, values, Date.now())),
    );
  } catch {
    // Хранилище переполнено или закрыто (приватный режим) — просто не помним.
  }
}

/** Одно значение страницы (для `useRememberedState`). */
export function readFilter(page: string, name: string): unknown {
  const values = readFilters(page);
  return values && name in values ? values[name] : undefined;
}

/** Записать одно значение; равное значению по умолчанию — забыть. */
export function writeFilter(page: string, name: string, value: unknown, initial: unknown) {
  const values = { ...(readFilters(page) ?? {}) };
  if (JSON.stringify(value) === JSON.stringify(initial)) delete values[name];
  else values[name] = value;
  writeFilters(page, values);
}

/**
 * Сохранённое подходит на место значения по умолчанию: тот же вид (строка,
 * число, да/нет, массив строк). Иначе — после правки страницы в памяти мог
 * остаться фильтр прежнего вида.
 */
export function sameShape(saved: unknown, initial: unknown): boolean {
  if (saved === undefined || saved === null) return false;
  if (Array.isArray(initial)) {
    return Array.isArray(saved) && saved.every((x) => typeof x === "string");
  }
  if (initial === null || initial === undefined) return typeof saved === "string";
  return typeof saved === typeof initial;
}

// ── Фильтры в адресе ────────────────────────────────────────────────────

/**
 * Страницы с фильтрами в адресе и какие из параметров — фильтры, которые
 * помним. Путь — регулярное выражение по `location.pathname`; ключ памяти —
 * сам путь (у проекта — свой, у каждого проекта задач).
 */
type UrlFilterRule = {
  path: RegExp;
  keys: readonly string[];
  /** Значения, которые не запоминаем: «период» без своих дат пуст. */
  skip?: Readonly<Record<string, readonly unknown[]>>;
};

export const URL_FILTERS: UrlFilterRule[] = [
  // Задачи
  {
    path: /^\/tasks$/,
    keys: [
      "role",
      "status",
      "deadline",
      "creator",
      "assignee",
      "project",
      "tag",
      "done",
      "mine",
      "all",
      "team",
      "sort",
      "group",
    ],
    skip: { deadline: ["range"] },
  },
  { path: /^\/tasks\/team$/, keys: ["p", "unit", "all", "by"], skip: { p: ["range"] } },
  { path: /^\/tasks\/deadlines$/, keys: ["role"] },
  { path: /^\/tasks\/projects\/[^/]+$/, keys: ["view"] },
  // Управление порталом
  { path: /^\/portal-speed$/, keys: ["period"] },
  // «Аналитика»: город, бренд, клуб, статус, менеджеры — без дат периода.
  { path: /^\/analytics\/onec\/[a-z]+$/, keys: ["city", "studio", "status"] },
  { path: /^\/analytics\/crm\/marketing\/[a-z-]+$/, keys: ["city", "partner", "result"] },
  { path: /^\/analytics\/crm\/operations$/, keys: ["connection", "team", "source"] },
  { path: /^\/analytics\/vk\/register$/, keys: ["brand", "t"] },
  { path: /^\/analytics\/reviews$/, keys: ["city"] },
  { path: /^\/analytics\/quiz\/leads$/, keys: ["city", "status"] },
  { path: /^\/analytics\/inbox$/, keys: ["community", "favorites", "unread"] },
  { path: /^\/analytics\/inbox\/statistics$/, keys: ["manager", "group"] },
  { path: /^\/analytics\/fitbase\/mycity$/, keys: ["city", "studio"] },
  {
    path: /^\/analytics\/fitbase\/attendance$/,
    keys: ["city", "studio", "training", "status", "view"],
  },
  { path: /^\/analytics\/fitbase\/revenue$/, keys: ["status"] },
  { path: /^\/analytics\/fitbase\/marketing$/, keys: ["brand", "city"] },
  { path: /^\/analytics\/fitbase\/sales$/, keys: ["brand", "city", "studio"] },
  { path: /^\/analytics\/fitbase\/trials$/, keys: ["brand", "city", "studio"] },
  { path: /^\/analytics\/fitbase\/trials\/review$/, keys: ["brand", "city", "studio", "status"] },
];

function urlRule(pathname: string): UrlFilterRule | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return URL_FILTERS.find((r) => r.path.test(path)) ?? null;
}

/** Какие параметры адреса страницы — запоминаемые фильтры; не из списка — null. */
export function urlFilterKeys(pathname: string): readonly string[] | null {
  return urlRule(pathname)?.keys ?? null;
}

const urlPage = (pathname: string) => "url:" + pathname.replace(/\/+$/, "");

/** Фильтры из параметров адреса (пустые значения не считаются). */
export function pickFilters(
  search: FilterValues,
  keys: readonly string[],
  skip?: UrlFilterRule["skip"],
): FilterValues {
  const out: FilterValues = {};
  for (const k of keys) {
    const v = search[k];
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) {
      continue;
    }
    if (skip?.[k]?.includes(v)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Подставить запомненные фильтры? Да — когда раздел открывают извне (из
 * меню, по ссылке, первым после входа) и в адресе нет ни одного фильтра.
 * Переход внутри той же страницы без фильтров — это «Сбросить», не трогаем.
 * Отдаёт параметры адреса с подставленными фильтрами или null.
 */
export function restoredSearch(opts: {
  pathname: string;
  prevPathname: string | null;
  search: FilterValues;
  saved: FilterValues | null;
}): FilterValues | null {
  const keys = urlFilterKeys(opts.pathname);
  if (!keys || !opts.saved) return null;
  if (opts.prevPathname === opts.pathname) return null;
  if (Object.keys(pickFilters(opts.search, keys)).length > 0) return null;
  const saved = pickFilters(opts.saved, keys);
  if (Object.keys(saved).length === 0) return null;
  return { ...opts.search, ...saved };
}

/** Для каркаса: что подставить при переходе на `pathname` (или null). */
export function urlFiltersToRestore(
  pathname: string,
  prevPathname: string | null,
  search: FilterValues,
): FilterValues | null {
  if (!urlFilterKeys(pathname)) return null;
  return restoredSearch({
    pathname,
    prevPathname,
    search,
    saved: readFilters(urlPage(pathname)),
  });
}

/** Для каркаса: запомнить фильтры открытой страницы. */
export function rememberUrlFilters(pathname: string, search: FilterValues) {
  const rule = urlRule(pathname);
  if (!rule) return;
  writeFilters(urlPage(pathname), pickFilters(search, rule.keys, rule.skip));
}
