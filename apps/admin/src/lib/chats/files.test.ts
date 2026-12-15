import { describe, expect, test } from "bun:test";

import { chatSendAs } from "./files";

describe("как отправить файл в чат", () => {
  test("вставка и перетаскивание: картинка — фото, остальное — файл", () => {
    expect(chatSendAs("image/jpeg")).toBe("photo");
    expect(chatSendAs("image/png")).toBe("photo");
    expect(chatSendAs("application/pdf")).toBe("file");
    expect(chatSendAs("video/mp4")).toBe("file");
    expect(chatSendAs("")).toBe("file");
  });
  test("«Файл» — всегда как есть, и картинка", () => {
    expect(chatSendAs("image/jpeg", "file")).toBe("file");
    expect(chatSendAs("application/pdf", "file")).toBe("file");
  });
  test("«Фото»: не картинка всё равно уходит файлом", () => {
    expect(chatSendAs("image/webp", "photo")).toBe("photo");
    expect(chatSendAs("video/mp4", "photo")).toBe("file");
  });
});
