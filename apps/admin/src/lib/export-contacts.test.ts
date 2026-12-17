import { describe, expect, test } from "bun:test";

import {
  callLists,
  clientLanguage,
  emailList,
  inApp,
  lapsedPriority,
  lastTouches,
  membershipTouch,
  segmentClients,
  warmCutoff,
  normalizePhone,
  phoneList,
  phonesOf,
  priorityOf,
  urgencyOf,
  type CallMembershipRow,
} from "./export-contacts";

// Выдуманные клиенты (настоящих данных в репозитории нет).
const TODAY = "2026-12-10";
const club = (id: string) => (id === "s1" ? "Ваке" : "Сабуртало");

function row(p: Partial<CallMembershipRow> & { client: string }): CallMembershipRow {
  const { client, ...rest } = p;
  return {
    id: Math.random().toString(36),
    studio_id: "s1",
    status: "active",
    balance_kind: "group",
    started_at: "2026-11-10",
    ends_at: "2027-01-10",
    visits_left: 4,
    personal_left: 0,
    starts_on_first_visit: false,
    created_at: "2026-11-01T10:00:00Z",
    clients: {
      id: client,
      full_name: null,
      first_name: client,
      last_name: "Тестова",
      phone: "+995555000001",
      phone2: null,
      last_visit_date: "2026-12-08",
    },
    memberships: { name: "8 занятий", kind: "package", visits_count: 8, personal_count: 0 },
    ...rest,
  };
}

describe("контакты", () => {
  test("почты — без повторов, нижний регистр, мусор отброшен", () => {
    const list = emailList([
      { id: "1", email: " Anna@Example.com ", phone: null, phone2: null },
      { id: "2", email: "anna@example.com", phone: null, phone2: null },
      { id: "3", email: "не почта", phone: null, phone2: null },
      { id: "4", email: null, phone: null, phone2: null },
    ]);
    expect(list.map((c) => [c.value, c.lang])).toEqual([["anna@example.com", null]]);
  });
  test("телефоны — оба номера, международный вид, без повторов", () => {
    expect(normalizePhone("555 12 34 56")).toBe("+995555123456");
    expect(normalizePhone("0555123456")).toBe("+995555123456");
    expect(normalizePhone("+7 916 123-45-67")).toBe("+79161234567");
    expect(normalizePhone("8 916 123-45-67")).toBe("+79161234567");
    expect(normalizePhone("916 123 45 67")).toBe("+79161234567");
    expect(normalizePhone("123")).toBeNull();
    const list = phoneList([
      { id: "1", email: null, phone: "+995555123456", phone2: "555 12 34 56" },
      { id: "2", email: null, phone: null, phone2: "+995599000000" },
    ]);
    expect(list.map((c) => c.value)).toEqual(["+995555123456", "+995599000000"]);
  });
  test("телефоны клиента через запятую", () => {
    expect(phonesOf({ phone: "+995555123456", phone2: "+995599000000" })).toBe(
      "+995555123456, +995599000000",
    );
    expect(phonesOf({ phone: "+995555123456", phone2: "555123456" })).toBe("+995555123456");
  });
});

describe("язык клиента", () => {
  const L = (app: string | null, device: string | null, signup: string | null = null) =>
    clientLanguage({ app, device, signup });
  test("выбранный в приложении русский или грузинский — он", () => {
    expect(L("ru", "en-US")).toBe("ru");
    expect(L("ka", "ru-RU")).toBe("ka");
  });
  test("английский по умолчанию — смотрим язык входа, потом телефона", () => {
    expect(L("en", "ru-RU")).toBe("ru");
    expect(L("en", "en-GB", "ka")).toBe("ka");
    expect(L("en", "ka-GE")).toBe("ka");
    expect(L("en", "en-US")).toBe("en");
    expect(L("en", "de-DE")).toBe("en");
  });
  test("не открывал приложение — по языку входа, иначе неизвестен", () => {
    expect(L(null, null, "ru")).toBe("ru");
    expect(L(null, null, "en")).toBe("en");
    expect(L(null, null, null)).toBeNull();
    expect(clientLanguage(undefined)).toBeNull();
  });
  test("в списке рассылки — язык карточки, у общего номера — известный", () => {
    const list = phoneList(
      [
        { id: "1", email: null, phone: "+995555123456", phone2: null },
        { id: "2", email: null, phone: "555 12 34 56", phone2: "+995599000000" },
      ],
      { "2": { app: "ka", device: null, signup: null } },
    );
    expect(list.map((c) => [c.value, c.lang])).toEqual([
      ["+995555123456", "ka"],
      ["+995599000000", "ka"],
    ]);
  });
  test("в прозвоне — подпись языка", () => {
    const { call } = callLists([row({ client: "a" })], club, TODAY, {
      a: { app: "ru", device: null, signup: null },
    });
    expect(call[0].lang).toBe("Русский");
  });
});

