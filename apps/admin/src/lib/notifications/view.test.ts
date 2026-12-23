import { describe, expect, test } from "bun:test";

import { notifView, stripTaskNumber } from "./view";

const base = { actor_name: null as string | null };

describe("notifView", () => {
  test("задача просрочена: название крупно, срок красной плашкой, без номера (старая строка)", () => {
    const v = notifView({
      ...base,
      kind: "task.overdue",
      title: "Задача просрочена",
      body: "#8 bfgfdf\nСрок: вчера, 18:00 · Проект: Ремонт",
    });
    expect(v.kicker).toBe("Задача просрочена");
    expect(v.subject).toBe("bfgfdf");
    expect(v.tone).toBe("danger");
    expect(v.details).toEqual([
      { kind: "deadline", label: "Срок", value: "вчера, 18:00", danger: true },
      { kind: "project", label: "Проект", value: "Ремонт" },
    ]);
    expect(v.sectionLabel).toBe("Задачи");
  });

  test("задача: результат и комментарий — цитатой, «Срок снят»", () => {
    const r = notifView({
      ...base,
      kind: "task.returned",
      title: "Вернули на доработку",
      body: "Отчёт\nСрок снят\nКомментарий: Добавь октябрь",
    });
    expect(r.subject).toBe("Отчёт");
    expect(r.tone).toBe("warning");
    expect(r.details).toEqual([{ kind: "deadline", label: null, value: "Срок снят" }]);
    expect(r.quote).toEqual({ label: "Комментарий", text: "Добавь октябрь" });
  });

  test("срочная задача — предупреждением", () => {
    const v = notifView({
      ...base,
      kind: "task.assigned",
      title: "Срочно: вам поставили задачу",
      body: "Вывеска",
    });
    expect(v.tone).toBe("warning");
    expect(v.subject).toBe("Вывеска");
  });

  test("комментарий задачи: название из заголовка, ответ", () => {
    const v = notifView({
      kind: "task.comment",
      title: "Анна Петрова · #12 Обсудить акцию",
      body: "Ответ вам: согласна",
      actor_name: "Анна Петрова",
    });
    expect(v.kicker).toBe("Ответ на ваш комментарий");
    expect(v.subject).toBe("Обсудить акцию");
    expect(v.quote).toEqual({ label: null, text: "согласна" });
  });

  test("упоминание в комментарии задачи", () => {
    const v = notifView({
      kind: "task.comment",
      title: "Анна Петрова · Обсудить акцию",
      body: "Вас упомянули: @Борис Иванов, посмотри",
      actor_name: "Анна Петрова",
    });
    expect(v.kicker).toBe("Вас упомянули в комментарии");
    expect(v.subject).toBe("Обсудить акцию");
    expect(v.quote?.text).toBe("@Борис Иванов, посмотри");
  });

  test("упоминание в чате: место крупно, сообщение цитатой", () => {
    const v = notifView({
      kind: "chat.mention",
      title: "Иван Петров · Тестовая группа",
      body: "Ответ вам: Ответ",
      actor_name: "Иван Петров",
    });
    expect(v.kicker).toBe("Ответ на ваше сообщение");
    expect(v.subject).toBe("Тестовая группа");
    expect(v.quote?.text).toBe("Ответ");
    const direct = notifView({
      kind: "chat.mention",
      title: "Иван Петров",
      body: "Вас упомянули: привет",
      actor_name: "Иван Петров",
    });
    expect(direct.kicker).toBe("Вас упомянули");
    expect(direct.subject).toBe("Личные сообщения");
  });

  test("напоминание календаря: «Через 15 мин», событие крупно, когда — плашкой", () => {
    const v = notifView({
      ...base,
      kind: "cal.remind",
      title: "Через 15 мин: new event",
      body: "17.12, 22:30–23:00 · видеовстреча",
    });
    expect(v.kicker).toBe("Через 15 мин");
    expect(v.subject).toBe("new event");
    expect(v.tone).toBe("warning");
    expect(v.details).toEqual([
      { kind: "when", label: null, value: "17.12, 22:30–23:00" },
      { kind: "text", label: null, value: "видеовстреча" },
    ]);
  });

  test("ответ на приглашение и отмена встречи", () => {
    const reply = notifView({
      ...base,
      kind: "cal.reply",
      title: "Иван не придёт",
      body: "Планёрка",
    });
    expect(reply).toMatchObject({ kicker: "Иван не придёт", subject: "Планёрка", tone: "danger" });
    const cancel = notifView({
      ...base,
      kind: "cal.change",
      title: "Встреча отменена: Планёрка",
      body: "18.12, 10:00–11:00",
    });
    expect(cancel).toMatchObject({
      kicker: "Встреча отменена",
      subject: "Планёрка",
      tone: "danger",
    });
  });

  test("прочее: заголовок крупно, текст цитатой", () => {
    const v = notifView({
      ...base,
      kind: "test",
      title: "Проверка уведомлений",
      body: "Работают.",
    });
    expect(v).toMatchObject({
      kicker: "Портал",
      subject: "Проверка уведомлений",
      quote: { label: null, text: "Работают." },
    });
    const d = notifView({
      ...base,
      kind: "task.digest",
      title: "Просроченные задачи у исполнителей",
      body: "1 задача просрочена",
    });
    expect(d).toMatchObject({ subject: "1 задача просрочена", tone: "danger" });
  });

  test("stripTaskNumber", () => {
    expect(stripTaskNumber("#8 bfgfdf")).toBe("bfgfdf");
    expect(stripTaskNumber("Анна · #12 Акция")).toBe("Анна · Акция");
    expect(stripTaskNumber("Без номера")).toBe("Без номера");
  });
});
