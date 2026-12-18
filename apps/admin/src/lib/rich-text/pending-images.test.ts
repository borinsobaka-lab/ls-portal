import { describe, expect, test } from "bun:test";

import { PENDING_IMAGE_PREFIX, hasPendingImages, withoutPendingImages } from "./pending-images";

const img = (url: string) => ({ id: url, type: "image", props: { url }, children: [] });
const para = (children: unknown[] = []) => ({ id: "p", type: "paragraph", props: {}, children });

describe("картинки описания, ждущие загрузки", () => {
  test("находит ждущую картинку и во вложенном блоке", () => {
    expect(hasPendingImages([para(), img("kbfile:tasks/1/a.png")])).toBe(false);
    expect(hasPendingImages([para([img(`${PENDING_IMAGE_PREFIX}x`)])])).toBe(true);
    expect(hasPendingImages(null)).toBe(false);
  });

  test("без ждущих картинок — загруженные остаются", () => {
    const doc = [
      img("kbfile:tasks/1/a.png"),
      img(`${PENDING_IMAGE_PREFIX}x`),
      para([img(`${PENDING_IMAGE_PREFIX}y`)]),
    ];
    expect(withoutPendingImages(doc)).toEqual([img("kbfile:tasks/1/a.png"), para([])]);
  });
});
