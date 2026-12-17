import { describe, expect, test } from "bun:test";

import { SoundLedger, soundKey, titleWithCount } from "./sound-logic";

describe("звук уведомлений", () => {
  test("одно уведомление из Realtime и пуша — один звук, через окно — снова", () => {
    const ledger = new SoundLedger(6_000);
    const key = soundKey("n1", "/chats/1", "chat.group");
    expect(ledger.has(key, 0)).toBe(false);
    ledger.add(key, 0);
    expect(ledger.has(key, 5_000)).toBe(true);
    expect(ledger.has(key, 7_000)).toBe(false);
    ledger.add(key, 7_000);
    ledger.delete(key);
    expect(ledger.has(key, 7_001)).toBe(false);
  });

  test("ключ: строка ленты, иначе адрес, иначе вид", () => {
    expect(soundKey("n1", "/chats/1", "chat.direct")).toBe("n:n1");
    expect(soundKey(null, "/chats/1", "chat.direct")).toBe("p:/chats/1");
    expect(soundKey(undefined, null, "task.soon")).toBe("p:task.soon");
  });
});

describe("число новых в названии вкладки", () => {
  test("дописывается, заменяется и убирается", () => {
    expect(titleWithCount("Чаты · LadyFitPro", 3)).toBe("(3) Чаты · LadyFitPro");
    expect(titleWithCount("(3) Чаты · LadyFitPro", 5)).toBe("(5) Чаты · LadyFitPro");
    expect(titleWithCount("(99+) Чаты", 0)).toBe("Чаты");
    expect(titleWithCount("Чаты", 150)).toBe("(99+) Чаты");
  });
});
