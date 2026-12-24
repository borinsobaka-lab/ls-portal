import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";

import { AUTH_GATE_BOOT, PUBLIC_PATHS } from "@/lib/auth-gate";

function open(href: string, keys: string[] = []) {
  const url = new URL(href, "https://portal.test");
  let to: string | null = null;
  const root = { style: { visibility: "" } };
  new Function("location", "localStorage", "document", AUTH_GATE_BOOT)(
    {
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
      replace: (x: string) => (to = x),
    },
    { length: keys.length, key: (i: number) => keys[i] },
    { documentElement: root },
  );
  return { to, hidden: root.style.visibility === "hidden" };
}

test("не вошёл: страница скрыта, вход с возвратом на ссылку", () => {
  expect(open("/tasks/12?comment=a&b=1")).toEqual({
    to: `/auth?redirect=${encodeURIComponent("/tasks/12?comment=a&b=1")}`,
    hidden: true,
  });
  expect(open("/", ["kb_theme"]).to).toBe("/auth?redirect=%2F");
  // «authors» — не страница входа.
  expect(open("/authors").hidden).toBe(true);
});

test("вошёл или открытая страница — ничего не меняется", () => {
  const same = { to: null, hidden: false };
  expect(open("/tasks/12", ["sb-supabase-auth-token"])).toEqual(same);
  for (const p of ["/auth?redirect=/x", "/privacy", "/quiz/kazan", "/analytics-feedback/abc"])
    expect(open(p)).toEqual(same);
});

/**
 * Вне `_authenticated`, но со входом: страница согласия на подключение
 * ИИ-агента (`/oauth/authorize`, без каркаса портала) — не вошедшего скрипт
 * сразу ведёт на вход с возвратом на ту же ссылку.
 */
const SIGNED_IN_ONLY = ["oauth"];

test("открытые страницы — все маршруты вне _authenticated", () => {
  const roots = readdirSync(join(import.meta.dir, "../routes"))
    // «[.]well-known.$.ts» — метаданные OAuth, отдаёт сервер: страницы там нет.
    .filter((f) => !f.startsWith("_") && !f.startsWith("[") && f !== "README.md")
    .map((f) => f.split(".")[0])
    .filter((root) => !SIGNED_IN_ONLY.includes(root));
  expect([...new Set(roots)].sort()).toEqual([...PUBLIC_PATHS].sort());
  const consent = "/oauth/authorize?client_id=lfpc_1&state=a%20b";
  expect(open(consent)).toEqual({
    to: `/auth?redirect=${encodeURIComponent(consent)}`,
    hidden: true,
  });
  expect(open(consent, ["sb-supabase-auth-token"]).to).toBeNull();
});
