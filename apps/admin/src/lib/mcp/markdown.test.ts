import { describe, expect, test } from "bun:test";

import { readerProblem } from "@/lib/kb/reader-doc";
import { docText } from "@/lib/chats/content";

import {
  blocksToMarkdown,
  blocksToText,
  chatDocToMarkdown,
  markdownToBlocks,
  markdownToChatDoc,
} from "./markdown";

const ANNA = "a0000000-0000-4000-8000-000000000002";

const SAMPLE = `# Регламент открытия

Абзац с **жирным**, *курсивом*, ~~зачёркнутым~~ и \`кодом\`. Ссылка: [портал](https://portal.example.com/kb).

## Шаги

1. Первый
2. Второй
   - вложенный пункт
3. Третий

- [ ] не сделано
- [x] сделано

> Цитата
> на две строки

| Город | План |
| --- | --- |
| Казань | 120 |

---

Спросить у [@Смирнова Анна](mention:${ANNA}).`;

describe("Markdown → документ BlockNote", () => {
  test("блоки, стили, списки, таблица — в виде, который показывает портал", () => {
    const blocks = markdownToBlocks(SAMPLE);
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "paragraph",
      "heading",
      "numberedListItem",
      "numberedListItem",
      "numberedListItem",
      "checkListItem",
      "checkListItem",
      "quote",
      "table",
      "divider",
      "paragraph",
    ]);
    expect(blocks[0].props.level).toBe(1);
    expect(blocks[4].children.map((c) => c.type)).toEqual(["bulletListItem"]);
    expect(blocks[6].props.checked).toBe(false);
    expect(blocks[7].props.checked).toBe(true);
    const styled = blocks[1].content as {
      type: string;
      text?: string;
      styles?: object;
      href?: string;
    }[];
    expect(styled.find((c) => c.text === "жирным")?.styles).toEqual({ bold: true });
    expect(styled.find((c) => c.text === "кодом")?.styles).toEqual({ code: true });
    expect(styled.find((c) => c.type === "link")?.href).toBe("https://portal.example.com/kb");
    const last = blocks[11].content as { type: string; props?: { userId: string; name: string } }[];
    expect(last.find((c) => c.type === "mention")?.props).toEqual({
      userId: ANNA,
      name: "Смирнова Анна",
    });
    // Лёгкий показ портала такой документ знает целиком.
    expect(readerProblem(blocks)).toBeNull();
    expect(new Set(blocks.map((b) => b.id)).size).toBe(blocks.length);
  });

  test("туда и обратно текст не меняется", () => {
    const once = blocksToMarkdown(markdownToBlocks(SAMPLE));
    const twice = blocksToMarkdown(markdownToBlocks(once));
    expect(twice).toBe(once);
    expect(once).toContain("# Регламент открытия");
    expect(once).toContain("**жирным**");
    expect(once).toContain("1. Первый\n2. Второй\n   - вложенный пункт\n3. Третий");
    expect(once).toContain("- [ ] не сделано\n- [x] сделано");
    expect(once).toContain("| Казань | 120 |");
    expect(once).toContain(`[@Смирнова Анна](mention:${ANNA})`);
  });

  test("опасные ссылки и HTML становятся текстом", () => {
    const blocks = markdownToBlocks(
      "[жми](javascript:alert(1)) <script>x</script>\n\n<div onclick=x>блок</div>",
    );
    const text = JSON.stringify(blocks);
    expect(text).not.toContain('"type":"link"');
    expect(blocksToText(blocks)).toContain("жми");
    expect(readerProblem(blocks)).toBeNull();
  });

  test("блоки без Markdown: метка возвращает блок, убранная метка — удаляет", () => {
    const image = {
      id: "img-1",
      type: "image",
      props: { url: "kbfile:base/node/a.webp", caption: "Схема зала", name: "a.webp" },
      children: [],
    };
    const columns = {
      id: "col-1",
      type: "columns",
      props: {},
      children: [
        {
          id: "c1",
          type: "column",
          props: {},
          children: [
            {
              id: "p1",
              type: "paragraph",
              props: {},
              content: [{ type: "text", text: "Левая", styles: {} }],
              children: [],
            },
          ],
        },
      ],
    };
    const heading = {
      id: "h-1",
      type: "heading",
      props: { level: 2 },
      content: [{ type: "text", text: "Раздел", styles: {} }],
      children: [],
    };
    const doc = [heading, image, columns];
    const md = blocksToMarkdown(doc);
    expect(md).toContain("## Раздел");
    expect(md).toContain("{{block:img-1 картинка «a.webp, Схема зала»}}");
    // Колонки — парой меток, текст внутри виден и правится.
    expect(md).toContain(
      "{{block:col-1 колонки}}\n\n{{block:c1 колонка}}\n\nЛевая\n\n{{/block:c1}}\n\n{{/block:col-1}}",
    );

    const edited = md.replace("## Раздел", "## Раздел\n\nНовый абзац.");
    const next = markdownToBlocks(edited, doc);
    expect(next.map((b) => b.type)).toEqual(["heading", "paragraph", "image", "columns"]);
    // Заголовок с тем же текстом сохранил id (ссылки на раздел живы), блоки вернулись как были.
    expect(next[0].id).toBe("h-1");
    expect(next[2]).toEqual(image);
    expect(next[3]).toEqual(columns);

    const removed = markdownToBlocks(md.replace(/\{\{block:img-1[^}]*\}\}/, ""), doc);
    expect(removed.map((b) => b.type)).toEqual(["heading", "columns"]);
    // Выдуманная метка и повтор метки блока не создают.
    const fake = markdownToBlocks("{{block:nope x}}\n\n{{block:img-1}}\n\n{{block:img-1}}", doc);
    expect(fake.map((b) => b.id)).toEqual(["img-1"]);
  });
});

