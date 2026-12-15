import { describe, expect, test } from "bun:test";

import {
  inlineTree,
  needsTrailingBreak,
  numberedIndexes,
  parseGalleryImages,
  readerDocument,
  readerDocumentLoose,
  readerHref,
  readerProblem,
  tableLayout,
  type ReaderBlock,
} from "./reader-doc";

const blocks = (doc: unknown): ReaderBlock[] => {
  const res = readerDocument(doc);
  if (!res.ok) throw new Error(res.problem);
  return res.blocks;
};

describe("readerDocument", () => {
  test("пустой документ и null — без блоков", () => {
    expect(blocks(null)).toEqual([]);
    expect(blocks([])).toEqual([]);
  });

  test("знакомые блоки проходят", () => {
    const doc = [
      { id: "a", type: "paragraph", props: {}, content: "Текст", children: [] },
      { id: "h", type: "heading", props: { level: 2 }, content: [], children: [] },
      { id: "i", type: "image", props: { url: "kbfile:x/y.png" }, children: [] },
      { id: "c", type: "columns", props: {}, children: [{ id: "c1", type: "column" }] },
    ];
    expect(readerProblem(doc)).toBeNull();
    expect(blocks(doc)[0].inline).toEqual([{ type: "text", text: "Текст" }]);
    expect(blocks(doc)[3].children[0].type).toBe("column");
  });

  test("неизвестный блок — страховка, и вложенный тоже", () => {
    expect(readerProblem([{ id: "x", type: "codeBlock", content: [] }])).toContain("codeBlock");
    expect(
      readerProblem([{ id: "p", type: "paragraph", children: [{ id: "x", type: "выдуманный" }] }]),
    ).toContain("выдуманный");
  });

  test("неизвестный строчный элемент и стиль — страховка", () => {
    expect(
      readerProblem([{ id: "p", type: "paragraph", content: [{ type: "formula", props: {} }] }]),
    ).toContain("formula");
    expect(
      readerProblem([
        {
          id: "p",
          type: "paragraph",
          content: [{ type: "text", text: "a", styles: { sup: true } }],
        },
      ]),
    ).toContain("sup");
    expect(
      readerProblem([
        {
          id: "t",
          type: "table",
          content: { type: "tableContent", rows: [{ cells: [[{ type: "formula" }]] }] },
        },
      ]),
    ).not.toBeNull();
  });

  test("непривычная форма данных — страховка", () => {
    expect(readerProblem("текст")).not.toBeNull();
    expect(readerProblem([42])).not.toBeNull();
    expect(readerProblem([{ id: "p", type: "paragraph", content: { a: 1 } }])).not.toBeNull();
    expect(readerProblem([{ id: "t", type: "table", content: [] }])).not.toBeNull();
    expect(readerProblem([{ id: "h", type: "heading", props: { level: 9 } }])).not.toBeNull();
  });

  test("заголовок, чек-лист и спойлер без id — страховка; абзац без id — нет", () => {
    expect(readerProblem([{ type: "heading", props: { level: 1 }, content: [] }])).toContain("id");
    expect(readerProblem([{ type: "checkListItem", content: [] }])).toContain("id");
    expect(readerProblem([{ type: "toggleListItem", content: [] }])).toContain("id");
    expect(readerProblem([{ type: "paragraph", content: [] }])).toBeNull();
  });
});

describe("numberedIndexes", () => {
  const n = (start?: number): ReaderBlock => ({
    type: "numberedListItem",
    props: start === undefined ? {} : { start },
    inline: [],
    children: [],
  });
  const p: ReaderBlock = { type: "paragraph", props: {}, inline: [], children: [] };

  test("по порядку, другой блок рвёт цепочку", () => {
    expect(numberedIndexes([n(), n(), n(), p, n(), n()])).toEqual([1, 2, 3, null, 1, 2]);
  });
  test("start — только у первого в цепочке", () => {
    expect(numberedIndexes([n(5), n(), n(40)])).toEqual([5, 6, 7]);
    expect(numberedIndexes([n(0), n()])).toEqual([1, 2]);
  });
});

describe("readerHref", () => {
  test("обычные и относительные адреса — как есть", () => {
    for (const href of [
      "https://example.com/a?b=1",
      "http://example.com",
      "mailto:a@example.com",
      "tel:+70000000000",
      "/kb/base/node",
      "#block-id",
      "example.com/путь",
    ]) {
      expect(readerHref(href)).toBe(href);
    }
  });
  test("опасные схемы — пустой адрес", () => {
    for (const href of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      " javascript:alert(1)",
      "java\nscript:alert(1)",
      "java\tscript:alert(1)",
      "data:text/html,<script>1</script>",
      "vbscript:x",
      "file:///etc/passwd",
      "blob:https://example.com/1",
    ]) {
      expect(readerHref(href)).toBe("");
    }
  });
});

describe("inlineTree", () => {
  test("соседние фрагменты с общим стилем — в одном элементе", () => {
    const tree = inlineTree([
      { type: "text", text: "a", styles: { bold: true } },
      { type: "text", text: "b", styles: { bold: true, italic: true } },
      { type: "text", text: "c" },
    ]);
    expect(tree).toEqual([
      {
        mark: { kind: "bold" },
        children: [
          { type: "text", text: "a" },
          { mark: { kind: "italic" }, children: [{ type: "text", text: "b" }] },
        ],
      },
      { type: "text", text: "c" },
    ]);
  });
  test("ссылка — внутри стилей; цвет default не считается", () => {
    const tree = inlineTree([
      {
        type: "link",
        href: "https://example.com",
        content: [{ type: "text", text: "x", styles: { bold: true, textColor: "default" } }],
      },
    ]);
    expect(tree).toEqual([
      {
        mark: { kind: "bold" },
        children: [
          {
            mark: { kind: "link", href: "https://example.com" },
            children: [{ type: "text", text: "x" }],
          },
        ],
      },
    ]);
  });
  test("пустой текст пропускается, упоминание рвёт стиль", () => {
    const tree = inlineTree([
      { type: "text", text: "", styles: { bold: true } },
      { type: "text", text: "a", styles: { code: true } },
      { type: "mention", props: { userId: "u", name: "Имя" } },
      { type: "text", text: "b", styles: { code: true } },
    ]);
    expect(tree).toHaveLength(3);
    expect(tree[1]).toEqual({ type: "mention", props: { userId: "u", name: "Имя" } });
  });
});

