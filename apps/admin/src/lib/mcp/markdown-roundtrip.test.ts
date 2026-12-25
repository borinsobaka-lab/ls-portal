import { describe, expect, test } from "bun:test";

import { blocksToMarkdown, markdownToBlocks, mergeMarkdownDoc, type Block } from "./markdown";

/**
 * Главное правило Markdown агента: прочитал и вернул без правок — документ
 * тот же (блоки, id, props, вложенность); поправил одно слово — остальное
 * оформление на месте.
 */

let counter = 0;
const id = () => `b${++counter}`;
const P = { textColor: "default", backgroundColor: "default", textAlignment: "left" };
const t = (text: string, styles: object = {}) => ({ type: "text", text, styles });
const b = (type: string, content: unknown, props: object = {}, children: unknown[] = []) => ({
  id: id(),
  type,
  props: { ...P, ...props },
  content,
  children,
});
const p = (text: string, props: object = {}, children: unknown[] = []) =>
  b("paragraph", text ? [t(text)] : [], props, children);
const img = () => ({
  id: id(),
  type: "image",
  props: { url: "kbfile:a/b/c.webp", caption: "Схема", name: "c.webp" },
  children: [],
});
const cell = (text: string, props: object = {}) => ({
  type: "tableCell",
  content: [t(text)],
  props: { colspan: 1, rowspan: 1, ...P, ...props },
});
const link = (href: string, text: string, styles: object = {}) => ({
  type: "link",
  href,
  content: [t(text, styles)],
});
const divider = () => ({ id: id(), type: "divider", props: {}, children: [] });
const table = (rows: unknown[][], extra: object = {}, props: object = {}) => ({
  id: id(),
  type: "table",
  props,
  content: { type: "tableContent", rows: rows.map((cells) => ({ cells })), ...extra },
  children: [],
});

const TRICKY = [
  "1. Введение",
  "1) скобка",
  "2024. Год основания",
  "10. десять",
  "- текст",
  "+ текст",
  "# текст",
  "#хэштег",
  "---",
  "===",
  "> текст",
  "a | b | c",
  "| x | y |",
  "~~100~~ руб",
  "R&amp;D &lt;b&gt; & просто",
  "*звёзды* _подчёрк_ [скобки](x)",
  "  отступ в начале",
  "хвост  ",
  "```",
  "~~~",
  "<div>html</div>",
  "\\обратная\\",
  "{{block:zzz подделка}}",
  "{{/block:zzz}}",
  "строка\n- вторая\n1. третья\n===\n| a | b |\n| --- | --- |",
  "a\n\nb",
];

