import { describe, expect, test } from "bun:test";
import { taskLinkOf } from "./task-window";

describe("taskLinkOf", () => {
  test("номер задачи", () => {
    expect(taskLinkOf("/tasks/1234")).toEqual({ number: 1234 });
    expect(taskLinkOf("/tasks/12/")).toEqual({ number: 12 });
  });
  test("комментарий", () => {
    expect(taskLinkOf("/tasks/5?comment=abc")).toEqual({ number: 5, comment: "abc" });
  });
  test("не задача", () => {
    expect(taskLinkOf("/tasks")).toBeNull();
    expect(taskLinkOf("/tasks/plan")).toBeNull();
    expect(taskLinkOf("/tasks/projects/1")).toBeNull();
    expect(taskLinkOf("/chats/1")).toBeNull();
    expect(taskLinkOf(null)).toBeNull();
    expect(taskLinkOf("/tasks/0")).toBeNull();
  });
});
