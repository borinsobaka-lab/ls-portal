import { describe, expect, test } from "bun:test";

import {
  avatarPublicUrl,
  groupByDay,
  notifActorLine,
  notifBodyWithActor,
  notifDayLabel,
  notifMeta,
  notifSection,
  pathOf,
  notifDelivery,
} from "./present";
import { buildPortalPushPayload } from "./push-payload";
import { NOTIF_KINDS } from "./kinds";

const task = {
  kind: "task.assigned",
  title: "Вам поставили задачу",
  body: "#12 Сделать отчёт\nСрок: сегодня, 18:00",
  actor_name: "Иван Петров",
};
const direct = {
  kind: "chat.direct",
  title: "Иван Петров",
  body: "Привет",
  actor_name: "Иван Петров",
};

describe("подача уведомления: что, где, от кого", () => {
  test("раздел по виду — у каждого вида из настроек", () => {
    expect(notifSection("chat.mention").label).toBe("Чаты");
    expect(notifSection("task.soon").label).toBe("Задачи");
    expect(notifSection("cal.invite").label).toBe("Календарь");
    expect(notifSection("company.birthday").label).toBe("Компания");
    expect(notifSection("inbox.vk").label).toBe("Аналитика");
    expect(notifSection("portal.agent").label).toBe("Мой аккаунт");
    expect(notifSection("что-то новое").label).toBe("Портал");
    for (const k of NOTIF_KINDS.filter((x) => !x.hidden)) {
      expect(notifSection(k.key).key).not.toBe("other");
    }
  });

  test("строка «кто» — только когда автора не видно из текста", () => {
    expect(notifActorLine(task)).toBe("Иван Петров");
    expect(notifMeta(task)).toBe("Задачи · Иван Петров");
    expect(notifActorLine(direct)).toBeNull();
    expect(notifMeta(direct)).toBe("Чаты");
    expect(notifMeta({ ...task, actor_name: null })).toBe("Задачи");
    expect(
      notifActorLine({ ...direct, kind: "chat.group", title: "Отдел", body: "Иван Петров: ок" }),
    ).toBeNull();
  });

  test("текст пуша и всплывающего: у задачи — со строкой «кто»", () => {
    expect(notifBodyWithActor(task)).toBe("#12 Сделать отчёт\nСрок: сегодня, 18:00\nИван Петров");
    expect(notifBodyWithActor(direct)).toBe("Привет");
    expect(notifBodyWithActor({ ...task, body: null })).toBe("Иван Петров");
  });

  test("пуш: автор в тексте, аватарка значком", () => {
    const p = JSON.parse(
      buildPortalPushPayload(
        {
          notif_id: "n1",
          title: task.title,
          body: task.body,
          url: "/tasks/12",
          tag: "task:1",
          unread: 2,
          kind: task.kind,
          actor_name: task.actor_name,
          actor_avatar: "staff/a b.png",
        },
        { supabaseUrl: "https://db.example.ru/" },
      ),
    );
    expect(p.t).toBe("Вам поставили задачу");
    expect(p.b).toBe("#12 Сделать отчёт\nСрок: сегодня, 18:00\nИван Петров");
    expect(p.u).toBe("/tasks/12");
    expect(p.i).toBe("https://db.example.ru/storage/v1/object/public/avatars/staff/a%20b.png");
    // Без аватарки и адреса — значок портала (поля нет).
    const plain = JSON.parse(
      buildPortalPushPayload({
        notif_id: "n2",
        title: "Иван Петров",
        body: "Привет",
        url: "/chats/1?m=5",
        tag: "chat:1",
        unread: 1,
      }),
    );
    expect(plain.i).toBeUndefined();
    expect(plain.b).toBe("Привет");
  });

  test("адрес аватарки: только путь бакета или https", () => {
    expect(avatarPublicUrl("https://db.example.ru", null)).toBeNull();
    expect(avatarPublicUrl("", "staff/a.png")).toBeNull();
    expect(avatarPublicUrl("https://db.example.ru", "javascript:alert(1)")).toBeNull();
    expect(avatarPublicUrl("https://db.example.ru", "../secret")).toBeNull();
    expect(avatarPublicUrl("https://db.example.ru", "https://cdn.example.ru/a.png")).toBe(
      "https://cdn.example.ru/a.png",
    );
  });
});

describe("всплывающее уведомление в открытом портале", () => {
  const watching = {
    visible: true,
    focused: true,
    pushHere: true,
    canNotify: true,
    pathname: "/tasks",
  };
  const message = { kind: "chat.direct", url: "/chats/abc?m=7", toast: true };

  test("человек смотрит на портал — карточка", () => {
    expect(notifDelivery(message, watching)).toBe("toast");
  });

  test("выключенный вид, «Не беспокоить» и звонок — нет", () => {
    expect(notifDelivery({ ...message, toast: false }, watching)).toBe("none");
    expect(notifDelivery({ ...message, kind: "chat.call" }, watching)).toBe("none");
  });

  test("этот чат уже открыт — не дублируем; задача всплывает и на своей странице", () => {
    expect(notifDelivery(message, { ...watching, pathname: "/chats/abc" })).toBe("none");
    expect(notifDelivery(message, { ...watching, pathname: "/chats/other" })).toBe("toast");
    expect(
      notifDelivery(
        { kind: "task.returned", url: "/tasks/12", toast: true },
        { ...watching, pathname: "/tasks/12" },
      ),
    ).toBe("toast");
  });

  test("не смотрит на вкладку: пуш подписан — придёт он; нет — системное или карточка", () => {
    const away = { ...watching, visible: false };
    expect(notifDelivery(message, away)).toBe("none");
    expect(notifDelivery(message, { ...away, pushHere: false })).toBe("system");
    expect(notifDelivery(message, { ...away, pushHere: false, canNotify: false })).toBe("toast");
    // Открытый чат в скрытой вкладке — человек его не видит.
    expect(notifDelivery(message, { ...away, pushHere: false, pathname: "/chats/abc" })).toBe(
      "system",
    );
    expect(notifDelivery(message, { ...watching, focused: false, pushHere: false })).toBe("system");
  });

  test("путь без параметров", () => {
    expect(pathOf("/chats/1?m=5#x")).toBe("/chats/1");
    expect(pathOf("/chats/1/")).toBe("/chats/1");
    expect(pathOf("//evil.example")).toBeNull();
    expect(pathOf("https://evil.example")).toBeNull();
    expect(pathOf(null)).toBeNull();
  });
});

describe("лента по дням", () => {
  const now = new Date(2026, 11, 14, 12, 0);
  const at = (y: number, m: number, d: number, h = 10) => new Date(y, m, d, h).toISOString();

  test("подписи дней", () => {
    expect(notifDayLabel(at(2026, 11, 14), now)).toBe("Сегодня");
    expect(notifDayLabel(at(2026, 11, 13, 23), now)).toBe("Вчера");
    expect(notifDayLabel(at(2026, 11, 1), now)).toBe("1 декабря");
    expect(notifDayLabel(at(2025, 11, 30), now)).toContain("2025");
  });

  test("группы идут в порядке ленты", () => {
    const groups = groupByDay(
      [
        { id: 1, updated_at: at(2026, 11, 14, 11) },
        { id: 2, updated_at: at(2026, 11, 14, 9) },
        { id: 3, updated_at: at(2026, 11, 13) },
      ],
      now,
    );
    expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
      ["Сегодня", [1, 2]],
      ["Вчера", [3]],
    ]);
  });
});
