import { z } from "zod/v4";

import { MCP_SECTION_LABEL } from "../sections";
import { zonedIso, zonedWeekday } from "../time";
import { defineTool, zLimit, type ToolDef } from "../tool";

/**
 * Общие инструменты — есть у любого подключения: кто сотрудник и что открыто
 * агенту, поиск человека по имени (id нужны почти всем остальным
 * инструментам: исполнитель задачи, участник встречи, собеседник).
 */

type PersonRow = {
  user_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  user_type: string | null;
  position_name: string | null;
  units: { id: string; name: string; role: string }[] | null;
  clubs: { id: string; name: string; role: string; city: string | null }[] | null;
  cities: string[] | null;
  last_seen_at: string | null;
  visible: boolean;
  can_message: boolean;
  can_task: boolean;
  can_meet: boolean;
};

const USER_TYPE: Record<string, string> = {
  hq: "управляющая компания",
  partner: "партнёр",
  studio: "сотрудник клуба",
  contractor: "подрядчик",
  service: "служебная запись",
};
const UNIT_ROLE: Record<string, string> = {
  head: "руководитель",
  deputy: "заместитель",
  member: "сотрудник",
};

const norm = (v: string) => v.toLowerCase().replace(/ё/g, "е");

function personBrief(p: PersonRow) {
  return {
    id: p.user_id,
    name: p.full_name,
    position: p.position_name,
    type: p.user_type ? (USER_TYPE[p.user_type] ?? p.user_type) : null,
    units: (p.units ?? []).map((u) => `${u.name} (${UNIT_ROLE[u.role] ?? u.role})`),
    cities: p.cities ?? [],
    email: p.email,
    phone: p.phone,
    // Что сотруднику можно с этим человеком («Кому можно» в ролях портала).
    can: [
      p.can_message && "писать",
      p.can_task && "ставить задачи",
      p.can_meet && "звать на встречи",
    ].filter(Boolean),
    hidden: p.visible ? undefined : true,
  };
}

const me = defineTool({
  name: "portal_me",
  section: "core",
  title: "Кто я на портале",
  description: `Сотрудник, от имени которого вы работаете: id, имя, должность, подразделения, часовой пояс и текущее
    время в нём, какие разделы портала открыты этому подключению и можно ли действовать (или только читать).
    Вызывайте первым.`,
  input: {},
  async run(_args, ctx) {
    const [people, timeZone] = await Promise.all([
      ctx.rpc<PersonRow[]>("company_people"),
      ctx.timeZone(),
    ]);
    const self = (people ?? []).find((p) => p.user_id === ctx.userId);
    const now = new Date();
    return {
      user: self ? personBrief(self) : { id: ctx.userId },
      timezone: timeZone,
      now: zonedIso(now, timeZone),
      weekday: zonedWeekday(now, timeZone),
      connection: {
        name: ctx.connection.name,
        mode: ctx.connection.canWrite ? "чтение и действия" : "только чтение",
        sections: ctx.connection.sections.map((s) => ({ key: s, title: MCP_SECTION_LABEL[s] })),
      },
      portal: ctx.link("/"),
    };
  },
});

const find = defineTool({
  name: "people_find",
  section: "core",
  title: "Найти сотрудника",
  description: `Поиск людей портала по имени, должности, подразделению, городу или почте — чтобы получить id
    человека для других инструментов (исполнитель задачи, участник встречи, собеседник в чате). Все слова запроса
    должны встретиться. В ответе — что сотруднику можно с этим человеком: писать, ставить задачи, звать на
    встречи. Без запроса — первые люди по алфавиту.`,
  input: {
    query: z
      .string()
      .max(200)
      .optional()
      .describe("Имя, фамилия, должность, отдел, город или почта"),
    limit: zLimit(100, 20),
  },
  async run(args, ctx) {
    const people = (await ctx.rpc<PersonRow[]>("company_people")) ?? [];
    const words = norm(args.query ?? "")
      .split(/\s+/)
      .filter(Boolean);
    const found = people
      .filter((p) => {
        if (words.length === 0) return true;
        const hay = norm(
          [
            p.full_name,
            p.position_name,
            p.email,
            ...(p.units ?? []).map((u) => u.name),
            ...(p.cities ?? []),
            ...(p.clubs ?? []).map((c) => c.name),
          ]
            .filter(Boolean)
            .join(" "),
        );
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => a.full_name.localeCompare(b.full_name, "ru"));
    return {
      total: found.length,
      people: found.slice(0, args.limit).map(personBrief),
    };
  },
});

export const PORTAL_TOOLS: ToolDef[] = [me, find];
