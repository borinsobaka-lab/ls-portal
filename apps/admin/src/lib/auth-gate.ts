/**
 * Ссылку на портал открыл тот, кто не вошёл (решение владельца 2026-12-24):
 * сервер отдаёт страницу раздела с болванкой каркаса (`_authenticated` — без
 * SSR, кто вошёл, знает только браузер), и до ответа guard она секунду была
 * видна. Скрипт в <head> выполняется до первой отрисовки: сессии в браузере
 * нет — страница скрыта, сразу открывается вход с возвратом на эту ссылку.
 * Просроченную сессию по-прежнему разбирает guard (`_authenticated/route.tsx`).
 * Тест — auth-gate.test.ts.
 */

/** Страницы без входа — первая часть адреса (routes/ вне `_authenticated`). */
export const PUBLIC_PATHS = ["auth", "about", "privacy", "quiz", "analytics-feedback", "api"];

/** Ключ сессии supabase-js в localStorage: `sb-<проект>-auth-token`. */
export const AUTH_GATE_BOOT = `try{(function(){var l=location;if(/^\\/(${PUBLIC_PATHS.join("|")})(\\/|$)/.test(l.pathname)||/access_token=/.test(l.hash))return;for(var i=0;i<localStorage.length;i++)if(/^sb-.+-auth-token$/.test(localStorage.key(i)))return;document.documentElement.style.visibility="hidden";l.replace("/auth?redirect="+encodeURIComponent(l.pathname+l.search+l.hash))})()}catch(e){}`;
