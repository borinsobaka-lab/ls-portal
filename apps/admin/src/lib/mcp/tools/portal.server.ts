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

type SelfCard = {
  full_name: string | null;
  email: string | null;
  phone: string | null;
  position_name: string | null;
  user_type: string | null;
  units: { name: string; role: string }[] | null;
  clubs: { name: string; role: string }[] | null;
};

/** Служебный адрес человека без почты не показываем. */
const realText = (v: string | null | undefined) =>
  v && !/@no-email\.invalid$/i.test(v.trim()) ? v : null;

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
    // Своя карточка — одним лёгким запросом, без всего справочника людей.
    const [card, timeZone] = await Promise.all([
      ctx.rpc<SelfCard | null>("person_card", { p_user: ctx.userId }),
      ctx.timeZone(),
    ]);
    const now = new Date();
    return {
      user: card
        ? {
            id: ctx.userId,
            name: realText(card.full_name) ?? realText(card.email) ?? "Сотрудник",
            position: card.position_name,
            type: card.user_type ? (USER_TYPE[card.user_type] ?? card.user_type) : null,
            units: (card.units ?? []).map((u) => `${u.name} (${UNIT_ROLE[u.role] ?? u.role})`),
            clubs: (card.clubs ?? []).map((c) => c.name),
            email: realText(card.email),
            phone: card.phone,
          }
        : { id: ctx.userId },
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
    встречи. Без запроса — люди по алфавиту. Следующая страница — offset = next_offset.`,
  input: {
    query: z
      .string()
      .max(200)
      .optional()
      .describe("Имя, фамилия, должность, отдел, город или почта"),
    limit: zLimit(100, 20),
    offset: z.number().int().min(0).default(0).describe("Сколько людей пропустить"),
  },
  async run(args, ctx) {
    // Ищет база (те же строки и видимость, что у справочника «Компании») — в ответ идёт только страница.
    const found = await ctx.rpc<{ total: number; people: PersonRow[] | null } | null>(
      "company_people_find",
      { p_query: args.query ?? null, p_limit: args.limit, p_offset: args.offset },
    );
    const people = found?.people ?? [];
    const total = Number(found?.total ?? 0);
    const shown = args.offset + people.length;
    return {
      total,
      next_offset: people.length > 0 && shown < total ? shown : undefined,
      people: people.map(personBrief),
    };
  },
});

export const PORTAL_TOOLS: ToolDef[] = [me, find];
