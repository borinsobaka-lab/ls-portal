import { describe, expect, test } from "bun:test";

import { blocksToMarkdown } from "../markdown";
import { dayStart } from "./kb.server";
import {
  MAX_PART_CHARS,
  mergeMarkdown,
  pageText,
  removedSpecialBlocks,
  withoutTemplateFiles,
} from "./kb-shared.server";

const P = { textColor: "default", backgroundColor: "default", textAlignment: "left" };
const para = (id: string, text: string) => ({
  id,
  type: "paragraph",
  props: P,
  content: [{ type: "text", text, styles: {} }],
  children: [],
});
const cell = (text: string) => ({
  type: "tableCell",
  content: [{ type: "text", text, styles: {} }],
  props: { colspan: 1, rowspan: 1, ...P },
});

/** Все части текста, склеенные так, как велит join_next. */
function readAll(md: string, maxChars: number) {
  let out = "";
  let parts = 0;
  for (let offset: number | undefined = 0; offset !== undefined; parts += 1) {
    const page: ReturnType<typeof pageText> = pageText(md, offset, maxChars);
    out += page.text;
    if (page.next_offset !== undefined) {
      out += page.join_next?.startsWith("пустой")
        ? "\n\n"
        : page.join_next?.startsWith("одним")
          ? "\n"
          : "";
    }
    offset = page.next_offset;
  }
  return { out, parts };
}

describe("длинный текст частями", () => {
  test("короткий текст — одной частью, без пометок", () => {
    expect(pageText("# Заголовок\n\nтекст", 0, 1000)).toEqual({
      text: "# Заголовок\n\nтекст",
      total_chars: 18,
      part: undefined,
      next_offset: undefined,
      join_next: undefined,
      outline: undefined,
    });
  });

  test("части рвутся по границе блока и склеиваются в исходный текст", () => {
    const md = Array.from({ length: 400 }, (_, i) =>
      i % 10 === 0 ? `## Раздел ${i}` : `  - Абзац ${i} ${"слово ".repeat(20)}`.trimEnd(),
    ).join("\n\n");
    const first = pageText(md, 0, 5000);
    expect(first.text.length).toBeLessThanOrEqual(5000);
    expect(first.join_next).toStartWith("пустой строкой");
    expect(first.outline?.[1]).toEqual({
      heading: "## Раздел 10",
      offset: md.indexOf("## Раздел 10"),
    });
    // Отступ в начале следующей части не срезается.
    expect(md.slice(first.next_offset!, first.next_offset! + 2)).toBe(
      pageText(md, first.next_offset!, 5000).text.slice(0, 2),
    );
    const { out, parts } = readAll(md, 5000);
    expect(parts).toBeGreaterThan(5);
    expect(out).toBe(md);
  });

  test("таблица в 600 строк: рвётся по строкам и после склейки и сохранения остаётся целой", () => {
    const doc = [
      para("p1", "Перед таблицей"),
      {
        id: "t1",
        type: "table",
        props: { textColor: "default" },
        content: {
          type: "tableContent",
          columnWidths: [100, 200],
          headerRows: 1,
          rows: Array.from({ length: 600 }, (_, i) => ({
            cells: [cell(`Строка ${i}`), cell("значение ".repeat(8).trim())],
          })),
        },
        children: [],
      },
      para("p2", "После таблицы"),
    ];
    const md = blocksToMarkdown(doc);
    expect(md.length).toBeGreaterThan(MAX_PART_CHARS);
    const first = pageText(md, 0, 30_000);
    expect(first.join_next).toStartWith("одним переводом строки");
    expect(first.text.endsWith("|")).toBe(true);
    const { out } = readAll(md, 30_000);
    expect(out).toBe(md);
    const merged = mergeMarkdown(out, doc);
    expect(merged.blocks).toEqual(doc as never);
    expect(merged.lostFormatting).toEqual([]);
  });

  test("оглавление короткое: не больше 60 заголовков по 80 знаков", () => {
    const md = Array.from(
      { length: 300 },
      (_, i) => `# ${"Длинный заголовок ".repeat(10)}${i}`,
    ).join("\n\n");
    const page = pageText(md, 0, MAX_PART_CHARS);
    expect(page.outline).toHaveLength(60);
    expect(Math.max(...page.outline!.map((o) => o.heading.length))).toBeLessThanOrEqual(80);
    expect(JSON.stringify(page).length).toBeLessThan(60_000);
  });
});

describe("документ статьи", () => {
  const image = (id: string, url: string) => ({
    id,
    type: "image",
    props: { url, name: "схема.webp", caption: "" },
    children: [],
  });

  test("файлы шаблона заменяются пометкой, остальное — как было", () => {
    const text = para("p1", "Текст шаблона");
    const own = image("i2", "kbfile:base/node/own.webp");
    const { doc, replaced } = withoutTemplateFiles([
      text,
      image("i1", "kbfile:templates/t1/a.webp"),
      own,
      {
        id: "s1",
        type: "toggleListItem",
        props: P,
        content: [],
        children: [image("i3", "kbfile:templates/t1/b.webp")],
      },
    ]);
    expect(replaced).toBe(2);
    expect(doc[0]).toEqual(text);
    expect(doc[2]).toEqual(own);
    expect(JSON.stringify(doc)).not.toContain("kbfile:templates/");
    expect(JSON.stringify(doc[1])).toContain(
      "Здесь в шаблоне картинка «схема.webp» — загрузите в портале",
    );
    expect((doc[3] as { children: { type: string }[] }).children[0].type).toBe("paragraph");
  });

  test("пропавшие картинки и файлы — и из спойлера", () => {
    const doc = [
      para("p1", "Текст"),
      image("i1", "kbfile:a"),
      {
        id: "s1",
        type: "toggleListItem",
        props: P,
        content: [],
        children: [image("i2", "kbfile:b")],
      },
    ];
    const md = blocksToMarkdown(doc);
    expect(removedSpecialBlocks(doc, mergeMarkdown(md, doc).blocks)).toEqual([]);
    const without = md.replace(/\{\{block:i2[^}]*\}\}/, "");
    expect(removedSpecialBlocks(doc, mergeMarkdown(without, doc).blocks)).toEqual([
      "картинка «схема.webp»",
    ]);
  });

  test("начало дня — в поясе сотрудника", () => {
    expect(dayStart("2026-12-25", "Europe/Moscow")).toBe("2026-12-25T00:00:00+03:00");
    expect(dayStart("2026-12-25", "Asia/Novosibirsk")).toBe("2026-12-25T00:00:00+07:00");
    expect(dayStart("2026-12-25", "Нет/Такого")).toBe("2026-12-25T00:00:00+03:00");
  });
});
