import { describe, expect, it } from "bun:test";

import { confirmSound } from "./sounds";

describe("confirmSound", () => {
  it("удаление — по надписи кнопки", () => {
    expect(confirmSound("Удалить")).toBe("delete");
    expect(confirmSound("Удалить навсегда")).toBe("delete");
    expect(confirmSound("В корзину")).toBe("delete");
    expect(confirmSound("Убрать")).toBe("delete");
    expect(confirmSound("Очистить")).toBe("delete");
  });
  it("прочие действия — без звука", () => {
    expect(confirmSound("Выйти")).toBeNull();
    expect(confirmSound("Опубликовать")).toBeNull();
    expect(confirmSound("Понятно")).toBeNull();
  });
  it("явно заданный звук важнее надписи", () => {
    expect(confirmSound("Выйти", "delete")).toBe("delete");
    expect(confirmSound("Удалить", null)).toBeNull();
  });
});