test("needsTrailingBreak: пусто или перенос в конце", () => {
  expect(needsTrailingBreak([])).toBe(true);
  expect(needsTrailingBreak([{ type: "text", text: "" }])).toBe(true);
  expect(needsTrailingBreak([{ type: "text", text: "a\n" }])).toBe(true);
  expect(needsTrailingBreak([{ type: "text", text: "a" }])).toBe(false);
  expect(needsTrailingBreak([{ type: "mention", props: { userId: "u", name: "" } }])).toBe(false);
});

describe("tableLayout", () => {
  const cell = (text: string, props: Record<string, unknown> = {}) => ({
    type: "tableCell",
    props,
    content: [{ type: "text", text, styles: {} }],
  });

  test("объединение, заголовки, цвета, ширины", () => {
    const t = tableLayout({
      type: "tableContent",
      columnWidths: [100, null, 200],
      headerRows: 1,
      headerCols: 1,
      rows: [
        { cells: [cell("a", { colspan: 2 }), cell("b")] },
        {
          cells: [
            cell("c", { rowspan: 2, backgroundColor: "red", textAlignment: "center" }),
            cell("d", { textColor: "default" }),
            cell("e"),
          ],
        },
      ],
    });
    expect(t.cols).toEqual([100, null, 200]);
    expect(t.size).toEqual({ minWidth: 420 });
    expect(t.rows[0][0]).toMatchObject({ header: true, colspan: 2, colwidth: [100, null] });
    expect(t.rows[1][0]).toMatchObject({
      header: true,
      rowspan: 2,
      backgroundColor: "red",
      textAlignment: "center",
    });
    expect(t.rows[1][1]).toMatchObject({ header: false, textColor: null, colwidth: null });
    expect(t.rows[1][2].colwidth).toEqual([200]);
  });

  test("строка под ячейкой, объединённой по вертикали, начинается со следующей колонки", () => {
    const t = tableLayout({
      columnWidths: [160, null, 120],
      rows: [
        { cells: [cell("a", { rowspan: 2 }), cell("b"), cell("c")] },
        { cells: [cell("d"), cell("e")] },
        { cells: [cell("f"), cell("g"), cell("h")] },
      ],
    });
    expect(t.rows[1].map((c) => c.colwidth)).toEqual([null, [120]]);
    expect(t.rows[2].map((c) => c.colwidth)).toEqual([[160], null, [120]]);
  });

  test("все ширины заданы — width; старый вид ячейки (массив) принимается", () => {
    const t = tableLayout({
      columnWidths: [150, 150],
      rows: [{ cells: [[{ type: "text", text: "a" }], "b"] }],
    });
    expect(t.size).toEqual({ width: 300 });
    expect(t.rows[0][1].content).toEqual([{ type: "text", text: "b" }]);
  });

  test("не таблица — исключение", () => {
    expect(() => tableLayout(null)).toThrow();
    expect(() => tableLayout({ rows: [{}] })).toThrow();
  });
});

test("parseGalleryImages", () => {
  expect(parseGalleryImages('[{"url":"kbfile:a","name":"A"},{"x":1},{"url":"b"}]')).toEqual([
    { url: "kbfile:a", name: "A" },
    { url: "b", name: "" },
  ]);
  expect(parseGalleryImages("не json")).toEqual([]);
  expect(parseGalleryImages(undefined)).toEqual([]);
});

describe("readerDocumentLoose — последняя страховка", () => {
  test("незнакомый блок — абзац с его текстом, вложенное остаётся", () => {
    const out = readerDocumentLoose([
      {
        id: "x",
        type: "выдуманный",
        props: { a: 1 },
        content: [
          { type: "text", text: "Текст", styles: { sup: true, bold: true } },
          { type: "formula", content: "E=mc2" },
        ],
        children: [{ id: "c", type: "heading", props: { level: 9 }, content: "Вложенный" }],
      },
      "строка",
      { type: "toggleListItem", content: 5 },
      { id: "t", type: "table", content: "не таблица" },
      { id: "i", type: "image", props: { url: "kbfile:a" } },
    ]);
    expect(out[0]).toMatchObject({ id: "x", type: "paragraph", props: {} });
    expect(out[0].inline).toEqual([
      { type: "text", text: "Текст", styles: { sup: true, bold: true } },
      { type: "text", text: "E=mc2" },
    ]);
    expect(out[0].children[0]).toMatchObject({ id: "c", type: "heading", props: { level: 1 } });
    expect(out[1]).toMatchObject({ type: "paragraph", inline: [{ type: "text", text: "строка" }] });
    expect(out[2].type).toBe("toggleListItem");
    expect(out[2].id).toMatch(/^reader-\d+$/);
    expect(out[3].type).toBe("paragraph");
    expect(out[4]).toMatchObject({ type: "image", props: { url: "kbfile:a" } });
    expect(readerDocumentLoose("x")).toEqual([]);
  });
});
