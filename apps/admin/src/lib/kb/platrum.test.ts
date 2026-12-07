import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";

import {
  documentMentionsPlatrum,
  documentPlatrumIds,
  platrumIdFromFileName,
  replacePlatrumRefs,
} from "./platrum";
import { readZip } from "./zip-read";

const text = (t: string) => ({ type: "text", text: t, styles: {} });
const para = (id: string, t: string) => ({
  id,
  type: "paragraph",
  props: {},
  content: [text(t)],
  children: [],
});
const ref = (id: string, tail = " =13x13") =>
  `![](https://ladystretchstudio.platrum.ru/file/get?id=${id}#0${tail})`;

let n = 0;
const newId = () => `new${++n}`;

describe("картинки Platrum", () => {
  test("квадратики 13×13 — «☐», и с ошибкой в хвосте", () => {
    const doc = [
      para("a", `${ref("8300cbe3e294ccf591fc0b01e255dd06")}  Травмы за последние 5 лет`),
      para("b", `${ref("fc1fdf3534a6d6615698c4847a1ba034", " =13x130")} Проблемы с позвоночником`),
    ];
    const r = replacePlatrumRefs(doc, { imageUrl: () => undefined, newId });
    expect(r.checkboxes).toBe(2);
    expect(r.images).toBe(0);
    expect(r.missing).toEqual([]);
    expect((r.doc[0] as { content: { text: string }[] }).content[0].text).toBe(
      "☐ Травмы за последние 5 лет",
    );
    expect((r.doc[1] as { content: { text: string }[] }).content[0].text).toBe(
      "☐ Проблемы с позвоночником",
    );
    expect(documentMentionsPlatrum(r.doc)).toBe(false);
  });

  test("картинка из архива — блок «Картинка» на своём месте, абзац делится", () => {
    const doc = [para("a", `Смотрите схему: ${ref("abc", " =800x600")} и дальше текст`)];
    const r = replacePlatrumRefs(doc, {
      imageUrl: (id) => (id === "abc" ? "kbfile:b/n/x.webp" : undefined),
      newId,
    });
    expect(r.images).toBe(1);
    const blocks = r.doc as {
      id: string;
      type: string;
      props: { url?: string };
      content?: { text: string }[];
    }[];
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "image", "paragraph"]);
    expect(blocks[0].id).toBe("a");
    expect(blocks[0].content?.[0].text).toBe("Смотрите схему: ");
    expect(blocks[1].props.url).toBe("kbfile:b/n/x.webp");
    expect(blocks[2].content?.[0].text).toBe("и дальше текст");
  });

  test("абзац из одной картинки — только картинка", () => {
    const r = replacePlatrumRefs([para("a", ref("abc", ""))], {
      imageUrl: () => "kbfile:x",
      newId,
    });
    expect((r.doc as { type: string }[]).map((b) => b.type)).toEqual(["image"]);
  });

  test("без файла и не квадратик — остаётся и попадает в «не перенесено»", () => {
    const doc = [para("a", ref("zzz", " =600x400"))];
    const r = replacePlatrumRefs(doc, { imageUrl: () => undefined, newId });
    expect(r.missing).toEqual(["zzz"]);
    expect(r.doc).toEqual(doc);
    expect(documentMentionsPlatrum(r.doc)).toBe(true);
  });

  test("пункт списка и таблица: квадратик на месте, картинка — после блока, пустые ячейки целы", () => {
    const doc = [
      {
        id: "l",
        type: "bulletListItem",
        props: {},
        content: [text(`${ref("q")} Да ${ref("pic", "")}`)],
        children: [],
      },
      {
        id: "t",
        type: "table",
        props: {},
        content: {
          type: "tableContent",
          rows: [
            {
              cells: [
                { type: "tableCell", props: {}, content: [text(`${ref("q")} Нет`)] },
                { type: "tableCell", props: {}, content: [] },
              ],
            },
          ],
        },
        children: [],
      },
    ];
    const r = replacePlatrumRefs(doc, {
      imageUrl: (id) => (id === "pic" ? "kbfile:p" : undefined),
      newId,
    });
    const blocks = r.doc as { type: string; content: unknown }[];
    expect(blocks.map((b) => b.type)).toEqual(["bulletListItem", "image", "table"]);
    expect((blocks[0].content as { text: string }[])[0].text).toBe("☐ Да ");
    const cells = (blocks[2].content as { rows: { cells: { content: { text: string }[] }[] }[] })
      .rows[0].cells;
    expect(cells[0].content[0].text).toBe("☐ Нет");
    expect(cells[1].content).toEqual([]);
    expect(r.checkboxes).toBe(2);
  });

  test("вложенные блоки тоже", () => {
    const doc = [{ ...para("p", "Раздел"), children: [para("c", `${ref("q")} Пункт`)] }];
    const r = replacePlatrumRefs(doc, { imageUrl: () => undefined, newId });
    expect(r.checkboxes).toBe(1);
    const child = (r.doc[0] as { children: { content: { text: string }[] }[] }).children[0];
    expect(child.content[0].text).toBe("☐ Пункт");
  });

  test("id в документе и имя файла архива", () => {
    const doc = [para("a", `${ref("AbC")} x ${ref("def", " =700x300")}`)];
    expect(documentPlatrumIds(doc)).toEqual([
      { id: "abc", checkbox: true },
      { id: "def", checkbox: false },
    ]);
    expect(platrumIdFromFileName("platrum/01701056994fddc6c3e7791679161372.png")).toBe(
      "01701056994fddc6c3e7791679161372",
    );
    expect(platrumIdFromFileName("manifest.csv")).toBeNull();
  });
});

describe("чтение ZIP", () => {
  /** Архив из одного файла: без сжатия или deflate. */
  function zip(name: string, data: Uint8Array, deflate: boolean): ArrayBuffer {
    const nameBytes = new TextEncoder().encode(name);
    const body = deflate ? new Uint8Array(deflateRawSync(data)) : data;
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, deflate ? 8 : 0, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, deflate ? 8 : 0, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, 0, true);
    central.set(nameBytes, 46);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, central.length, true);
    ev.setUint32(16, local.length + body.length, true);
    const all = new Uint8Array(local.length + body.length + central.length + eocd.length);
    all.set(local, 0);
    all.set(body, local.length);
    all.set(central, local.length + body.length);
    all.set(eocd, local.length + body.length + central.length);
    return all.buffer;
  }

  const data = new TextEncoder().encode("картинка ".repeat(50));

  test("без сжатия", async () => {
    const files = await readZip(zip("a.png", data, false));
    expect(files.map((f) => f.name)).toEqual(["a.png"]);
    expect(files[0].data).toEqual(data);
  });

  test("deflate", async () => {
    const files = await readZip(zip("b.png", data, true));
    expect(files[0].data).toEqual(data);
  });

  test("не архив", async () => {
    expect(readZip(new Uint8Array(100).buffer)).rejects.toThrow("Это не ZIP-архив");
  });
});