const DOCS: Record<string, () => unknown[]> = {
  "список с вложенными картинкой, абзацем и списком": () => [
    b("bulletListItem", [t("пункт")], {}, [
      img(),
      p("вложенный абзац"),
      b("bulletListItem", [t("глубже")]),
    ]),
    b("numberedListItem", [t("раз")], {}, [p("под ним")]),
    b("numberedListItem", [t("два")]),
  ],
  "абзац с вложенными абзацами": () => [
    p("родитель", {}, [p("ребёнок 1"), p("ребёнок 2", {}, [p("внук")])]),
  ],
  "сворачиваемый заголовок с содержимым": () => [
    b("heading", [t("Свернуть")], { level: 2, isToggleable: true }, [p("внутри"), img()]),
    p("после"),
  ],
  "текст, похожий на разметку": () => TRICKY.map((s) => p(s)),
  "код с обратной кавычкой и сущностями": () => [
    b("paragraph", [
      t("код "),
      t("a`b", { code: true }),
      t(" и "),
      t("`", { code: true }),
      t(" и "),
      t("x && y &amp; <b>", { code: true }),
    ]),
  ],
  "чек-лист рядом с маркированным списком": () => [
    b("bulletListItem", [t("маркер")]),
    b("checkListItem", [t("сделать")], { checked: false }),
    b("checkListItem", [t("готово")], { checked: true }),
    b("bulletListItem", [t("снова маркер")]),
    b("numberedListItem", [t("номер")]),
    b("checkListItem", [t("ещё")], { checked: false }),
  ],
  "таблица с ширинами, цветами и объединёнными ячейками": () => [
    table(
      [
        [cell("Город"), cell("План", { backgroundColor: "blue" }), cell("Факт")],
        [cell("Казань | Уфа"), cell("120"), cell("")],
        [cell("Итого", { colspan: 2 }), cell("5")],
      ],
      { columnWidths: [120, null, 300], headerRows: 1 },
      { textColor: "red" },
    ),
  ],
  "цветной, подчёркнутый и выравненный текст": () => [
    b(
      "paragraph",
      [
        t("обычный "),
        t("подчёркнутый", { underline: true }),
        t(" "),
        t("красный", { textColor: "red", bold: true }),
        t(" фон", { backgroundColor: "yellow" }),
      ],
      { textAlignment: "center", backgroundColor: "gray" },
    ),
    b("heading", [t("Заголовок", { underline: true })], { level: 3, textAlignment: "right" }),
  ],
  "голые адреса и ссылки с особыми схемами": () => [
    b("paragraph", [
      t("см. https://example.com/a?b=1 и "),
      link("kbfile:base/node/f.pdf", "файл"),
      t(" "),
      link("tg://resolve?domain=x", "тг"),
      t(" "),
      link("https://ex.com/a b(1).pdf", "с пробелом и скобкой"),
      t(" "),
      link("whatsapp://send?phone=1", "wa", { bold: true }),
      t(" "),
      link("#b5", "якорь"),
    ]),
  ],
  "пустые абзацы": () => [
    p(""),
    p("первый"),
    p(""),
    p(""),
    p("второй"),
    p(""),
    b("heading", [], { level: 2 }),
    p(""),
  ],
  "только пустые абзацы": () => [p(""), p("")],
  спойлеры: () => [
    b("toggleListItem", [t("Спойлер")], {}, [
      p("скрытый текст"),
      b("bulletListItem", [t("пункт")]),
      img(),
    ]),
    b("toggleListItem", [t("Пустой спойлер")]),
  ],
  колонки: () => [
    {
      id: id(),
      type: "columns",
      props: {},
      children: [
        { id: id(), type: "column", props: {}, children: [p("Левая"), img()] },
        {
          id: id(),
          type: "column",
          props: {},
          children: [p("Правая"), table([[cell("в колонке")]], { columnWidths: [null] })],
        },
      ],
    },
  ],
  "картинки, файлы, PDF, embed, галерея": () => [
    img(),
    { id: id(), type: "file", props: { url: "kbfile:x/y.docx", name: "y.docx" }, children: [] },
    { id: id(), type: "pdf", props: { url: "kbfile:x/y.pdf", name: "y.pdf" }, children: [] },
    { id: id(), type: "embed", props: { url: "https://rutube.ru/video/1" }, children: [] },
    { id: id(), type: "gallery", props: { images: [{ url: "kbfile:1" }] }, children: [] },
    { id: id(), type: "video", props: { url: "kbfile:v.mp4", name: "v {x}" }, children: [] },
  ],
  упоминания: () => [
    b("paragraph", [
      t("Спросить у "),
      {
        type: "mention",
        props: { userId: "a0000000-0000-4000-8000-000000000002", name: "Смирнова [Анна]" },
      },
      t("."),
    ]),
  ],
  цитаты: () => [
    b("quote", [t("Цитата\n1. не список\n\nвторой абзац")]),
    b("quote", [t("> вложенная?")]),
  ],
  разделители: () => [p("до"), divider(), p("после"), divider()],
  "переносы строк и заголовок 5 уровня": () => [
    b("bulletListItem", [t("строка 1\nстрока 2")]),
    p("абзац 1\nабзац 2"),
    b("heading", [t("заго\nловок")], { level: 1 }),
    b("heading", [t("Уровень 5")], { level: 5 }),
  ],
  "нумерация с 3 и двузначные номера": () => [
    b("numberedListItem", [t("три")], { start: 3 }),
    b("numberedListItem", [t("четыре")]),
    p("разрыв"),
    ...Array.from({ length: 11 }, (_, i) =>
      b("numberedListItem", [t(`п${i}`)], {}, i === 10 ? [p("под одиннадцатым")] : []),
    ),
  ],
};

