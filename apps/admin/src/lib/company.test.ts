import { describe, expect, test } from "bun:test";

import {
  isOnline,
  lastSeenLabel,
  matchPerson,
  mergePresence,
  unitChildren,
  unitWithDescendants,
  type CompanyPerson,
  type CompanyUnit,
} from "./company";

const person: CompanyPerson = {
  user_id: "1",
  full_name: "Масюк Софья",
  avatar_url: null,
  email: "sonya@example.com",
  phone: "+7 912 345-67-89",
  user_type: "hq",
  position_id: "p",
  position_name: "Эксперт ОР",
  units: [{ id: "u", name: "Отдел развития", role: "member" }],
  clubs: [{ id: "c", name: "Lady Stretch Казань", role: "owner", city: "Казань" }],
  cities: ["Казань"],
  last_seen_at: null,
  visible: true,
  can_message: true,
  can_task: true,
  can_watch: true,
  can_meet: true,
};

describe("справочник", () => {
  test("поиск по словам, ё = е, телефон цифрами", () => {
    expect(matchPerson(person, "софья эксперт")).toBe(true);
    expect(matchPerson(person, "развития казань")).toBe(true);
    expect(matchPerson(person, "9123456")).toBe(true);
    expect(matchPerson(person, "софья самара")).toBe(false);
    expect(matchPerson({ ...person, full_name: "Алёна" }, "алена")).toBe(true);
    expect(matchPerson(person, "  ")).toBe(true);
  });

  test("в сети и «был»", () => {
    const now = new Date("2026-11-07T15:00:00");
    expect(isOnline(new Date(now.getTime() - 60_000).toISOString(), now.getTime())).toBe(true);
    expect(isOnline(null)).toBe(false);
    expect(lastSeenLabel(null, now)).toBe("не заходил");
    expect(lastSeenLabel(new Date(now.getTime() - 30_000).toISOString(), now)).toBe("в сети");
    expect(lastSeenLabel(new Date(now.getTime() - 10 * 60_000).toISOString(), now)).toBe(
      "был 10 мин назад",
    );
    expect(lastSeenLabel(new Date("2026-11-07T09:05:00").toISOString(), now)).toBe(
      "был сегодня в 09:05",
    );
    expect(lastSeenLabel(new Date("2026-11-06T18:40:00").toISOString(), now)).toBe(
      "был вчера в 18:40",
    );
    expect(lastSeenLabel(new Date("2026-03-03T12:00:00").toISOString(), now)).toBe("был 3 марта");
    expect(lastSeenLabel(new Date("2025-03-03T12:00:00").toISOString(), now)).toBe(
      "был 3 марта 2025",
    );
  });

  test("дерево подразделений", () => {
    const u = (id: string, parent: string | null, sort = 0): CompanyUnit => ({
      id,
      parent_id: parent,
      name: id,
      description: null,
      sort_order: sort,
      members: [],
    });
    const units = [u("b", "a", 2), u("a", null), u("c", "a", 1), u("d", "c"), u("x", "missing")];
    const children = unitChildren(units);
    expect(children.get(null)!.map((x) => x.id)).toEqual(["a", "x"]);
    expect(children.get("a")!.map((x) => x.id)).toEqual(["c", "b"]);
    expect([...unitWithDescendants(children, "a")].sort()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("«в сети» отдельным запросом", () => {
  const anna = { ...person, user_id: "a", last_seen_at: "2026-12-15T10:00:00Z" };
  const boris = { ...person, user_id: "b", last_seen_at: null };

  test("свежая отметка вписывается, остальные строки — те же объекты", () => {
    const people = [anna, boris];
    const next = mergePresence(people, [{ user_id: "b", last_seen_at: "2026-12-15T10:05:00Z" }]);
    expect(next).not.toBe(people);
    expect(next[0]).toBe(anna);
    expect(next[1].last_seen_at).toBe("2026-12-15T10:05:00Z");
  });

  test("ничего нового — тот же массив", () => {
    const people = [anna, boris];
    expect(mergePresence(people, [])).toBe(people);
    // Та же отметка в другом написании и более старая — не изменение.
    expect(
      mergePresence(people, [{ user_id: "a", last_seen_at: "2026-12-15T10:00:00+00:00" }]),
    ).toBe(people);
    expect(mergePresence(people, [{ user_id: "a", last_seen_at: "2026-12-15T09:00:00Z" }])).toBe(
      people,
    );
    expect(mergePresence(people, [{ user_id: "нет", last_seen_at: "2026-12-15T10:05:00Z" }])).toBe(
      people,
    );
  });
});
