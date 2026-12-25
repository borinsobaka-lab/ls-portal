import { describe, expect, test } from "bun:test";

import { zoomJoinUrl, zoomMeetingBody } from "./zoom";

const NOW = new Date("2026-12-25T09:00:00Z");
const base = {
  title: " Планёрка ",
  starts_at: "2026-12-26T07:00:00+00:00",
  ends_at: "2026-12-26T08:30:00+00:00",
  all_day: false,
  tz: "Europe/Moscow",
  recurring: false,
};

describe("встреча Zoom из события", () => {
  test("обычное событие — на своё время", () => {
    expect(zoomMeetingBody(base, NOW)).toEqual({
      topic: "Планёрка",
      type: 2,
      start_time: "2026-12-26T07:00:00Z",
      duration: 90,
      timezone: "Europe/Moscow",
      settings: { join_before_host: true, jbh_time: 0, waiting_room: false },
    });
  });
  test("серия, весь день и прошедшее — без времени", () => {
    for (const patch of [
      { recurring: true },
      { all_day: true },
      { starts_at: "2026-12-24T07:00:00Z", ends_at: "2026-12-24T08:00:00Z" },
    ]) {
      const b = zoomMeetingBody({ ...base, ...patch }, NOW);
      expect(b.type).toBe(3);
      expect(b.start_time).toBeUndefined();
    }
  });
  test("длительность — в пределах Zoom", () => {
    expect(zoomMeetingBody({ ...base, ends_at: base.starts_at }, NOW).duration).toBe(1);
    expect(zoomMeetingBody({ ...base, ends_at: "2026-12-29T07:00:00Z" }, NOW).duration).toBe(1440);
  });
});

test("ссылка встречи — только https Zoom", () => {
  expect(zoomJoinUrl("https://us05web.zoom.us/j/1?pwd=a")).toBe(
    "https://us05web.zoom.us/j/1?pwd=a",
  );
  expect(zoomJoinUrl("http://zoom.us/j/1")).toBeNull();
  expect(zoomJoinUrl("https://zoom.us.evil.com/j/1")).toBeNull();
  expect(zoomJoinUrl("https://evilzoom.us/j/1")).toBeNull();
  expect(zoomJoinUrl("javascript:alert(1)")).toBeNull();
  expect(zoomJoinUrl(null)).toBeNull();
});
