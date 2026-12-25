import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import {
  PALETTE,
  PALETTE_BASE,
  PALETTE_KEYS,
  paletteHex,
  paletteKey,
  paletteKeyOfHex,
  textOnColor,
} from "./palette";

describe("палитра портала", () => {
  it("«Показать больше» — ещё столько же цветов, без повторов", () => {
    expect(PALETTE).toHaveLength(PALETTE_BASE * 2);
    expect(new Set(PALETTE_KEYS).size).toBe(PALETTE.length);
    expect(new Set(PALETTE.map((c) => c.hex)).size).toBe(PALETTE.length);
    expect(new Set(PALETTE.map((c) => c.label)).size).toBe(PALETTE.length);
  });

  it("ключи те же, что принимает база", () => {
    const sql = readFileSync(
      new URL("../../../../db/schema/functions.sql", import.meta.url),
      "utf8",
    );
    const body =
      /FUNCTION public\.palette_colors\(\)[\s\S]*?\$function\$([\s\S]*?)\$function\$/.exec(sql)![1];
    expect([...body.matchAll(/'([a-z-]+)'/g)].map((m) => m[1])).toEqual([...PALETTE_KEYS]);
  });

  it("прежние ключи и цвета проектов находят своё место", () => {
    expect(paletteKey("amber")).toBe("yellow");
    expect(paletteKey("violet")).toBe("purple-dark");
    expect(paletteKey("no")).toBeNull();
    expect(paletteHex(null)).toBeNull();
    const oldProjects = "3e63dd 0d9488 16a34a ca8a04 ea580c dc2626 db2777 7c3aed 475569";
    for (const hex of oldProjects.split(" ")) expect(paletteKeyOfHex(`#${hex}`)).not.toBeNull();
    expect(paletteKeyOfHex("#123456")).toBeNull();
  });

  it("текст на заливке читается", () => {
    expect(textOnColor("#efcf5e")).toBe("#1F2937");
    expect(textOnColor("#3e63dd")).toBe("#fff");
  });
});
