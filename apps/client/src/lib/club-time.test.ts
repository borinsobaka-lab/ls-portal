import { describe, expect, test } from "bun:test";

import { clubDay, clubToday, fromWall, isTimeZone, studioTimeZone, toWall } from "./club-time";

describe("время студии", () => {
  test("момент → часы студии и обратно", () => {
    const iso = "2026-12-20T16:00:00.000Z";
    const msk = toWall(iso, "Europe/Moscow");
    expect([msk.getDate(), msk.getHours()]).toEqual([20, 19]);
    const vvo = toWall(iso, "Asia/Vladivostok");
    expect([vvo.getDate(), vvo.getHours()]).toEqual([21, 2]);
    expect(fromWall(vvo, "Asia/Vladivostok")).toBe(iso);
    expect(fromWall(msk, "Europe/Moscow")).toBe(iso);
  });

  test("день студии — по её часам, не телефона", () => {
    expect(clubDay("2026-12-20T22:30:00Z", "Europe/Moscow")).toBe("2026-12-21");
    expect(clubDay("2026-12-20T22:30:00Z", "Europe/Kaliningrad")).toBe("2026-12-21");
    expect(clubDay("2026-12-20T21:30:00Z", "Europe/Kaliningrad")).toBe("2026-12-20");
    expect(clubToday("Asia/Kamchatka", Date.parse("2026-12-20T13:00:00Z"))).toBe("2026-12-21");
  });

  test("пояс студии: неизвестный и пустой — Москва", () => {
    expect(studioTimeZone({ timezone: "Asia/Omsk" })).toBe("Asia/Omsk");
    expect(studioTimeZone({ timezone: "Mars/Base" })).toBe("Europe/Moscow");
    expect(studioTimeZone(null)).toBe("Europe/Moscow");
    expect(isTimeZone("Europe/Samara")).toBe(true);
  });
});
