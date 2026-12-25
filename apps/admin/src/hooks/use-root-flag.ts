import { useEffect, useLayoutEffect } from "react";

/** Сколько компонентов сейчас держат признак (полоса бывает в двух шапках сразу). */
const holders = new Map<string, number>();

/**
 * Признак страницы на `<html>` для стилей: `useRootFlag("shell")` →
 * `<html data-shell>`, в `styles.css` — `html[data-shell] …`.
 *
 * Вместо `html:has(…)`, `body:has(…)` и `:root:has(…)`: с ними браузер
 * пересчитывал стили всей страницы на КАЖДОЕ изменение документа — открытие
 * окна, меню, подсказки (в «Задачах» на телефоне ~150 мс за раз, у окна таких
 * раз несколько). Возвращать `:has()` на корень нельзя — проверяет тест
 * `use-root-flag.test.ts`.
 *
 * Ставится до отрисовки, снимается после неё: страница сменилась — новая уже
 * держит признак, и он не мигает.
 */
export function useRootFlag(name: string, on = true) {
  const attr = `data-${name}`;
  useLayoutEffect(() => {
    if (!on) return;
    holders.set(attr, (holders.get(attr) ?? 0) + 1);
    document.documentElement.setAttribute(attr, "");
  }, [attr, on]);
  useEffect(() => {
    if (!on) return;
    return () => {
      const left = (holders.get(attr) ?? 1) - 1;
      holders.set(attr, left);
      if (left <= 0) document.documentElement.removeAttribute(attr);
    };
  }, [attr, on]);
}
