import { describe, expect, test } from "bun:test";

import { notifLine, notifView, stripTaskNumber } from "./view";

const base = { actor_name: null as string | null };

describe("notifView", () => {
  test("задача просрочена: название, срок отдельно, без номера (старая строка)", () => {
    const v = notifView({
      ...base,
      kind: "task.overdue",
      title: "Задача просрочена",
      body: "#8 bfgfdf\nСрок: вчера, 18:00 · Проект: Ремонт",
    });
    expect(v.kicker).toBe("Задача просрочена");
    expect(v.subject).toBe("bfgfdf");
    expect(v.overdue).toBe(true);
    expect(v.details).toEqual([
      { label: "Срок", value: "вчера, 18:00" },
      { label: "Проект", value: "Ремонт" },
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
    expect(r.overdue).toBe(false);
    expect(r.details).toEqual([{ label: null, value: "Срок снят" }]);
    expect(r.quote).toEqual({ label: "Комментарий", text: "Добавь октябрь" });
  });

  test("срочная задача", () => {
    const v = notifView({
      ...base,
      kind: "task.assigned",
      title: "Срочно: вам поставили задачу",
      body: "Вывеска",
    });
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

  test("упоминание в чате: место, сообщение цитатой", () => {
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

  test("напоминание календаря: «Через 15 мин», событие, когда", () => {
    const v = notifView({
      ...base,
      kind: "cal.remind",
      title: "Через 15 мин: new event",
      body: "17.12, 22:30–23:00 · видеовстреча",
    });
    expect(v.kicker).toBe("Через 15 мин");
    expect(v.subject).toBe("new event");
    expect(v.details).toEqual([
      { label: null, value: "17.12, 22:30–23:00" },
      { label: null, value: "видеовстреча" },
    ]);
  });

  test("ответ на приглашение и отмена встречи", () => {
    const reply = notifView({
      ...base,
      kind: "cal.reply",
      title: "Иван не придёт",
      body: "Планёрка",
    });
    expect(reply).toMatchObject({ kicker: "Иван не придёт", subject: "Планёрка", overdue: false });
    const cancel = notifView({
      ...base,
      kind: "cal.change",
      title: "Встреча отменена: Планёрка",
      body: "18.12, 10:00–11:00",
    });
    expect(cancel).toMatchObject({
      kicker: "Встреча отменена",
      subject: "Планёрка",
      overdue: false,
    });
  });

  test("прочее: заголовок, текст цитатой", () => {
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
    expect(d).toMatchObject({ subject: "1 задача просрочена", overdue: true });
  });

  test("строка списка: о чём, что случилось, подробности", () => {
    const line = (item: Parameters<typeof notifView>[0]) =>
      notifLine(notifView(item), item.actor_name);
    expect(
      line({
        kind: "task.returned",
        title: "Вернули на доработку",
        body: "Отчёт\nСрок: завтра, 18:00\nКомментарий: Добавь октябрь",
        actor_name: "Анна Петрова",
      }),
    ).toEqual({
      title: "Отчёт",
      event: "Вернули на доработку",
      actor: "Анна Петрова",
      meta: ["Срок: завтра, 18:00"],
      quote: "Комментарий: Добавь октябрь",
    });
    // Имя уже есть в тексте — второй раз не пишем.
    expect(
      line({
        kind: "cal.reply",
        title: "Анна Петрова не придёт",
        body: "Планёрка",
        actor_name: "Анна Петрова",
      }),
    ).toEqual({
      title: "Планёрка",
      event: "Анна Петрова не придёт",
      actor: null,
      meta: [],
      quote: null,
    });
    // Предмета нет — в первой строке само событие.
    expect(
      line({
        ...base,
        kind: "chat.scheduled",
        title: "Сообщение не отправлено",
        body: "Чат\nзакрыт",
      }),
    ).toEqual({
      title: "Сообщение не отправлено",
      event: null,
      actor: null,
      meta: [],
      quote: "Чат закрыт",
    });
  });

  test("stripTaskNumber", () => {
    expect(stripTaskNumber("#8 bfgfdf")).toBe("bfgfdf");
    expect(stripTaskNumber("Анна · #12 Акция")).toBe("Анна · Акция");
    expect(stripTaskNumber("Без номера")).toBe("Без номера");
  });
});