describe("сегменты рассылки", () => {
  const card = (id: string, p: Record<string, string | null> = {}) => ({
    id,
    email: `${id}@example.com`,
    phone: null,
    phone2: null,
    source: "import",
    created_at: "2026-10-18T10:00:00Z",
    ...p,
  });
  const m = (p: Record<string, unknown>) => ({
    client_id: "x",
    status: "expired",
    started_at: null,
    ends_at: null,
    created_at: null,
    ...p,
  });

  test("5 месяцев назад — тот же день, 31-е — последний день месяца", () => {
    expect(warmCutoff("2026-12-10")).toBe("2026-07-10");
    expect(warmCutoff("2026-07-31")).toBe("2026-02-28");
  });
  test("действующий абонемент — контакт сегодня", () => {
    expect(membershipTouch(m({ status: "active", ends_at: "2027-01-01" }), TODAY)).toBe(TODAY);
    expect(membershipTouch(m({ status: "pending" }), TODAY)).toBe(TODAY);
  });
  test("истёк по сроку — дата конца; отходил раньше срока — дата продажи", () => {
    expect(
      membershipTouch(m({ created_at: "2026-03-01T09:00:00Z", ends_at: "2026-08-01" }), TODAY),
    ).toBe("2026-08-01");
    expect(
      membershipTouch(m({ created_at: "2026-03-01T09:00:00Z", ends_at: "2027-03-01" }), TODAY),
    ).toBe("2026-03-01");
  });
  test("тёплые: посещение, приложение, абонемент, комментарий; холодные — остальные", () => {
    const clients = [
      card("visit", { last_visit_date: "2026-09-01" }),
      card("app", { app_last_seen_at: "2026-11-30T10:00:00Z", user_id: "u1" }),
      card("member"),
      card("comment"),
      card("cold", { registration_date: "2024-05-01", last_visit_date: "2025-01-01" }),
      card("new", { source: "admin", created_at: "2026-11-20T10:00:00Z" }),
      card("oldapp", { user_id: "u3", last_visit_date: "2025-01-01" }),
      card("unknown", { source: "import", created_at: "2026-10-18T10:00:00Z" }),
    ];
    const touches = lastTouches(
      clients,
      [
        m({ client_id: "member", status: "active" }),
        m({ client_id: "cold", ends_at: "2025-06-01" }),
      ],
      [{ client_id: "comment", created_at: "2026-10-05T10:00:00Z" }],
      TODAY,
    );
    expect(touches.get("cold")).toBe("2025-06-01");
    expect(segmentClients(clients, "warm", touches, TODAY).map((c) => c.id)).toEqual([
      "visit",
      "app",
      "member",
      "comment",
      "new",
      "oldapp",
    ]);
    expect(segmentClients(clients, "cold", touches, TODAY).map((c) => c.id)).toEqual([
      "cold",
      "unknown",
    ]);
    expect(segmentClients(clients, "all", touches, TODAY)).toHaveLength(8);
    expect(inApp(card("u", { user_id: "u2" }))).toBe(true);
  });
  test("в файле — был ли в приложении и последний контакт", () => {
    const clients = [card("a", { user_id: "u1", last_visit_date: "2026-12-01" })];
    const [c] = emailList(clients, {}, lastTouches(clients, [], [], TODAY));
    expect(c.inApp).toBe(true);
    expect(c.lastTouch).toBe("2026-12-01");
  });
});

