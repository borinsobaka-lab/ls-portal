import { describe, expect, test } from "bun:test";

import { effectiveTimezone } from "./settings-logic";

describe("пояс человека", () => {
  test("автоматически — пояс устройства, вручную — выбранный", () => {
    const auto = { timezone: "Europe/Moscow", timezone_auto: true };
    expect(effectiveTimezone(auto, "Asia/Tbilisi")).toBe("Asia/Tbilisi");
    expect(effectiveTimezone({ ...auto, timezone_auto: false }, "Asia/Tbilisi")).toBe(
      "Europe/Moscow",
    );
  });
  test("устройство не сказало или настроек ещё нет", () => {
    expect(effectiveTimezone({ timezone: "Asia/Omsk", timezone_auto: true }, null)).toBe(
      "Asia/Omsk",
    );
    expect(effectiveTimezone(undefined, "Asia/Tbilisi")).toBe("Asia/Tbilisi");
    expect(effectiveTimezone(undefined, null)).toBe("Europe/Moscow");
  });
});
