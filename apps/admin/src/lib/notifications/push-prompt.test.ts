import { describe, expect, test } from "bun:test";

import { dismissUntil, pushPromptStep } from "./push-prompt";

const base = {
  permission: "default" as const,
  subscribed: false,
  dismissedUntil: null,
  now: 1_000_000,
};

describe("подсказка «включите уведомления»", () => {
  test("не спрашивали — предлагаем включить", () => {
    expect(pushPromptStep(base)).toBe("enable");
  });
  test("разрешено, но подписки нет (потерялась) — снова предлагаем", () => {
    expect(pushPromptStep({ ...base, permission: "granted" })).toBe("enable");
  });
  test("включены, запрещены, ещё не знаем — молчим", () => {
    expect(pushPromptStep({ ...base, permission: "granted", subscribed: true })).toBeNull();
    expect(pushPromptStep({ ...base, permission: "denied" })).toBeNull();
    expect(pushPromptStep({ ...base, permission: null })).toBeNull();
    expect(pushPromptStep({ ...base, subscribed: null })).toBeNull();
  });
  test("не поддерживаются (iPhone во вкладке Safari) — молчим: есть плашка установки", () => {
    expect(pushPromptStep({ ...base, permission: "unsupported" })).toBeNull();
  });
  test("«Позже» — неделю тихо", () => {
    const until = dismissUntil(base.now);
    expect(pushPromptStep({ ...base, dismissedUntil: until })).toBeNull();
    expect(pushPromptStep({ ...base, dismissedUntil: until, now: until + 1 })).toBe("enable");
  });
});
