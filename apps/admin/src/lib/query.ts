import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { reachErrorText } from "@/lib/people-reach";

/**
 * Слой данных админки — React Query.
 *
 * Соглашения:
 * - queryKey начинается с имени таблицы/вью, дальше studioId и параметры:
 *   ["promo_codes", studioId]. После записи — invalidateQueries({ queryKey:
 *   ["promo_codes"] }); кнопка «Обновить» в шапке инвалидирует всё.
 * - queryFn бросает исключение при ошибке Supabase — для этого unwrap().
 * - Текст ошибки загрузки задаётся в meta.errorMessage, тост показывает
 *   QueryCache ниже: «Не удалось загрузить промокоды: <текст ошибки>».
 */

declare module "@tanstack/react-query" {
  interface Register {
    queryMeta: { errorMessage?: string };
    mutationMeta: { errorMessage?: string };
  }
}

/**
 * Есть ли во вкладке сессия: undefined — ещё неизвестно (первое событие
 * onAuthStateChange в __root.tsx не пришло). Ставят __root.tsx и выход из
 * аккаунта (`use-account-sign-out.ts` — ещё до signOut).
 */
let signedIn: boolean | undefined;

export function setSignedIn(value: boolean) {
  signedIn = value;
}

/**
 * Показывать ли тост ошибки загрузки. Без сессии — нет: при выходе страница
 * прежнего человека ещё мгновение перезапрашивает права и счётчики, база
 * отвечает «permission denied for function access_me…» — на экране входа
 * это выглядело недоработкой (2026-12-17). Guard и так уводит на вход.
 */
export function shouldToastLoadError(): boolean {
  return signedIn !== false;
}

export function createQueryClient() {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        const prefix = query.meta?.errorMessage;
        if (prefix && shouldToastLoadError()) toast.error(`${prefix}: ${error.message}`);
      },
    }),
    mutationCache: new MutationCache({
      onError: (error, _vars, _ctx, mutation) => {
        const prefix = mutation.meta?.errorMessage;
        if (prefix && shouldToastLoadError()) toast.error(`${prefix}: ${error.message}`);
      },
    }),
    defaultOptions: {
      queries: {
        retry: 1,
        // Данные студии меняют и другие сотрудники, и клиенты из приложения:
        // при открытии раздела показываем кэш и тут же перезапрашиваем.
        staleTime: 0,
        // Кэш раздела живёт полчаса (по умолчанию — 5 минут): вернувшись в
        // раздел, видим прежние строки сразу, а свежие подменяют их фоном —
        // вместо скелетона на каждом заходе. На сервере — без таймера:
        // QueryClient создаётся на каждый запрос, и таймер держал бы в памяти
        // кэш отрисованного запроса полчаса (Infinity — значение React Query
        // по умолчанию для сервера: кэш уходит вместе с запросом).
        gcTime: typeof window === "undefined" ? Infinity : 30 * 60_000,
        refetchOnWindowFocus: false,
      },
    },
  });
}

type SupabaseResult = {
  data: unknown;
  error: { message: string; details?: string | null } | null;
  count?: number | null;
};

/** Результат запроса Supabase -> данные; ошибка -> исключение (для queryFn). */
export async function unwrap<T>(query: PromiseLike<SupabaseResult>): Promise<T> {
  const { data, error } = await query;
  // «Кому можно»: имена тех, кого нельзя, база кладёт в details.
  if (error) throw new Error(reachErrorText(error.message, error.details) ?? error.message);
  return data as T;
}

/** Как unwrap, но для списков с { count: "exact" }: строки и общее число. */
export async function unwrapPage<T>(
  query: PromiseLike<SupabaseResult>,
): Promise<{ rows: T[]; count: number }> {
  const { data, error, count } = await query;
  if (error) throw new Error(error.message);
  return { rows: (data ?? []) as T[], count: count ?? 0 };
}

/** Только число строк: запрос с { count: "exact", head: true }. */
export async function countRows(query: PromiseLike<SupabaseResult>): Promise<number> {
  const { error, count } = await query;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/**
 * Кэш под нового вошедшего (onAuthStateChange в __root.tsx): неактивные
 * запросы удаляются, активные перезапрашиваются, а данные на экране
 * остаются до ответа (invalidateQueries). Не queryClient.clear(): он «тихо»
 * отменял запросы в полёте, а экран оставался подписан на удалённый запрос
 * — вечный скелетон (меню базы знаний, статья после обновления страницы).
 * И не resetQueries() (версия 1.42): он обнулял данные на экране, и
 * страницы, рассчитывающие на уже загруженное (выключенные запросы, права),
 * падали в «Страница не загрузилась».
 */
export async function resetQueriesForUser(queryClient: QueryClient) {
  queryClient.removeQueries({ type: "inactive" });
  await queryClient.invalidateQueries();
}

/**
 * Что случилось с вошедшим (onAuthStateChange в __root.tsx): `prev` —
 * прежний id (undefined — первое событие вкладки), `next` — новый.
 * signed-in — сессии не было, появилась; signed-out — сессии больше нет;
 * switched — вошёл другой человек (вход в другой вкладке).
 */
export type AuthChange = "none" | "signed-in" | "signed-out" | "switched";

export function authChange(prev: string | null | undefined, next: string | null): AuthChange {
  if (prev === undefined || prev === next) return "none";
  if (next === null) return "signed-out";
  if (prev === null) return "signed-in";
  return "switched";
}

/**
 * Сессии больше нет: запросы в полёте отменяются, ничего не перезапрашивается
 * (без сессии база ответила бы отказом — тостом ошибки на экране), всё
 * помечается устаревшим — после входа перезапросит resetQueriesForUser.
 */
export async function pauseQueriesSignedOut(queryClient: QueryClient) {
  await queryClient.cancelQueries();
  queryClient.removeQueries({ type: "inactive" });
  await queryClient.invalidateQueries({ refetchType: "none" });
}
