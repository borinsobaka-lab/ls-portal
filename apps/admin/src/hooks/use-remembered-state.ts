import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { readFilter, sameShape, writeFilter } from "@/lib/remembered-filters";

function savedOr<T>(page: string, name: string, initial: T): T {
  const saved = readFilter(page, name);
  return sameShape(saved, initial) ? (saved as T) : initial;
}

/**
 * `useState` для фильтра страницы, который помнится между заходами
 * (`lib/remembered-filters.ts`): клуб, статус, роль, переключатель. Набранный
 * текст поиска и даты периода сюда не класть — их не запоминаем.
 *
 * `page` — ключ страницы (`"access"`; у фильтров одного клуба — с его id:
 * `` `schedule:${studioId}` ``), `name` — имя фильтра на ней. Сменился ключ —
 * значение читается заново. Значение, равное `initial`, не хранится.
 * Сохранённое значение не того вида (страницу переделали) — берётся `initial`.
 */
export function useRememberedState<T>(
  page: string,
  name: string,
  initial: T,
): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState(() => ({ page, value: savedOr(page, name, initial) }));
  const initialRef = useRef(initial);
  let current = state;
  if (state.page !== page) {
    current = { page, value: savedOr(page, name, initialRef.current) };
    setState(current);
  }
  const set = useCallback<Dispatch<SetStateAction<T>>>(
    (next) => {
      setState((prev) => {
        const value = typeof next === "function" ? (next as (p: T) => T)(prev.value) : next;
        writeFilter(prev.page, name, value, initialRef.current);
        return { page: prev.page, value };
      });
    },
    [name],
  );
  return [current.value, set];
}
