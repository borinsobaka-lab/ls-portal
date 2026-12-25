import { expect, test } from "bun:test";

import { telemostJoinUrl, telemostTokenTimes } from "./telemost";

test("ссылка встречи — только https Телемоста", () => {
  for (const ok of [
    "https://telemost.yandex.ru/j/12345678901234",
    "https://telemost.360.yandex.ru/j/1",
    "https://telemost.yandex.com/j/1",
  ])
    expect(telemostJoinUrl(ok)).toBe(ok);
  for (const bad of [
    "http://telemost.yandex.ru/j/1",
    "https://telemost.yandex.ru.evil.com/j/1",
    "https://eviltelemost.yandex.ru/j/1",
    "https://yandex.ru/j/1",
    "javascript:alert(1)",
    null,
  ])
    expect(telemostJoinUrl(bad)).toBeNull();
});

test("ключ продлевается заранее: на середине срока, но не позже чем через 90 дней", () => {
  const day = 86_400;
  const at = (sec: number) => {
    const t = telemostTokenTimes(sec, 0);
    return [Date.parse(t.refreshAt) / 1000, Date.parse(t.until) / 1000];
  };
  expect(at(365 * day)).toEqual([90 * day, 365 * day - 60]);
  expect(at(60 * day)).toEqual([30 * day, 60 * day - 60]);
  // Странный срок не ломает дату.
  expect(at(124_234_123_534)[1]).toBe(3650 * day);
});
