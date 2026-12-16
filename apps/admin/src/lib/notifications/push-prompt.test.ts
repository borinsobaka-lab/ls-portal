import { describe, expect, test } from "bun:test";

import { dismissUntil, pushPromptStep } from "./push-prompt";

const base = {
  permission: "default" as const,
  subscribed: false,
  ios: false,
  installed: false,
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
  test("iPhone во вкладке Safari — сначала установка", () => {
    expect(pushPromptStep({ ...base, permission: "unsupported", ios: true })).toBe("install-ios");
    expect(
      pushPromptStep({ ...base, permission: "unsupported", ios: true, installed: true }),
    ).toBeNull();
    expect(pushPromptStep({ ...base, permission: "unsupported" })).toBeNull();
  });
  test("iPhone с экрана «Домой» — включить", () => {
    expect(pushPromptStep({ ...base, ios: true, installed: true })).toBe("enable");
  });
  test("«Позже» — неделю тихо", () => {
    const until = dismissUntil(base.now);
    expect(pushPromptStep({ ...base, dismissedUntil: until })).toBeNull();
    expect(pushPromptStep({ ...base, dismissedUntil: until, now: until + 1 })).toBe("enable");
  });
});
