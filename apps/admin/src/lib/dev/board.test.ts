import { describe, expect, test } from "bun:test";

import { devColumns, devCountLabel, devPageLabel, moveDevReport, type DevReport } from "./board";

const row = (id: string, patch: Partial<DevReport> = {}): DevReport => ({
  id,
  user_id: null,
  author_name: null,
  author_email: null,
  page_path: "/kb",
  page_title: null,
  message: "текст",
  app_version: null,
  user_agent: null,
  viewport: null,
  created_at: "2026-12-01T10:00:00Z",
  status: "new",
  status_at: null,
  resolved_at: null,
  resolved_by_name: null,
  attachments: [],
  ...patch,
});

describe("devColumns", () => {
  test("по статусам, новые — свежие сверху, прочие — по переносу", () => {
    const cols = devColumns([
      row("a", { created_at: "2026-12-01T10:00:00Z" }),
      row("b", { created_at: "2026-12-03T10:00:00Z" }),
      row("c", { status: "in_progress", status_at: "2026-12-02T00:00:00Z" }),
      row("d", { status: "in_progress", status_at: "2026-12-05T00:00:00Z" }),
      row("e", { status: "done", resolved_at: "2026-12-04T00:00:00Z" }),
    ]);
    expect(cols.new.map((r) => r.id)).toEqual(["b", "a"]);
    expect(cols.in_progress.map((r) => r.id)).toEqual(["d", "c"]);
    expect(cols.review).toEqual([]);
    expect(cols.done.map((r) => r.id)).toEqual(["e"]);
  });
  test("незнакомый статус — в «Новое»", () => {
    const cols = devColumns([row("x", { status: "weird" as DevReport["status"] })]);
    expect(cols.new.map((r) => r.id)).toEqual(["x"]);
  });
});

describe("moveDevReport", () => {
  test("в «Готово» — отметка исправления, назад — снимается", () => {
    const now = "2026-12-16T12:00:00Z";
    const done = moveDevReport([row("a")], "a", "done", now)[0];
    expect(done.status).toBe("done");
    expect(done.resolved_at).toBe(now);
    const back = moveDevReport([done], "a", "review", now)[0];
    expect(back.status).toBe("review");
    expect(back.resolved_at).toBeNull();
  });
  test("тот же статус — без изменений", () => {
    const rows = [row("a")];
    expect(moveDevReport(rows, "a", "new", "t")[0]).toBe(rows[0]);
  });
});

describe("подписи", () => {
  test("страница без хвоста портала", () => {
    expect(devPageLabel({ page_title: "Задачи — LadyFitPro", page_path: "/tasks" })).toBe("Задачи");
    expect(devPageLabel({ page_title: null, page_path: "/tasks" })).toBe("/tasks");
  });
  test("число заявок", () => {
    expect(devCountLabel(1)).toBe("1 заявка");
    expect(devCountLabel(3)).toBe("3 заявки");
    expect(devCountLabel(5)).toBe("5 заявок");
    expect(devCountLabel(11)).toBe("11 заявок");
    expect(devCountLabel(22)).toBe("22 заявки");
  });
});