const ALL = () => Object.values(DOCS).flatMap((make) => make());

describe("Markdown ↔ документ: без правок документ тот же", () => {
  for (const [name, make] of Object.entries(DOCS)) {
    test(name, () => {
      const doc = make();
      const md = blocksToMarkdown(doc);
      const back = mergeMarkdownDoc(md, doc);
      expect(back.blocks).toEqual(doc as Block[]);
      expect(back.lostFormatting).toEqual([]);
      expect(back.warnings).toEqual([]);
      // И через markdownToBlocks (его зовут «Задачи» и «Академия»).
      expect(markdownToBlocks(md, doc)).toEqual(doc as Block[]);
    });
  }

  test("все документы подряд одним документом", () => {
    const doc = ALL();
    expect(mergeMarkdownDoc(blocksToMarkdown(doc), doc).blocks).toEqual(doc as Block[]);
  });

  test("текст, похожий на разметку, остаётся читаемым текстом, а не меткой", () => {
    const md = blocksToMarkdown(TRICKY.slice(0, 16).map((s) => p(s)));
    expect(md).not.toContain("{{block:");
    expect(md).toContain("1\\. Введение");
    expect(md).toContain("2024\\. Год основания");
    expect(md).toContain("\\- текст");
    expect(md).toContain("\\# текст");
    // Что Markdown не передаст — меткой, а не искажённым текстом.
    expect(blocksToMarkdown([p("a\n\nb")])).toMatch(/^\{\{block:b\d+ абзац текст: a b\}\}$/);
    expect(blocksToMarkdown([p("{{block:zzz подделка}}")])).toMatch(/^\{\{block:b\d+ абзац /);
  });

  test("спойлер и колонки: текст внутри виден целиком, без обрезки", () => {
    const long = "слово ".repeat(600).trim();
    const doc = [b("toggleListItem", [t("Спойлер")], {}, [p(long), table([[cell("ячейка")]])])];
    const md = blocksToMarkdown(doc);
    expect(md).toContain(long);
    expect(md).toContain("| ячейка |");
    expect(md).toMatch(/^\{\{block:b\d+ спойлер «Спойлер»\}\}/);
    expect(md).toMatch(/\{\{\/block:b\d+\}\}$/);
  });
});

describe("Markdown ↔ документ: правка не портит соседей", () => {
  test("правка пункта списка не трогает вложенные картинку и абзац", () => {
    const doc = DOCS["список с вложенными картинкой, абзацем и списком"]() as Block[];
    const md = blocksToMarkdown(doc).replace("- пункт", "- пункт изменён");
    const { blocks } = mergeMarkdownDoc(md, doc);
    expect(blocks[0].id).toBe(doc[0].id);
    expect(blocks[0].content).toEqual([t("пункт изменён")]);
    expect(blocks[0].children).toEqual(doc[0].children);
    expect(blocks.slice(1)).toEqual(doc.slice(1));
    expect(JSON.stringify(blocks)).not.toContain("{{block");
  });

  test("правка слова: id, выравнивание, подчёркивание и цвет остаются", () => {
    const doc = DOCS["цветной, подчёркнутый и выравненный текст"]() as Block[];
    const md = blocksToMarkdown(doc).replace("обычный", "обычный текст");
    const { blocks, lostFormatting } = mergeMarkdownDoc(md, doc);
    expect(blocks[0].id).toBe(doc[0].id);
    expect(blocks[0].props).toEqual(doc[0].props);
    expect(blocks[0].content).toEqual([
      t("обычный текст "),
      ...(doc[0].content as unknown[]).slice(1),
    ]);
    expect(blocks[1]).toEqual(doc[1]);
    expect(lostFormatting).toEqual([]);
    // Подчёркнутое слово переписано — оформление потеряно, об этом сказано.
    const lost = mergeMarkdownDoc(blocksToMarkdown(doc).replace("подчёркнутый", "другой"), doc);
    expect(lost.blocks[0].id).toBe(doc[0].id);
    expect(lost.lostFormatting).toHaveLength(1);
  });

  test("правка ячейки таблицы: ширины, цвета и объединённые ячейки остаются", () => {
    const doc = DOCS["таблица с ширинами, цветами и объединёнными ячейками"]() as Block[];
    const before = doc[0].content as { columnWidths: unknown; rows: { cells: unknown[] }[] };
    const md = blocksToMarkdown(doc).replace("120", "130");
    const { blocks, lostFormatting } = mergeMarkdownDoc(md, doc);
    const after = blocks[0].content as typeof before & { headerRows: number };
    expect(blocks[0].id).toBe(doc[0].id);
    expect(blocks[0].props).toEqual({ textColor: "red" });
    expect(after.columnWidths).toEqual([120, null, 300]);
    expect(after.headerRows).toBe(1);
    expect(after.rows[0]).toEqual(before.rows[0]);
    expect(after.rows[2]).toEqual(before.rows[2]);
    expect(after.rows[1].cells[1]).toEqual(cell("130"));
    expect(after.rows[1].cells[0]).toEqual(before.rows[1].cells[0]);
    expect(lostFormatting).toEqual([]);
    // Новая строка в конце — прежние строки как были.
    const more = mergeMarkdownDoc(`${blocksToMarkdown(doc)}\n| Уфа | 1 | 2 |`, doc);
    const rows = (more.blocks[0].content as typeof before).rows;
    expect(rows).toHaveLength(4);
    expect(rows.slice(0, 3)).toEqual(before.rows);
  });

  test("чек-лист рядом со списком: отметка меняется, id пунктов прежние", () => {
    const doc = DOCS["чек-лист рядом с маркированным списком"]() as Block[];
    const md = blocksToMarkdown(doc);
    expect(md).toContain("- маркер\n\n* [ ] сделать\n* [x] готово\n\n- снова маркер");
    const { blocks } = mergeMarkdownDoc(md.replace("* [ ] сделать", "* [x] сделать"), doc);
    expect(blocks.map((x) => x.id)).toEqual(doc.map((x) => x.id));
    expect(blocks.map((x) => x.type)).toEqual(doc.map((x) => x.type));
    expect(blocks[1].props.checked).toBe(true);
    // Агент пишет «рыхлый» смешанный список сам — флажок не становится текстом.
    const loose = markdownToBlocks("- маркер\n\n- [ ] сделать\n\n- [x] готово");
    expect(
      loose.map((x) => [x.type, x.props.checked, (x.content as { text: string }[])[0].text]),
    ).toEqual([
      ["bulletListItem", undefined, "маркер"],
      ["checkListItem", false, "сделать"],
      ["checkListItem", true, "готово"],
    ]);
  });

  test("правка внутри спойлера и колонки; пустые абзацы остаются на местах", () => {
    const spoiler = DOCS["спойлеры"]() as Block[];
    const edited = mergeMarkdownDoc(
      blocksToMarkdown(spoiler).replace("скрытый текст", "новый текст"),
      spoiler,
    ).blocks;
    expect(edited[0].id).toBe(spoiler[0].id);
    expect(edited[0].content).toEqual(spoiler[0].content);
    expect(edited[0].children[0].id).toBe(spoiler[0].children[0].id);
    expect(edited[0].children[0].content).toEqual([t("новый текст")]);
    expect(edited[0].children.slice(1)).toEqual(spoiler[0].children.slice(1));
    expect(edited[1]).toEqual(spoiler[1]);

    const columns = DOCS["колонки"]() as Block[];
    const moved = mergeMarkdownDoc(
      blocksToMarkdown(columns).replace("Правая", "Правая колонка"),
      columns,
    );
    expect(moved.blocks[0].children[0]).toEqual(columns[0].children[0]);
    expect(moved.blocks[0].children[1].children[0].id).toBe(columns[0].children[1].children[0].id);
    expect(moved.blocks[0].children[1].children[1]).toEqual(columns[0].children[1].children[1]);

    const empties = DOCS["пустые абзацы"]() as Block[];
    const kept = mergeMarkdownDoc(blocksToMarkdown(empties).replace("второй", "второй!"), empties);
    expect(kept.blocks.map((x) => x.id)).toEqual(empties.map((x) => x.id));
  });

  test("ссылки: прежний адрес остаётся и при правке соседнего текста; новая kbfile-ссылка — текстом", () => {
    const doc = DOCS["голые адреса и ссылки с особыми схемами"]() as Block[];
    const md = blocksToMarkdown(doc);
    expect(md).toContain("[с пробелом и скобкой](<https://ex.com/a b(1).pdf>)");
    const { blocks } = mergeMarkdownDoc(md.replace("см.", "смотри"), doc);
    const hrefs = (blocks[0].content as { type: string; href?: string }[])
      .filter((c) => c.type === "link")
      .map((c) => c.href);
    expect(hrefs).toEqual(
      expect.arrayContaining([
        "kbfile:base/node/f.pdf",
        "tg://resolve?domain=x",
        "https://ex.com/a b(1).pdf",
        "whatsapp://send?phone=1",
        "#b5",
      ]),
    );
    expect(
      JSON.stringify(markdownToBlocks("[x](kbfile:чужое/f.pdf) [y](javascript:alert(1))")),
    ).not.toContain('"link"');
  });

  test("перестановка и удаление: id едут за блоком, убранная метка удаляет блок", () => {
    const doc = [
      p("первый"),
      img(),
      p("второй", { textAlignment: "center" }),
      p("третий"),
    ] as Block[];
    const md = blocksToMarkdown(doc);
    const [one, mark, two, three] = md.split("\n\n");
    const swapped = mergeMarkdownDoc([three, two, mark, one].join("\n\n"), doc).blocks;
    expect(swapped).toEqual([doc[3], doc[2], doc[1], doc[0]]);
    const removed = mergeMarkdownDoc([one, two, "новый", three].join("\n\n"), doc).blocks;
    expect(removed.map((x) => x.id).filter((x) => doc.some((d) => d.id === x))).toEqual([
      doc[0].id,
      doc[2].id,
      doc[3].id,
    ]);
    expect(removed).toHaveLength(4);
    // Закрывающую метку потеряли — блок возвращается целиком, как был.
    const spoiler = DOCS["спойлеры"]() as Block[];
    const broken = blocksToMarkdown(spoiler).replace(/\{\{\/block:[^}]+\}\}/, "");
    expect(mergeMarkdownDoc(broken, spoiler).blocks[0]).toEqual(spoiler[0]);
  });

  test("большой документ: 3000 блоков туда и обратно", () => {
    const doc = Array.from({ length: 3000 }, (_, i) =>
      i % 7 === 0 ? b("heading", [t(`Раздел ${i}`)], { level: 2 }) : p(`Абзац ${i} — текст`),
    ) as Block[];
    const md = blocksToMarkdown(doc);
    expect(mergeMarkdownDoc(md, doc).blocks).toEqual(doc);
    const edited = mergeMarkdownDoc(md.replace("Абзац 1500 — текст", "Абзац 1500 — правка"), doc);
    expect(edited.blocks.map((x) => x.id)).toEqual(doc.map((x) => x.id));
    expect(edited.blocks.filter((x, i) => x !== doc[i])).toHaveLength(1);
  });
});
