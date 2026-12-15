import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ReaderBlocks } from "./kb-reader-blocks";
import { readerDocument, readerDocumentLoose } from "@/lib/kb/reader-doc";

function html(doc: unknown, ownChecks?: string[]): string {
  const res = readerDocument(doc);
  if (!res.ok) throw new Error(res.problem);
  return renderToStaticMarkup(
    <ReaderBlocks
      blocks={res.blocks}
      parts={
        ownChecks
          ? {
              mention: (id, name) => <b data-u={id}>{name}</b>,
              media: (b) => <i data-media={b.type} />,
              ownChecks: new Set(ownChecks),
            }
          : undefined
      }
    />,
  );
}
const text = (t: string, styles: Record<string, unknown> = {}) => ({
  type: "text",
  text: t,
  styles,
});
const count = (s: string, sub: string) => s.split(sub).length - 1;

describe("лёгкий показ: разметка", () => {
  test("абзац: обёртки и классы редактора, якорь data-id", () => {
    const out = html([{ id: "p1", type: "paragraph", props: {}, content: [text("Привет")] }]);
    expect(out).toBe(
      '<div class="bn-block-group" data-node-type="blockGroup">' +
        '<div class="bn-block-outer" data-node-type="blockOuter" data-id="p1">' +
        '<div class="bn-block" data-node-type="blockContainer" data-id="p1">' +
        '<div class="bn-block-content" data-content-type="paragraph">' +
        '<p class="bn-inline-content">Привет</p></div></div></div></div>',
    );
  });

  test("заголовки: тег по уровню, id — якорь оглавления, цвета и выравнивание", () => {
    const out = html([
      { id: "h1", type: "heading", props: { level: 1 }, content: [text("A")] },
      {
        id: "h3",
        type: "heading",
        props: { level: 3, textColor: "red", backgroundColor: "blue", textAlignment: "center" },
        content: [text("B")],
      },
    ]);
    expect(out).toContain('<h1 class="bn-inline-content">A</h1>');
    expect(out).toContain('<h3 class="bn-inline-content">B</h3>');
    expect(out).toContain('data-id="h3" data-text-color="red" data-background-color="blue"');
    expect(out).toContain('data-text-alignment="center" data-level="3"');
    expect(out).not.toContain('data-level="1"');
  });

  test("нумерация: по порядку, start, вложенный список считается заново", () => {
    const item = (id: string, children: unknown[] = [], props = {}) => ({
      id,
      type: "numberedListItem",
      props,
      content: [text(id)],
      children,
    });
    const out = html([
      item("a", [], { start: 3 }),
      item("b", [item("b1"), item("b2", [item("b2x")])]),
      item("c"),
      { id: "p", type: "paragraph", content: [] },
      item("d"),
    ]);
    const indexes = [
      ...out.matchAll(/data-index="(\d+)"[^>]*><p class="bn-inline-content">(\w+)/g),
    ].map((m) => `${m[2]}=${m[1]}`);
    expect(indexes).toEqual(["a=3", "b=4", "b1=1", "b2=2", "b2x=1", "c=5", "d=1"]);
  });

  test("вложенность: дети — в группе внутри блока родителя, три уровня", () => {
    const li = (id: string, children: unknown[] = []) => ({
      id,
      type: "bulletListItem",
      content: [text(id)],
      children,
    });
    const out = html([li("l1", [li("l2", [li("l3")])])]);
    expect(count(out, 'class="bn-block-group"')).toBe(3);
    expect(out).toMatch(
      /data-id="l1">.*<p class="bn-inline-content">l1<\/p><\/div><div class="bn-block-group"[^>]*><div class="bn-block-outer"[^>]*data-id="l2"/,
    );
    expect(out.indexOf('data-id="l2"')).toBeLessThan(out.indexOf('data-id="l3"'));
  });

  test("пустой абзац и перенос строки", () => {
    const out = html([
      { id: "e", type: "paragraph", content: [] },
      { id: "n", type: "paragraph", content: [text("a\nb")] },
    ]);
    expect(out).toContain(
      '<p class="bn-inline-content"><br class="ProseMirror-trailingBreak"/></p>',
    );
    expect(out).toContain('<p class="bn-inline-content">a<br/>b</p>');
  });

  test("строчные стили: порядок вложения редактора", () => {
    const out = html([
      {
        id: "p",
        type: "paragraph",
        content: [
          text("x", {
            bold: true,
            italic: true,
            underline: true,
            strike: true,
            textColor: "red",
            backgroundColor: "yellow",
          }),
          text("код", { code: true }),
        ],
      },
    ]);
    expect(out).toContain(
      '<strong><em><u><s><span data-style-type="textColor" data-value="red" data-editable="">' +
        '<span data-style-type="backgroundColor" data-value="yellow" data-editable="">x</span></span></s></u></em></strong>' +
        "<code>код</code>",
    );
  });

  test("ссылки: безопасный href, новая вкладка", () => {
    const link = (href: string) => ({ type: "link", href, content: [text("т")] });
    const out = html([
      {
        id: "p",
        type: "paragraph",
        content: [
          link("https://example.com/a"),
          link("javascript:alert(1)"),
          link("/kb/b/n"),
          link("#h1"),
          link("data:text/html,x"),
        ],
      },
    ]);
    expect(out).toContain(
      '<a href="https://example.com/a" target="_blank" rel="noopener noreferrer nofollow" data-inline-content-type="link">т</a>',
    );
    expect(out).toContain('href="/kb/b/n"');
    expect(out).toContain('href="#h1"');
    expect(count(out, 'href=""')).toBe(2);
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("data:text");
  });

  test("текст экранируется — разметка из документа не исполняется", () => {
    const out = html([{ id: "p", type: "paragraph", content: [text("<img src=x onerror=1>")] }]);
    expect(out).toContain("&lt;img src=x onerror=1&gt;");
  });

  test("чек-лист: отметка автора и своя отметка читателя", () => {
    const doc = [
      { id: "c1", type: "checkListItem", props: { checked: true }, content: [text("а")] },
      { id: "c2", type: "checkListItem", props: {}, content: [text("б")] },
    ];
    const plain = html(doc);
    expect(plain).toContain('data-content-type="checkListItem" data-checked="true"');
    expect(plain).not.toContain("data-own-checked");
    expect(count(plain, '<input type="checkbox"')).toBe(2);
    const own = html(doc, ["c2"]);
    expect(own).toMatch(
      /data-own-checked="true"><div contentEditable="false"><input[^>]*><\/div><p class="bn-inline-content">б/,
    );
    expect(count(own, "data-own-checked")).toBe(1);
  });

  test("спойлер и сворачиваемый заголовок: кнопка, вложенное остаётся в разметке", () => {
    const out = html([
      {
        id: "s",
        type: "toggleListItem",
        content: [text("Спойлер")],
        children: [{ id: "in", type: "heading", props: { level: 2 }, content: [text("Внутри")] }],
      },
      { id: "th", type: "heading", props: { level: 2, isToggleable: true }, content: [text("Св")] },
      { id: "h", type: "heading", props: { level: 2 }, content: [text("Об")] },
    ]);
    expect(count(out, 'class="bn-toggle-button"')).toBe(2);
    expect(out).toContain('aria-expanded="false"');
    expect(out).toMatch(/<div class="bn-toggle-slot">.*Спойлер.*data-id="in".*Внутри/);
    expect(out).toContain('data-is-toggleable="true"');
  });

  test("таблица: объединение, заголовки, ширины", () => {
    const cell = (t: string, props = {}) => ({ type: "tableCell", props, content: [text(t)] });
    const out = html([
      {
        id: "t",
        type: "table",
        content: {
          type: "tableContent",
          columnWidths: [100, 200],
          headerRows: 1,
          rows: [
            { cells: [cell("a", { colspan: 2, backgroundColor: "gray" })] },
            { cells: [cell("b"), cell("")] },
          ],
        },
      },
    ]);
    expect(out).toContain('<table style="--default-cell-min-width:120px;width:300px">');
    expect(out).toContain('<col style="width:100px"/><col style="width:200px"/>');
    expect(out).toContain(
      '<th colSpan="2" rowSpan="1" colwidth="100,200" data-background-color="gray"><p>a</p></th>',
    );
    expect(out).toContain('<td colSpan="1" rowSpan="1" colwidth="100"><p>b</p></td>');
    expect(out).toContain('<p><br class="ProseMirror-trailingBreak"/></p>');
  });

  test("колонки, разделитель, файлы и упоминание — через части", () => {
    const out = html(
      [
        {
          id: "cols",
          type: "columns",
          children: [
            {
              id: "c1",
              type: "column",
              children: [{ id: "p1", type: "paragraph", content: [text("л")] }],
            },
            {
              id: "c2",
              type: "column",
              children: [{ id: "im", type: "image", props: { url: "kbfile:a" } }],
            },
          ],
        },
        { id: "d", type: "divider" },
        { id: "v", type: "video", props: {} },
        { id: "f", type: "file", props: {} },
        {
          id: "m",
          type: "paragraph",
          content: [{ type: "mention", props: { userId: "u1", name: "Анна" } }],
        },
      ],
      [],
    );
    expect(out).toContain("react-renderer node-columns bn-react-node-view-renderer");
    expect(count(out, "node-column ")).toBe(2);
    expect(out).toContain('data-content-type="divider" contentEditable="false"><hr/>');
    expect(out).toContain(
      'data-content-type="image" data-file-block="" contentEditable="false"><i data-media="image">',
    );
    expect(out).toContain('data-content-type="video" data-file-block="true"');
    expect(out).toMatch(
      /data-content-type="file" data-node-view-wrapper=""[^>]*><i data-media="file">/,
    );
    expect(out).toContain(
      'data-inline-content-type="mention" style="white-space:normal"><b data-u="u1">Анна</b>',
    );
  });
});

test("упрощённый показ: незнакомые блоки и стили не роняют разметку", () => {
  const out = renderToStaticMarkup(
    <ReaderBlocks
      blocks={readerDocumentLoose([
        {
          id: "x",
          type: "выдуманный",
          content: [{ type: "text", text: "Текст", styles: { sup: true, bold: true } }],
          children: [{ id: "c", type: "paragraph", content: "Вложенный" }],
        },
      ])}
    />,
  );
  expect(out).toContain('<p class="bn-inline-content"><strong>Текст</strong></p>');
  expect(out).toContain("Вложенный");
});
