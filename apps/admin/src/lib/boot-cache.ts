/**
 * Что нужно каркасу портала до первой страницы — права, меню, профиль —
 * с прошлого открытия на этом устройстве (localStorage).
 *
 * Без этого каждое открытие портала шло в две очереди: сначала проверка
 * входа и запросы прав, и только после их ответа страница начинала
 * запрашивать свои данные. С сохранённой копией каркас и страница встают
 * сразу, данные страницы запрашиваются одновременно с проверкой, а права
 * перезапрашиваются фоном и заменяют копию (guard в
 * `routes/_authenticated/route.tsx`).
 *
 * Копия — только того, кто уже прошёл полную проверку входа на этом
 * устройстве, и только для него же: у другого вошедшего она не читается,
 * при выходе стирается. Это интерфейс, не защита: данные отдаёт база по RLS,
 * а устаревшая копия прав живёт на экране до ответа фонового запроса.
 */
import type { QueryClient, QueryKey } from "@tanstack/react-query";

const STORAGE_KEY = "portal_boot_cache";
const FORMAT = 1;
/** Старше — не берём: человек давно не заходил, права могли поменяться сильно. */
export const BOOT_CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

type Stored = {
  format: number;
  userId: string;
  savedAt: number;
  entries: [string, unknown][];
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

const keyId = (key: QueryKey) => JSON.stringify(key);

/** Разобрать сохранённое: только своя копия нужного формата и не старая. */
export function parseBootCache(
  raw: string | null,
  userId: string,
  now: number,
): Map<string, unknown> | null {
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw) as Partial<Stored>;
    if (stored.format !== FORMAT || stored.userId !== userId) return null;
    if (typeof stored.savedAt !== "number" || now - stored.savedAt > BOOT_CACHE_MAX_AGE_MS) {
      return null;
    }
    if (!Array.isArray(stored.entries)) return null;
    return new Map(stored.entries);
  } catch {
    return null;
  }
}

/**
 * Положить сохранённую копию в кэш запросов. true — есть все ключи: каркасу
 * ждать нечего. Неполная копия (в портале появился новый запрос прав) не
 * берётся вовсе — обычная загрузка.
 */
export function restoreBootCache(
  queryClient: QueryClient,
  userId: string,
  keys: readonly QueryKey[],
  store: StorageLike | null = storage(),
): boolean {
  if (!store) return false;
  let saved: Map<string, unknown> | null = null;
  try {
    saved = parseBootCache(store.getItem(STORAGE_KEY), userId, Date.now());
  } catch {
    return false;
  }
  if (!saved || !keys.every((key) => saved.has(keyId(key)))) return false;
  for (const key of keys) {
    if (queryClient.getQueryData(key) === undefined) {
      queryClient.setQueryData(key, saved.get(keyId(key)));
    }
  }
  return true;
}

/** Сохранить копию — когда все запросы каркаса уже ответили. */
export function saveBootCache(
  queryClient: QueryClient,
  userId: string,
  keys: readonly QueryKey[],
  store: StorageLike | null = storage(),
): boolean {
  if (!store) return false;
  const entries: [string, unknown][] = [];
  for (const key of keys) {
    const state = queryClient.getQueryState(key);
    // Ответ с ошибкой или ещё не пришедший не сохраняем: копия — только целиком.
    if (!state || state.status !== "success" || state.data === undefined) return false;
    entries.push([keyId(key), state.data]);
  }
  const stored: Stored = { format: FORMAT, userId, savedAt: Date.now(), entries };
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(stored));
    return true;
  } catch {
    // Переполненное хранилище или приватный режим — работаем без копии.
    return false;
  }
}

export function clearBootCache(store: StorageLike | null = storage()) {
  try {
    store?.removeItem(STORAGE_KEY);
  } catch {
    // нет доступа к хранилищу — стирать нечего
  }
}

/**
 * Держать копию свежей: любой новый ответ запросов каркаса (в том числе
 * после «Обновить» и правки своих прав) сохраняется. `userId()` — кто сейчас
 * проверен; пока никто — не пишем. Возвращает «перестать».
 */
export function watchBootCache(
  queryClient: QueryClient,
  userId: () => string | null,
  keys: readonly QueryKey[],
): () => void {
  const watched = new Set(keys.map(keyId));
  let timer: ReturnType<typeof setTimeout> | null = null;
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    if (!watched.has(keyId(event.query.queryKey))) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const id = userId();
      if (id) saveBootCache(queryClient, id, keys);
    }, 300);
  });
  return () => {
    if (timer) clearTimeout(timer);
    unsubscribe();
  };
}
