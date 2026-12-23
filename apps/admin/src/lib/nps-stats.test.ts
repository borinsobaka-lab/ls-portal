import { describe, expect, test } from "bun:test";

import { npsBucket, npsMonths, npsStats } from "./nps-stats";

describe("NPS", () => {
  test("категории по оценке", () => {
    expect([0, 6, 7, 8, 9, 10].map(npsBucket)).toEqual([
      "detractor",
      "detractor",
      "passive",
      "passive",
      "promoter",
      "promoter",
    ]);
  });

  test("строки складываются, без ответов — null", () => {
    expect(npsStats([]).nps).toBeNull();
    expect(
      npsStats([
        { promoters: 3, passives: 1, detractors: 0 },
        { promoters: 1, passives: 0, detractors: 3 },
      ]),
    ).toEqual({ total: 8, promoters: 4, passives: 1, detractors: 3, nps: 13 });
  });

  test("шесть месяцев, в том числе от 31-го числа", () => {
    expect(npsMonths(new Date(2026, 11, 31)).map((m) => m.key)).toEqual([
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
    ]);
  });
});
