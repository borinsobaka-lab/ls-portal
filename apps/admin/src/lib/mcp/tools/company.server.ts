import { z } from "zod/v4";

import { zonedIso } from "../time";
import { defineTool, ToolError, zDate, zId, zLimit, type ToolContext, type ToolDef } from "../tool";

/**
 * «Компания»: оргструктура, карточка сотрудника, кто в сети, дни рождения и
 * отсутствия — те же RPC, что у страниц раздела (`company_*`, `person_card`,
 * `people_*`). Поиск человека по имени — общий инструмент `people_find`.
 */

type UnitRow = {
  id: string;
  parent_id: string | null;
  name: string;
  description: string | null;
  sort_order: number;
  members: { user_id: string; role: string }[] | null;
};
type PersonCard = {
  user_id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  position_name: string | null;
  user_type: string | null;
  blocked: boolean;
  active: boolean;
  units: { name: string; role: string }[] | null;
  clubs: { name: string; role: string }[] | null;
  owned_clubs: string[] | null;
  limited: boolean;
  can_message: boolean;
  can_task: boolean;
};
type BirthdayInfo = {
  day: string | null;
  year: number | null;
  show_year: boolean;
  can_edit: boolean;
};
type AbsenceRow = {
  id: string;
  user_id: string;
  kind: string;
  starts_on: string;
  ends_on: string;
  note: string | null;
  can_edit: boolean;
};
type PresenceRow = { user_id: string; last_seen_at: string };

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
const CLUB_ROLE: Record<string, string> = {
  owner: "владелец",
  admin: "администратор",
  trainer: "тренер",
};
const ABSENCE_KINDS = ["vacation", "sick", "trip", "dayoff", "other"] as const;
const ABSENCE_LABEL: Record<string, string> = {
  vacation: "отпуск",
  sick: "больничный",
  trip: "командировка",
  dayoff: "отгул",
  other: "нет на месте",
};
const ABSENCE_HELP =
  "Виды: vacation — отпуск, sick — больничный, trip — командировка, dayoff — отгул, other — нет на месте.";
const EDIT_RULE =
  "Править может сам сотрудник, его руководитель или заместитель руководителя и тот, кто управляет пользователями портала — остальным база откажет.";
/** «В сети» — пульс открытой вкладки портала за последние 2 минуты (lib/company.ts). */
const ONLINE_MS = 2 * 60_000;

const zOffset = z.number().int().min(0).default(0).describe("Сколько строк пропустить");
const nextOffset = (offset: number, shown: number, total: number) =>
  shown > 0 && offset + shown < total ? offset + shown : undefined;

const person = (id: string, names: Record<string, string>) => ({
  id,
  name: names[id] ?? "Сотрудник",
});

