import { describe, expect, test } from "bun:test";

import {
  DEFAULT_TIME_ZONE,
  fromWall,
  isTimeZone,
  RUSSIAN_TIME_ZONES,
  studioDate,
  studioMinutes,
  studioTime,
  studioTimeZone,
  timeZoneLabel,
  toWall,
  utcOffsetLabel,
} from "./studio-time";

describe("время клуба", () => {
  test("пояс клуба: свой, иначе Москва", () => {
    expect(studioTimeZone({ timezone: "Asia/Vladivostok" })).toBe("Asia/Vladivostok");
    expect(studioTimeZone({ timezone: null })).toBe(DEFAULT_TIME_ZONE);
    expect(studioTimeZone(null)).toBe("Europe/Moscow");
    expect(studioTimeZone({ timezone: "Moon/Base" })).toBe("Europe/Moscow");
    expect(RUSSIAN_TIME_ZONES.every((z) => isTimeZone(z.value))).toBe(true);
    expect(timeZoneLabel("Asia/Novosibirsk")).toBe("Новосибирск (UTC+7)");
  });

  test("дата и время момента — по часам клуба", () => {
    // 21:30 UTC: в Москве 00:30 следующего дня, во Владивостоке — 07:30.
    expect(studioDate("2026-10-20T21:30:00Z", "Europe/Moscow")).toBe("2026-10-21");
    expect(studioDate("2026-10-20T20:59:00Z", "Europe/Moscow")).toBe("2026-10-20");
    expect(studioTime("2026-10-20T21:30:00Z", "Asia/Vladivostok")).toBe("07:30");
    expect(studioMinutes("2026-10-20T21:30:00Z", "Europe/Kaliningrad")).toBe(23 * 60 + 30);
    expect(utcOffsetLabel("Asia/Kamchatka")).toBe("UTC+12");
  });

  test("«настенное» время туда и обратно", () => {
    const iso = "2026-12-20T03:00:00.000Z";
    const wall = toWall(iso, "Asia/Vladivostok");
    expect([wall.getDate(), wall.getHours(), wall.getMinutes()]).toEqual([20, 13, 0]);
    expect(fromWall(wall, "Asia/Vladivostok")).toBe(iso);
    // Занятие в 10:00 по Самаре — 06:00 UTC, где бы ни был браузер.
    expect(fromWall(new Date(2026, 11, 21, 10, 0), "Europe/Samara")).toBe(
      "2026-12-21T06:00:00.000Z",
    );
  });
});