describe("Markdown ↔ сообщение чата", () => {
  test("абзацы, списки, стили, упоминание; чистый текст — как считает портал", () => {
    const { doc, text, mentions, mentionAll } = markdownToChatDoc(
      `Коллеги, **важно**:\n\n- раз\n- два\n\n[@Смирнова Анна](mention:${ANNA}), посмотрите [отчёт](https://example.com/r).\nВторая строка`,
    );
    expect(doc.content?.map((n) => n.type)).toEqual(["paragraph", "bulletList", "paragraph"]);
    expect(mentions).toEqual([ANNA]);
    expect(mentionAll).toBe(false);
    expect(text).toBe(docText(doc));
    expect(text).toBe(
      "Коллеги, важно:\n• раз\n• два\n@Смирнова Анна, посмотрите отчёт.\nВторая строка",
    );
    const bold = doc.content?.[0].content?.find((n) => n.text === "важно");
    expect(bold?.marks).toEqual([{ type: "bold" }]);
    const link = doc.content?.[2].content?.find((n) => n.text === "отчёт");
    expect(link?.marks).toEqual([{ type: "link", attrs: { href: "https://example.com/r" } }]);
    expect(doc.content?.[2].content?.some((n) => n.type === "hardBreak")).toBe(true);

    const md = chatDocToMarkdown(doc);
    expect(md).toContain("**важно**");
    expect(md).toContain(`[@Смирнова Анна](mention:${ANNA})`);
    expect(md).toContain("[отчёт](https://example.com/r)");
    expect(markdownToChatDoc(md).text).toBe(text);
  });

  test("простой текст и «упомянуть всех»", () => {
    const plain = markdownToChatDoc("Привет!");
    expect(plain.doc).toEqual({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Привет!" }] }],
    });
    expect(markdownToChatDoc("[@все](mention:all) сбор в 10:00").mentionAll).toBe(true);
    expect(markdownToChatDoc("").doc.content).toEqual([{ type: "paragraph", content: [] }]);
  });
});
