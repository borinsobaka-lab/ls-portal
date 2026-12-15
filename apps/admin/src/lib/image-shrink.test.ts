import { describe, expect, test } from "bun:test";

import {
  canThumb,
  DECODE_MAX_BYTES,
  fitSize,
  needsThumb,
  prepareImage,
  shouldShrink,
  SHRINK_FROM_BYTES,
  shrunkName,
  THUMB_FROM_BYTES,
  thumbPath,
  tilePath,
  tileRatio,
} from "./image-shrink";

const MB = 1024 * 1024;

describe("сжимать ли картинку (режим «фото»)", () => {
  test("снимок с телефона — да", () => {
    expect(shouldShrink("image/jpeg", 4 * MB)).toBe(true);
    expect(shouldShrink("image/png", 2 * MB)).toBe(true);
    expect(shouldShrink("image/webp", SHRINK_FROM_BYTES)).toBe(true);
    expect(shouldShrink("image/bmp", 10 * MB)).toBe(true);
  });
  test("лёгкая картинка — нет", () => {
    expect(shouldShrink("image/jpeg", SHRINK_FROM_BYTES - 1)).toBe(false);
    expect(shouldShrink("image/png", 20 * 1024)).toBe(false);
  });
  test("GIF, SVG, HEIC и не картинки — как есть", () => {
    expect(shouldShrink("image/gif", 5 * MB)).toBe(false);
    expect(shouldShrink("image/svg+xml", 5 * MB)).toBe(false);
    expect(shouldShrink("image/heic", 5 * MB)).toBe(false);
    expect(shouldShrink("application/pdf", 5 * MB)).toBe(false);
    expect(shouldShrink("", 5 * MB)).toBe(false);
  });
});

describe("миниатюра", () => {
  test("пробуем у растровых картинок, GIF и SVG — нет", () => {
    expect(canThumb("image/jpeg", 4 * MB)).toBe(true);
    expect(canThumb("image/png", 100 * 1024)).toBe(true);
    expect(canThumb("image/heic", 3 * MB)).toBe(true);
    expect(canThumb("image/gif", 4 * MB)).toBe(false);
    expect(canThumb("image/svg+xml", 10 * 1024)).toBe(false);
    expect(canThumb("video/mp4", 4 * MB)).toBe(false);
  });
  test("огромный файл не раскодируем", () => {
    expect(canThumb("image/png", DECODE_MAX_BYTES + 1)).toBe(false);
    expect(canThumb("image/png", 0)).toBe(false);
  });
  test("лёгкому файлу миниатюра не нужна", () => {
    expect(needsThumb(THUMB_FROM_BYTES)).toBe(false);
    expect(needsThumb(THUMB_FROM_BYTES + 1)).toBe(true);
  });
  test("путь — рядом с файлом, один и тот же для одного файла", () => {
    expect(thumbPath("chat-1/abc.jpg", "image/webp")).toBe("chat-1/abc.thumb.webp");
    expect(thumbPath("new/user-1/abc.png", "image/jpeg")).toBe("new/user-1/abc.thumb.jpg");
    expect(thumbPath("chat-1/abc", "image/webp")).toBe("chat-1/abc.thumb.webp");
    expect(thumbPath("chat-1/abc.jpg", "image/webp")).toBe(
      thumbPath("chat-1/abc.jpg", "image/webp"),
    );
  });
  test("плитка берёт миниатюру, у старого файла — сам файл", () => {
    expect(tilePath({ path: "c/a.jpg", thumb: "c/a.thumb.webp" })).toBe("c/a.thumb.webp");
    expect(tilePath({ path: "c/a.jpg" })).toBe("c/a.jpg");
    expect(tilePath({ path: "c/a.jpg", thumb: null })).toBe("c/a.jpg");
  });
});

describe("размеры", () => {
  test("вписать по длинной стороне", () => {
    expect(fitSize(4000, 3000, 2000)).toEqual({ width: 2000, height: 1500 });
    expect(fitSize(3000, 4000, 2000)).toEqual({ width: 1500, height: 2000 });
    expect(fitSize(4000, 3000, 480)).toEqual({ width: 480, height: 360 });
  });
  test("маленькую не растягиваем", () => {
    expect(fitSize(800, 600, 2000)).toEqual({ width: 800, height: 600 });
  });
  test("очень узкая не схлопывается в ноль", () => {
    expect(fitSize(10000, 3, 480)).toEqual({ width: 480, height: 1 });
    expect(fitSize(0, 0, 480)).toEqual({ width: 0, height: 0 });
  });
  test("пропорции плитки: по картинке, в пределах, без размеров — 4:3", () => {
    expect(tileRatio({ width: 2000, height: 1500 })).toBeCloseTo(4 / 3);
    expect(tileRatio({ width: 1000, height: 4000 })).toBe(0.5);
    expect(tileRatio({ width: 6000, height: 1000 })).toBe(2.5);
    expect(tileRatio({})).toBeCloseTo(4 / 3);
    expect(tileRatio({ width: null, height: null })).toBeCloseTo(4 / 3);
  });
});

describe("имена", () => {
  test("сжатая копия — то же имя, расширение по формату", () => {
    expect(shrunkName("IMG_0012.JPG", "image/webp")).toBe("IMG_0012.webp");
    expect(shrunkName("схема.клуба.png", "image/webp")).toBe("схема.клуба.webp");
    expect(shrunkName("photo.jpeg", "image/jpeg")).toBe("photo.jpg");
    expect(shrunkName("photo.bmp", "image/png")).toBe("photo.png");
    expect(shrunkName("", "image/webp")).toBe("image.webp");
  });
});

describe("подготовка без браузера и без картинки", () => {
  test("не картинка уходит тем же объектом, без миниатюры", async () => {
    const pdf = new File([new Uint8Array(1000)], "договор.pdf", { type: "application/pdf" });
    const prepared = await prepareImage(pdf, "file");
    expect(prepared.file).toBe(pdf);
    expect(prepared.thumb).toBeNull();
  });
  test("голосовое не трогаем", async () => {
    const voice = new File([new Uint8Array(1000)], "voice.webm", { type: "audio/webm" });
    expect((await prepareImage(voice, "none")).file).toBe(voice);
  });
  test("картинка, которую не удалось обработать, уходит оригиналом — отправка не срывается", async () => {
    const broken = new File([new Uint8Array(400 * 1024)], "снимок.jpg", { type: "image/jpeg" });
    const prepared = await prepareImage(broken, "photo");
    expect(prepared.file).toBe(broken);
    expect(prepared.thumb).toBeNull();
  });
});