/** Сегодня в поясе сотрудника — ГГГГ-ММ-ДД. */
async function today(ctx: ToolContext): Promise<string> {
  const tz = await ctx.timeZone();
  return (zonedIso(new Date(), tz) ?? new Date().toISOString()).slice(0, 10);
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/** Служебный адрес человека без почты не показываем (lib/access/logic.ts). */
const realText = (v: string | null | undefined) =>
  v && !/@no-email\.invalid$/i.test(v.trim()) ? v : null;

function absenceView(a: AbsenceRow, names: Record<string, string>, day: string) {
  return {
    id: a.id,
    user: person(a.user_id, names),
    kind: a.kind,
    kind_label: ABSENCE_LABEL[a.kind] ?? a.kind,
    from: a.starts_on,
    to: a.ends_on,
    now: a.starts_on <= day && a.ends_on >= day ? true : undefined,
    note: a.note,
    can_edit: a.can_edit || undefined,
  };
}

// ================================================================ оргструктура

const structure = defineTool({
  name: "company_structure",
  section: "company",
  title: "Оргструктура компании",
  description: `Подразделения компании деревом: название, описание, руководители и заместители (id и имя), сколько
    людей в подразделении и вместе со всеми нижестоящими. members = all — ещё и рядовые сотрудники поимённо (ответ
    большой: сузьте его параметром unit_id). unit_id — только это подразделение и всё, что ниже. id подразделений
    нужны другим инструментам (назначение курса «Академии», состав чата, общий календарь). Людей, которых
    сотрудник не видит («Кому можно» в ролях), в составе нет. Должность и контакты человека — company_person.`,
  input: {
    unit_id: zId(
      "Подразделение (id из этого же инструмента) — показать только его ветку",
    ).optional(),
    members: z
      .enum(["heads", "all"])
      .default("heads")
      .describe(
        "heads — только руководители и заместители и число людей; all — весь состав поимённо",
      ),
  },
  async run(a, ctx) {
    const units = (await ctx.rpc<UnitRow[]>("company_structure")) ?? [];
    const ids = new Set(units.map((u) => u.id));
    const children = new Map<string | null, UnitRow[]>();
    for (const u of units) {
      const parent = u.parent_id && ids.has(u.parent_id) ? u.parent_id : null;
      children.set(parent, [...(children.get(parent) ?? []), u]);
    }
    for (const list of children.values()) {
      list.sort((x, y) => x.sort_order - y.sort_order || x.name.localeCompare(y.name, "ru"));
    }
    let roots = children.get(null) ?? [];
    if (a.unit_id) {
      const unit = units.find((u) => u.id === a.unit_id);
      if (!unit) throw new ToolError("Подразделение с таким id не найдено");
      roots = [unit];
    }

    // Кого показываем поимённо: в ветке, которую отдаём.
    const shown: UnitRow[] = [];
    const walk = (u: UnitRow) => {
      shown.push(u);
      for (const c of children.get(u.id) ?? []) walk(c);
    };
    roots.forEach(walk);
    const named = new Set<string>();
    for (const u of shown) {
      for (const m of u.members ?? []) {
        if (a.members === "all" || m.role !== "member") named.add(m.user_id);
      }
    }
    const names = await ctx.people(named);

    const view = (u: UnitRow): { node: Record<string, unknown>; people: Set<string> } => {
      const members = u.members ?? [];
      const of = (role: string) =>
        members.filter((m) => m.role === role).map((m) => person(m.user_id, names));
      const all = new Set(members.map((m) => m.user_id));
      const kids = (children.get(u.id) ?? []).map(view);
      for (const k of kids) for (const id of k.people) all.add(id);
      return {
        people: all,
        node: {
          id: u.id,
          name: u.name,
          description: u.description,
          heads: of("head"),
          deputies: of("deputy"),
          members: a.members === "all" ? of("member") : undefined,
          people_count: members.length,
          people_with_subunits: kids.length > 0 ? all.size : undefined,
          subunits: kids.map((k) => k.node),
        },
      };
    };
    return {
      units_total: shown.length,
      units: roots.map((r) => view(r).node),
      url: ctx.link("/company/structure"),
    };
  },
});

// ================================================================ человек

const personTool = defineTool({
  name: "company_person",
  section: "company",
  title: "Карточка сотрудника",
  description: `Карточка человека портала: должность, тип (управляющая компания, партнёр…), подразделения с ролью
    в них, клубы с ролью и клубы, где он собственник, почта и телефон, день рождения (год — если он открыт или
    сотрудник может править карточку), отсутствует ли сейчас (отпуск, больничный…), когда был на портале, можно ли
    ему писать и ставить задачи. Без user_id — карточка самого сотрудника. Если человек сотруднику не открыт
    («Кому можно» в ролях), вернётся limited: true и только имя. id человека — people_find.`,
  input: {
    user_id: zId("id человека из people_find; без него — сам сотрудник").optional(),
  },
  async run(a, ctx) {
    const userId = a.user_id ?? ctx.userId;
    const card = await ctx.rpc<PersonCard | null>("person_card", { p_user: userId });
    if (!card) throw new ToolError("Человек с таким id не найден");
    if (card.limited) {
      return {
        id: card.user_id,
        name: realText(card.full_name) ?? "Сотрудник",
        limited: true,
        note: "Этот человек сотруднику не открыт: видно только имя",
      };
    }
    const day = await today(ctx);
    const [birthday, absences, presence, tz] = await Promise.all([
      ctx.rpc<BirthdayInfo>("people_birthday_get", { p_user: userId }),
      ctx.rpc<AbsenceRow[]>("people_absences_list", { p_from: day, p_to: day }),
      ctx.rpc<PresenceRow[]>("company_presence"),
      ctx.timeZone(),
    ]);
    const absence = (absences ?? []).find((x) => x.user_id === userId);
    const seen = (presence ?? []).find((x) => x.user_id === userId)?.last_seen_at;
    return {
      id: card.user_id,
      name: realText(card.full_name) ?? realText(card.email) ?? "Сотрудник",
      position: card.position_name,
      type: card.user_type ? (USER_TYPE[card.user_type] ?? card.user_type) : null,
      units: (card.units ?? []).map((u) => ({ name: u.name, role: UNIT_ROLE[u.role] ?? u.role })),
      clubs: (card.clubs ?? []).map((c) => ({ name: c.name, role: CLUB_ROLE[c.role] ?? c.role })),
      owned_clubs: card.owned_clubs ?? [],
      email: realText(card.email),
      phone: card.phone,
      portal_access: card.blocked
        ? "заблокирован"
        : card.active
          ? undefined
          : "нет доступа к порталу",
      can: [card.can_message && "писать", card.can_task && "ставить задачи"].filter(Boolean),
      birthday: birthday?.day
        ? {
            month_day: birthday.day,
            year: birthday.year,
            year_visible_to_all: birthday.show_year,
          }
        : undefined,
      can_edit_birthday_and_absences: birthday?.can_edit || undefined,
      absent_now: absence
        ? {
            kind_label: ABSENCE_LABEL[absence.kind] ?? absence.kind,
            from: absence.starts_on,
            to: absence.ends_on,
            note: absence.note,
          }
        : undefined,
      online: seen && Date.now() - Date.parse(seen) < ONLINE_MS ? true : undefined,
      last_seen_at: zonedIso(seen, tz),
    };
  },
});

const online = defineTool({
  name: "company_online",
  section: "company",
  title: "Кто сейчас в сети",
  description: `Кто сейчас на портале: online — портал открыт перед глазами в последние 2 минуты (как «в сети» в
    портале), recently — были в последние 10 минут. С именами и временем последней активности в поясе сотрудника.
    Кто заходил раньше, этот инструмент не показывает. Людей, которых сотрудник не видит, в ответе нет.`,
  input: { limit: zLimit(300, 100) },
  async run(a, ctx) {
    const rows = ((await ctx.rpc<PresenceRow[]>("company_presence")) ?? []).sort(
      (x, y) => Date.parse(y.last_seen_at) - Date.parse(x.last_seen_at),
    );
    const part = rows.slice(0, a.limit);
    const [names, tz] = await Promise.all([ctx.people(part.map((r) => r.user_id)), ctx.timeZone()]);
    const now = Date.now();
    const isOnline = (r: PresenceRow) => now - Date.parse(r.last_seen_at) < ONLINE_MS;
    const view = (r: PresenceRow) => ({
      ...person(r.user_id, names),
      last_seen_at: zonedIso(r.last_seen_at, tz),
    });
    return {
      now: zonedIso(new Date(now), tz),
      online_total: rows.filter(isOnline).length,
      recently_total: rows.filter((r) => !isOnline(r)).length,
      online: part.filter(isOnline).map(view),
      recently: part.filter((r) => !isOnline(r)).map(view),
      note: rows.length === 0 ? "Сейчас на портале никого нет" : undefined,
    };
  },
});

// ================================================================ дни рождения

const birthdays = defineTool({
  name: "company_birthdays",
  section: "company",
  title: "Ближайшие дни рождения",
  description: `Дни рождения коллег в ближайшие days дней (с сегодняшнего): кто, дата, через сколько дней, сколько
    лет исполнится — только у тех, кто открыл год рождения. У кого дата не указана, тех в списке нет. Свою дату
    или дату подчинённого задаёт company_birthday_set. Следующая страница — offset = next_offset.`,
  input: {
    days: z
      .number()
      .int()
      .min(0)
      .max(366)
      .default(30)
      .describe("На сколько дней вперёд (0 — только сегодня)"),
    limit: zLimit(300, 100),
    offset: zOffset,
  },
  async run(a, ctx) {
    const rows =
      (await ctx.rpc<{ user_id: string; date: string; age: number | null }[]>(
        "people_birthdays_upcoming",
        { p_days: a.days },
      )) ?? [];
    const part = rows.slice(a.offset, a.offset + a.limit);
    const [names, day] = await Promise.all([ctx.people(part.map((r) => r.user_id)), today(ctx)]);
    return {
      today: day,
      total: rows.length,
      next_offset: nextOffset(a.offset, part.length, rows.length),
      birthdays: part.map((r) => {
        const inDays = daysBetween(day, r.date);
        return {
          ...person(r.user_id, names),
          date: r.date,
          in_days: inDays,
          today: inDays === 0 ? true : undefined,
          turns: r.age,
        };
      }),
      url: ctx.link("/company/birthdays"),
    };
  },
});

const birthdaySet = defineTool({
  name: "company_birthday_set",
  section: "company",
  title: "Указать день рождения",
  description: `Записывает или убирает дату рождения — свою (без user_id) или другого человека. ${EDIT_RULE}
    show_year — показывать ли год (и возраст) коллегам: false — видят только день и месяц; не передан — остаётся как
    было (у новой даты — скрыт). date: null — убрать дату. В день рождения коллегам по подразделениям приходит уведомление. Текущее значение — company_person.`,
  write: true,
  idempotent: true,
  input: {
    user_id: zId("Чей день рождения (id из people_find); без него — самого сотрудника").optional(),
    date: zDate("Дата рождения полностью, с годом")
      .nullable()
      .describe("Дата рождения ГГГГ-ММ-ДД; null — убрать"),
    show_year: z
      .boolean()
      .optional()
      .describe("Показывать год рождения и возраст коллегам; без него — как было"),
  },
  async run(a, ctx) {
    const userId = a.user_id ?? ctx.userId;
    if (a.date && a.date > (await today(ctx))) {
      throw new ToolError("Дата рождения не может быть в будущем");
    }
    // Не передали show_year — не сбрасываем то, что человек выбрал сам.
    const showYear =
      a.show_year ??
      (a.date
        ? !!(await ctx.rpc<BirthdayInfo>("people_birthday_get", { p_user: userId }))?.show_year
        : false);
    await ctx.rpc("people_birthday_save", {
      p_user: userId,
      p_date: a.date,
      p_show_year: showYear,
    });
    const [info, names] = await Promise.all([
      ctx.rpc<BirthdayInfo>("people_birthday_get", { p_user: userId }),
      ctx.people([userId]),
    ]);
    return {
      user: person(userId, names),
      birthday: info?.day
        ? { month_day: info.day, year: info.year, year_visible_to_all: info.show_year }
        : "не указан",
    };
  },
});

// ================================================================ отсутствия

const absences = defineTool({
  name: "company_absences",
  section: "company",
  title: "Отсутствия сотрудников",
  description: `Кто и когда отсутствует за период (отпуск, больничный, командировка, отгул, «нет на месте»):
    человек, вид, даты «с — по» включительно, now — отсутствует сегодня. Без дат — с сегодняшнего дня на 30 дней.
    Период — не больше 400 дней. Заметку (note) и can_edit видит только тот, кто может править эту запись. id
    записи нужен для company_absence_save и company_absence_delete. Следующая страница — offset = next_offset.
    ${ABSENCE_HELP}`,
  input: {
    from: zDate("Начало периода (по умолчанию — сегодня)").optional(),
    to: zDate("Конец периода (по умолчанию — через 30 дней после начала)").optional(),
    user_id: zId("Только отсутствия этого человека (id из people_find)").optional(),
    limit: zLimit(300, 100),
    offset: zOffset,
  },
  async run(a, ctx) {
    const day = await today(ctx);
    const from = a.from ?? day;
    const to = a.to ?? addDays(from, 30);
    if (to < from) throw new ToolError("Конец периода (to) раньше начала (from)");
    if (daysBetween(from, to) > 400) throw new ToolError("Период — не больше 400 дней");
    const all =
      (await ctx.rpc<AbsenceRow[]>("people_absences_list", { p_from: from, p_to: to })) ?? [];
    const rows = a.user_id ? all.filter((r) => r.user_id === a.user_id) : all;
    const part = rows.slice(a.offset, a.offset + a.limit);
    const names = await ctx.people(part.map((r) => r.user_id));
    return {
      from,
      to,
      today: day,
      total: rows.length,
      next_offset: nextOffset(a.offset, part.length, rows.length),
      absences: part.map((r) => absenceView(r, names, day)),
      url: ctx.link("/company/absences"),
    };
  },
});

/**
 * Запись об отсутствии по id: база отдаёт их только периодами до 400 дней —
 * смотрим вокруг сегодняшнего дня (±200), затем дальше (до ±600).
 */
async function findAbsence(ctx: ToolContext, id: string): Promise<AbsenceRow | null> {
  const day = await today(ctx);
  const load = async (from: number, to: number) =>
    (await ctx.rpc<AbsenceRow[]>("people_absences_list", {
      p_from: addDays(day, from),
      p_to: addDays(day, to),
    })) ?? [];
  const near = (await load(-200, 200)).find((r) => r.id === id);
  if (near) return near;
  const far = await Promise.all([load(-600, -200), load(200, 600)]);
  return far.flat().find((r) => r.id === id) ?? null;
}

const absenceSave = defineTool({
  name: "company_absence_save",
  section: "company",
  title: "Записать отсутствие",
  description: `Добавляет отсутствие (без id — нужны kind, from, to; без user_id — самому сотруднику) или меняет
    существующее (id из company_absences): передавайте только то, что меняется, — человек, вид, даты и заметка
    остаются прежними; note: null — убрать заметку. ${EDIT_RULE} Даты «с — по» включительно, не дольше года.
    Отсутствие видят все коллеги (в карточке человека, «Компании», календаре), заметку — только те, кто может
    править. Уведомлений никому не уходит. ${ABSENCE_HELP}`,
  write: true,
  input: {
    id: zId("id записи из company_absences — изменить её; без id — новая запись").optional(),
    user_id: zId(
      "Кто отсутствует (id из people_find); у новой записи без него — сам сотрудник, при правке — как было",
    ).optional(),
    kind: z.enum(ABSENCE_KINDS).optional().describe("Вид отсутствия (у новой записи обязателен)"),
    from: zDate("Первый день отсутствия (у новой записи обязателен)").optional(),
    to: zDate("Последний день отсутствия, включительно (у новой записи обязателен)").optional(),
    note: z
      .string()
      .max(200)
      .nullable()
      .optional()
      .describe("Заметка — видят только те, кто может править запись; null — убрать"),
  },
  async run(a, ctx) {
    let userId = a.user_id;
    let { kind, from, to, note } = a;
    if (a.id) {
      const complete =
        userId !== undefined &&
        kind !== undefined &&
        from !== undefined &&
        to !== undefined &&
        note !== undefined;
      // Недостающее берём из самой записи: иначе правка дат переписала бы
      // отсутствие на вызывающего и стёрла заметку.
      const current = complete ? null : await findAbsence(ctx, a.id);
      if (!complete && !current) {
        throw new ToolError(
          "Запись с таким id не найдена среди отсутствий за 600 дней до и после сегодняшнего дня. Проверьте id (company_absences) или передайте все поля: user_id, kind, from, to и note",
        );
      }
      if (current && !current.can_edit) {
        throw new ToolError(`Править эту запись сотруднику нельзя. ${EDIT_RULE}`);
      }
      userId ??= current?.user_id;
      kind ??= current?.kind as (typeof ABSENCE_KINDS)[number] | undefined;
      from ??= current?.starts_on;
      to ??= current?.ends_on;
      if (note === undefined) note = current?.note ?? null;
    } else {
      userId ??= ctx.userId;
    }
    if (!userId || !kind || !from || !to) {
      throw new ToolError("Для новой записи нужны kind, from и to");
    }
    if (to < from) throw new ToolError("Последний день (to) раньше первого (from)");
    if (daysBetween(from, to) > 366) throw new ToolError("Отсутствие — не дольше года");
    const id = await ctx.rpc<string>("people_absence_save", {
      p_id: a.id ?? null,
      p_user: userId,
      p_kind: kind,
      p_from: from,
      p_to: to,
      p_note: note ?? null,
    });
    const names = await ctx.people([userId]);
    return {
      id,
      user: person(userId, names),
      kind_label: ABSENCE_LABEL[kind] ?? kind,
      from,
      to,
      note,
      url: ctx.link("/company/absences"),
    };
  },
});

const absenceDelete = defineTool({
  name: "company_absence_delete",
  section: "company",
  title: "Удалить отсутствие",
  description: `Удаляет запись об отсутствии по id из company_absences. ${EDIT_RULE} Вернуть нельзя — только
    записать заново.`,
  write: true,
  destructive: true,
  input: { id: zId("id записи из company_absences") },
  async run(a, ctx) {
    // База удаляет молча и несуществующее — сначала находим запись, чтобы
    // ответить, что именно удалено (окно списка — 400 дней вокруг сегодня).
    const day = await today(ctx);
    const around =
      (await ctx.rpc<AbsenceRow[]>("people_absences_list", {
        p_from: addDays(day, -200),
        p_to: addDays(day, 200),
      })) ?? [];
    const row = around.find((r) => r.id === a.id);
    await ctx.rpc("people_absence_delete", { p_id: a.id });
    if (!row) {
      return {
        deleted: "неизвестно",
        note: "Записи с таким id нет среди отсутствий за 200 дней до и после сегодняшнего дня: либо её уже удалили, либо она вне этого периода (тогда она удалена сейчас). Проверьте company_absences за нужный период.",
      };
    }
    const names = await ctx.people([row.user_id]);
    return {
      deleted: true,
      user: person(row.user_id, names),
      kind_label: ABSENCE_LABEL[row.kind] ?? row.kind,
      from: row.starts_on,
      to: row.ends_on,
    };
  },
});

const roles = defineTool({
  name: "company_roles",
  section: "company",
  title: "Роли портала и люди с ними",
  description: `Роли портала и сколько людей с каждой — как блок «Роли» в окне выбора людей. role_id — одна роль и её
    люди поимённо (id и имя): удобно, чтобы добавить всех с этой ролью в задачу, чат или встречу. Людей, которых
    сотрудник не видит («Кому можно» в ролях), здесь нет. Права роли — инструменты «Управления».`,
  input: {
    role_id: zId("Роль (id из этого же инструмента) — показать её людей").optional(),
    limit: zLimit(200, 100),
    offset: zOffset,
  },
  async run(a, ctx) {
    const list =
      (await ctx.rpc<{ id: string; name: string; user_ids: string[] }[]>("company_roles")) ?? [];
    const brief = (r: (typeof list)[number]) => ({
      id: r.id,
      name: r.name,
      people_count: r.user_ids.length,
    });
    if (!a.role_id) return { roles: list.map(brief) };
    const role = list.find((r) => r.id === a.role_id);
    if (!role) throw new ToolError("Роль с таким id не найдена или людей с ней вы не видите");
    const names = await ctx.people(role.user_ids);
    const people = role.user_ids
      .map((id) => person(id, names))
      .sort((x, y) => x.name.localeCompare(y.name, "ru") || x.id.localeCompare(y.id));
    const page = people.slice(a.offset, a.offset + a.limit);
    return {
      role: brief(role),
      people: page,
      next_offset: nextOffset(a.offset, page.length, people.length),
    };
  },
});

export const COMPANY_TOOLS: ToolDef[] = [
  structure,
  roles,
  personTool,
  online,
  birthdays,
  birthdaySet,
  absences,
  absenceSave,
  absenceDelete,
];