describe("когда закончится", () => {
  test("темп клиента: 4 занятия за 30 дней — 4 оставшихся хватит на 30 дней, срок 31", () => {
    const u = urgencyOf(row({ client: "a" }), TODAY);
    expect(u.daysLeft).toBe(31);
    expect(u.forecast).toBe(30);
    expect(u.endsFirst).toBe("Занятия");
  });
  test("срок раньше занятий", () => {
    const u = urgencyOf(row({ client: "a", ends_at: "2026-12-15", visits_left: 6 }), TODAY);
    expect(u.forecast).toBe(5);
    expect(u.endsFirst).toBe("Срок");
  });
  test("мало истории — 2 занятия в неделю", () => {
    const u = urgencyOf(
      row({ client: "a", started_at: "2026-12-05", visits_left: 2, ends_at: null }),
      TODAY,
    );
    expect(u.forecast).toBe(7);
  });
  test("пакет персональных — остаток персональных", () => {
    const u = urgencyOf(
      row({
        client: "a",
        balance_kind: "personal",
        visits_left: 0,
        personal_left: 1,
        memberships: { name: "5 перс.", kind: "personal", visits_count: 0, personal_count: 5 },
      }),
      TODAY,
    );
    expect(u.left).toBe(1);
  });
  test("приоритет закончившегося — по давности", () => {
    expect(lapsedPriority(0)).toBe(1);
    expect(lapsedPriority(14)).toBe(1);
    expect(lapsedPriority(30)).toBe(2);
    expect(lapsedPriority(60)).toBe(3);
    expect(lapsedPriority(null)).toBe(3);
  });
  test("приоритет", () => {
    expect(priorityOf(3)).toBe(1);
    expect(priorityOf(20)).toBe(2);
    expect(priorityOf(60)).toBe(3);
    expect(priorityOf(null)).toBe(3);
  });
});

describe("callLists", () => {
  test("порядок — кто закончится раньше, выше", () => {
    const { call } = callLists(
      [
        row({ client: "далеко", visits_left: 7, ends_at: "2027-03-01" }),
        row({ client: "срок", visits_left: 6, ends_at: "2026-12-12" }),
        row({ client: "одно", visits_left: 1 }),
      ],
      club,
      TODAY,
    );
    expect(call.map((l) => l.client)).toEqual(["Тестова срок", "Тестова одно", "Тестова далеко"]);
    expect(call[0].priority).toBe(1);
  });
  test("купил следующий — не в прозвоне, а в «Уже продлили»", () => {
    const { call, renewed } = callLists(
      [
        row({ client: "a", visits_left: 1 }),
        row({ client: "a", status: "pending", started_at: null, ends_at: null, visits_left: 8 }),
      ],
      club,
      TODAY,
    );
    expect(call).toEqual([]);
    expect(renewed).toHaveLength(1);
    expect(renewed[0].left).toBe(1);
  });
  test("ждёт первого посещения нового пакета — тоже купил", () => {
    const { call, renewed } = callLists(
      [row({ client: "a", starts_on_first_visit: true, started_at: null, ends_at: null })],
      club,
      TODAY,
    );
    expect(call).toEqual([]);
    expect(renewed).toHaveLength(1);
  });
  test("пробное, ждёт посещения — в прозвоне", () => {
    const { call } = callLists(
      [
        row({
          client: "a",
          starts_on_first_visit: true,
          started_at: null,
          ends_at: null,
          visits_left: 1,
          memberships: { name: "Пробное", kind: "trial", visits_count: 1, personal_count: 0 },
        }),
      ],
      club,
      TODAY,
    );
    expect(call).toHaveLength(1);
  });
  test("два живых — строка по тому, что раньше, второй — в «Ещё у клиента»", () => {
    const { call } = callLists(
      [
        row({ client: "a", visits_left: 6 }),
        row({
          client: "a",
          balance_kind: "personal",
          personal_left: 1,
          memberships: { name: "5 перс.", kind: "personal", visits_count: 0, personal_count: 5 },
        }),
      ],
      club,
      TODAY,
    );
    expect(call).toHaveLength(1);
    expect(call[0].membership).toBe("5 перс.");
    expect(call[0].other).toContain("8 занятий");
  });
  test("закончился недавно — в «Закончился», давно — нет", () => {
    const { call, lapsed } = callLists(
      [
        row({ client: "свежий", status: "expired", ends_at: "2026-12-01" }),
        row({ client: "давний", status: "expired", ends_at: "2026-05-01" }),
        row({ client: "отходил", status: "expired", visits_left: 0, ends_at: "2027-01-10" }),
        row({ client: "возврат", status: "refunded" }),
      ],
      club,
      TODAY,
    );
    expect(call).toEqual([]);
    expect(lapsed.map((l) => [l.client, l.how])).toEqual([
      ["Тестова отходил", "Закончились занятия"],
      ["Тестова свежий", "Истёк срок"],
    ]);
    expect(lapsed[1].daysAgo).toBe(9);
    expect(lapsed[1].priority).toBe(1);
  });
  test("active с прошедшим сроком — закончился", () => {
    const { lapsed } = callLists([row({ client: "a", ends_at: "2026-12-05" })], club, TODAY);
    expect(lapsed).toHaveLength(1);
  });
});
