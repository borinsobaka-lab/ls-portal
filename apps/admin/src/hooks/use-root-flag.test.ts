/**
 * `:has()` на корне страницы (html, body, :root, обёртка каркаса) заставляет
 * браузер пересчитывать стили всей страницы на каждое изменение документа —
 * окна и меню на телефоне открывались рывками. Признак страницы — `useRootFlag`.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..");
const css = readFileSync(join(SRC, "styles.css"), "utf8");

/** CSS без комментариев и без блоков `@media print` (на печати скорость неважна). */
function screenCss(text: string): string {
  let out = text.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let at = out.indexOf("@media print"); at >= 0; at = out.indexOf("@media print")) {
    let depth = 0;
    let end = out.indexOf("{", at);
    for (; end < out.length; end++) {
      if (out[end] === "{") depth++;
      else if (out[end] === "}" && --depth === 0) break;
    }
    out = out.slice(0, at) + out.slice(end + 1);
  }
  return out;
}

test("styles.css: нет :has() на html, body и :root", () => {
  const found = screenCss(css).match(/(?:\bhtml|\bbody|:root)[^\s{},>+~]*:has\([^{]*/g);
  expect(found ?? []).toEqual([]);
});

test("обёртка каркаса (SidebarProvider) — без has-[…]", () => {
  const sidebar = readFileSync(join(SRC, "components/ui/sidebar.tsx"), "utf8");
  const from = sidebar.indexOf("group/sidebar-wrapper");
  expect(from).toBeGreaterThan(0);
  expect(sidebar.slice(from, sidebar.indexOf("\n", from))).not.toContain("has-[");
});

test("признаки из useRootFlag и styles.css — одни и те же", () => {
  const used = new Set<string>();
  for (const f of readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(f) || f.includes(".test.") || f.endsWith("use-root-flag.ts")) continue;
    for (const m of readFileSync(join(SRC, f), "utf8").matchAll(/useRootFlag\("([\w-]+)"/g))
      used.add(m[1]);
  }
  expect(used.size).toBeGreaterThan(0);
  for (const name of used) expect(css).toContain(`[data-${name}]`);
});
