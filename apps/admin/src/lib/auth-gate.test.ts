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

test("открытые страницы — все маршруты вне _authenticated", () => {
  const roots = readdirSync(join(import.meta.dir, "../routes"))
    .filter((f) => !f.startsWith("_") && f !== "README.md")
    .map((f) => f.split(".")[0]);
  expect([...new Set(roots)].sort()).toEqual([...PUBLIC_PATHS].sort());
});
