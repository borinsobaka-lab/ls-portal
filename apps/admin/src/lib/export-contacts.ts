import { clientName } from "@/lib/format";
import { MEMBERSHIP_KIND_LABEL, type MembershipKind } from "@/lib/payments";
import { effectiveStatus, MEMBERSHIP_STATUS_LABEL } from "@/lib/membership-status";

/**
 * «Экспорт» → выгрузки под акцию (решение владельца 2026-12-10): почты для
 * рассылки писем, телефоны для SMS и база для прозвона с порядком «кого
 * звонить первым». Здесь — только разбор строк базы (без сети и без xlsx),
 * страница — routes/_authenticated/export.tsx, тест — рядом.
 *
 * Порядок прозвона. У абонемента два конца — срок и остаток занятий; что
 * наступит раньше, то и важно. Остаток переводится в дни по темпу клиента:
 * сколько он уже отходил по этому абонементу с начала (не меньше 14 дней
 * истории; иначе — 2 занятия в неделю). «Закончится через ≈ N дн.» =
 * меньшее из «дней до окончания» и «остаток ÷ темп» — по нему и сортируется
 * список (при равенстве — меньший остаток выше). Приоритет: 1 — до 14 дней,
 * 2 — до 30, 3 — дальше.
 *
 * Кто уже купил следующий абонемент и ещё не начал его («Ожидает» — ждёт в
 * очереди, или «Ожидает посещения»; кроме пробного и разового — то же
 * правило, что у «Руководителю» дашборда), в прозвон не входит: акцией его
 * не продать, а звонок отнимает время у тех, кому продать можно. Такие — на
 * отдельном листе «Уже продлили». Абонемент закончился и нового нет (за
 * последние 90 дней) — лист «Закончился, не продлили»: тёплые клиенты для
 * акции, звонить им тоже; приоритет — по давности (lapsedPriority).
 */

export const LAPSED_DAYS = 90;
const DEFAULT_PACE = 2 / 7; // занятий в день: 2 в неделю
const MIN_HISTORY_DAYS = 14;

export type ContactClientRow = {
  id: string;
  email: string | null;
  phone: string | null;
  phone2: string | null;
  /** Учётная запись приложения — входил хоть раз. */
  user_id?: string | null;
  app_last_seen_at?: string | null;
  last_visit_date?: string | null;
  registration_date?: string | null;
  created_at?: string | null;
  /** Откуда карточка: import (1С) и carryover заведены заливкой — их created_at не контакт. */
  source?: string | null;
};

const text = (v: string | null | undefined) => (v ?? "").trim();

// ── Сегменты рассылки (решение владельца 2026-12-10) ─────────────────────
//
// База телефонов большая: много давних клиентов из 1С. «Тёплые» — был в
// приложении (есть учётная запись приложения или приложение сообщало о себе)
// или последний контакт с клубом не старше WARM_MONTHS месяцев; «Холодные» —
// все остальные (контакт раньше или его дата неизвестна).
// Контакт — то, что база хранит с настоящей датой: посещение
// (last_visit_date), открытие приложения, покупка и абонемент (у
// перенесённых из 1С даты продажи и срока — из 1С), действующий абонемент
// (= контакт сегодня), комментарий сотрудника о клиенте, регистрация
// карточки (у заведённых заливкой created_at — день заливки, не контакт).

export type Segment = "warm" | "cold" | "all";
export const WARM_MONTHS = 5;
export const SEGMENT_LABEL: Record<Segment, string> = {
  warm: "Тёплые",
  cold: "Холодные",
  all: "Все клиенты",
};

/** Абонемент для «последнего контакта». */
export type TouchMembershipRow = {
  client_id: string;
  status: string | null;
  started_at: string | null;
  ends_at: string | null;
  created_at: string | null;
  starts_on_first_visit?: boolean | null;
};

const LIVE_TOUCH = new Set(["active", "awaiting", "frozen", "pending"]);
const maxDay = (a: string | null, b: string | null | undefined) => {
  const d = b ? b.slice(0, 10) : null;
  return d && (!a || d > a) ? d : a;
};

/** Дата, когда абонемент последний раз «касался» клиента. */
export function membershipTouch(m: TouchMembershipRow, today: string): string | null {
  const status = effectiveStatus(m, today);
  // Действующий, ждёт, заморожен — клиент клуба сейчас.
  if (LIVE_TOUCH.has(status)) return today;
  let at = maxDay(maxDay(null, m.created_at), m.started_at);
  // Истёк по сроку — был клиентом до конца срока. Отходил раньше срока
  // (срок впереди) — конец не в счёт, посещения видны в last_visit_date.
  const ends = m.ends_at?.slice(0, 10) ?? null;
  if (status === "expired" && ends && ends < today) at = maxDay(at, ends);
  return at && at > today ? today : at;
}

/** Последний контакт клиента: карточка + абонементы и комментарии (по id клиента). */
export function lastTouches(
  clients: ContactClientRow[],
  memberships: TouchMembershipRow[],
  comments: { client_id: string; created_at: string }[],
  today: string,
): Map<string, string> {
  const out = new Map<string, string>();
  const bump = (id: string, d: string | null | undefined) => {
    const next = maxDay(out.get(id) ?? null, d);
    if (next) out.set(id, next > today ? today : next);
  };
  for (const c of clients) {
    bump(c.id, c.last_visit_date);
    bump(c.id, c.app_last_seen_at);
    bump(c.id, c.registration_date);
    if (c.source !== "import" && c.source !== "carryover") bump(c.id, c.created_at);
  }
  for (const m of memberships) bump(m.client_id, membershipTouch(m, today));
  for (const x of comments) bump(x.client_id, x.created_at);
  return out;
}

/** Та же дата WARM_MONTHS месяцев назад (31-е → последний день месяца). */
export function warmCutoff(today: string, months = WARM_MONTHS): string {
  const [y, m, d] = today.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 - months, 1));
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

export const inApp = (c: ContactClientRow) => Boolean(c.user_id || c.app_last_seen_at);

export function segmentClients(
  clients: ContactClientRow[],
  segment: Segment,
  touches: Map<string, string>,
  today: string,
): ContactClientRow[] {
  if (segment === "all") return clients;
  const cutoff = warmCutoff(today);
  const isWarm = (c: ContactClientRow) => inApp(c) || (touches.get(c.id) ?? "") >= cutoff;
  return clients.filter((c) => isWarm(c) === (segment === "warm"));
}

// ── Язык клиента ─────────────────────────────────────────────────────────

export type Lang = "ru" | "ka" | "en";
export const LANG_LABEL: Record<Lang, string> = {
  ru: "Русский",
  ka: "Грузинский",
  en: "Английский",
};
export const LANG_UNKNOWN = "Язык неизвестен";

/** Ответ RPC client_languages: что знает о языке приложение. */
export type LanguageInfo = {
  app: string | null;
  device: string | null;
  signup: string | null;
};
export type LanguageMap = Record<string, LanguageInfo | undefined>;

const asLang = (v: string | null | undefined): Lang | null => {
  const code = text(v).toLowerCase().slice(0, 2);
  return code === "ru" || code === "ka" || code === "en" ? code : null;
};

/**
 * Язык клиента. У приложения английский по умолчанию, поэтому «en» — ещё не
 * выбор: сначала выбранный русский или грузинский (в приложении, затем на
 * экране входа), потом язык телефона, и только потом английский. Клиент
 * приложение не открывал — null (неизвестен).
 */
export function clientLanguage(info: LanguageInfo | null | undefined): Lang | null {
  if (!info) return null;
  const app = asLang(info.app);
  const signup = asLang(info.signup);
  const device = asLang(info.device);
  if (app === "ru" || app === "ka") return app;
  if (signup === "ru" || signup === "ka") return signup;
  if (device) return device;
  if (app || signup) return "en";
  return null;
}

export const langLabel = (l: Lang | null) => (l ? LANG_LABEL[l] : "");

/** Контакт для рассылки: язык клиента (null — неизвестен), был ли в приложении, последний контакт. */
export type Contact = {
  value: string;
  lang: Lang | null;
  inApp: boolean;
  lastTouch: string | null;
};

function collect(
  clients: ContactClientRow[],
  values: (c: ContactClientRow) => (string | null)[],
  langs: LanguageMap,
  touches: Map<string, string>,
): Contact[] {
  const seen = new Map<string, Contact>();
  for (const c of clients) {
    const lang = clientLanguage(langs[c.id]);
    const touch = touches.get(c.id) ?? null;
    for (const v of values(c)) {
      if (!v) continue;
      const prev = seen.get(v);
      // Один адрес у двух карточек — известный язык, «был» и свежий контакт.
      seen.set(v, {
        value: v,
        lang: prev?.lang ?? lang,
        inApp: Boolean(prev?.inApp) || inApp(c),
        lastTouch: maxDay(prev?.lastTouch ?? null, touch),
      });
    }
  }
  return [...seen.values()].sort((a, b) => a.value.localeCompare(b.value));
}

const emailOf = (v: string | null | undefined) => {
  const e = text(v).toLowerCase().replace(/\s+/g, "");
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : null;
};

/** Почты без повторов: нижний регистр, без пробелов, только похожие на адрес. */
export function emailList(
  clients: ContactClientRow[],
  langs: LanguageMap = {},
  touches: Map<string, string> = new Map(),
): Contact[] {
  return collect(clients, (c) => [emailOf(c.email)], langs, touches);
}

/**
 * Номер в международном виде: «+79161234567». Российский через «8» или без
 * кода («8 916 …», «916 …») получает +7, грузинский без кода («555 12 34 56»,
 * «0555…») — +995; что не похоже на номер — null.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  const digits = text(raw).replace(/\D/g, "");
  if (!digits) return null;
  if (/^8\d{10}$/.test(digits)) return `+7${digits.slice(1)}`;
  if (/^9\d{9}$/.test(digits)) return `+7${digits}`;
  if (/^5\d{8}$/.test(digits)) return `+995${digits}`;
  if (/^05\d{8}$/.test(digits)) return `+995${digits.slice(1)}`;
  if (/^00\d{9,15}$/.test(digits)) return `+${digits.slice(2)}`;
  if (digits.length >= 10 && digits.length <= 15) return `+${digits}`;
  return null;
}

/** Телефоны без повторов: оба номера карточки, международный вид. */
export function phoneList(
  clients: ContactClientRow[],
  langs: LanguageMap = {},
  touches: Map<string, string> = new Map(),
): Contact[] {
  return collect(
    clients,
    (c) => [normalizePhone(c.phone), normalizePhone(c.phone2)],
    langs,
    touches,
  );
}

/** Телефоны клиента через запятую (без повторов). */
export function phonesOf(c: { phone: string | null; phone2: string | null }): string {
  const out: string[] = [];
  for (const p of [c.phone, c.phone2]) {
    const n = normalizePhone(p) ?? (text(p) || null);
    if (n && !out.includes(n)) out.push(n);
  }
  return out.join(", ");
}

// ── База для прозвона ────────────────────────────────────────────────────

export type CallMembershipRow = {
  id: string;
  studio_id: string;
  status: string | null;
  balance_kind: string | null;
  started_at: string | null;
  ends_at: string | null;
  visits_left: number | null;
  personal_left: number | null;
  starts_on_first_visit: boolean | null;
  created_at: string;
  clients: {
    id: string;
    full_name: string | null;
    first_name: string | null;
    last_name: string | null;
    phone: string | null;
    phone2: string | null;
    last_visit_date: string | null;
  } | null;
  memberships: {
    name: string | null;
    kind: string | null;
    visits_count: number | null;
    personal_count: number | null;
  } | null;
};

/** Есть сейчас: действует, ждёт первого посещения, заморожен. */
const LIVE = new Set(["active", "awaiting", "frozen"]);
/** Не считаются купленным следующим абонементом. */
const NOT_RENEWAL = new Set(["trial", "single"]);

export type CallLine = {
  priority: 1 | 2 | 3;
  client: string;
  phones: string;
  club: string;
  membership: string;
  status: string;
  endsAt: string | null;
  daysLeft: number | null;
  /** Остаток занятий (у пакета персональных — персональных); null — без лимита. */
  left: number | null;
  /** Закончится через ≈ дней (меньшее из срока и остатка по темпу); null — не известно. */
  forecast: number | null;
  /** Что закончится раньше: «Занятия» / «Срок». */
  endsFirst: string;
  lastVisit: string | null;
  /** Язык клиента — «Русский»…, пусто — неизвестен. */
  lang: string;
  /** Другие действующие абонементы клиента. */
  other: string;
};

export type LapsedLine = {
  /** 1 — закончился до 14 дней назад, 2 — до 45, 3 — раньше (lapsedPriority). */
  priority: 1 | 2 | 3;
  client: string;
  phones: string;
  club: string;
  membership: string;
  kind: string;
  endedAt: string | null;
  daysAgo: number | null;
  how: string;
  lastVisit: string | null;
  lang: string;
};

export type RenewedLine = {
  client: string;
  phones: string;
  club: string;
  membership: string;
  endsAt: string | null;
  left: number | null;
  renewal: string;
};

export type CallLists = { call: CallLine[]; lapsed: LapsedLine[]; renewed: RenewedLine[] };

/** Дней от a до b (обе YYYY-MM-DD). */
export function daysBetween(a: string, b: string): number {
  const t = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  return Math.round((t(b) - t(a)) / 86_400_000);
}

const day = (v: string | null) => (v ? v.slice(0, 10) : null);
const kindOf = (m: CallMembershipRow) => (m.balance_kind === "personal" ? "personal" : "group");
const leftOf = (m: CallMembershipRow) =>
  kindOf(m) === "personal" ? m.personal_left : m.visits_left;
const nameOf = (m: CallMembershipRow) => text(m.memberships?.name) || "Абонемент";

function kindLabel(kind: string | null | undefined): string {
  if (!kind) return "";
  return MEMBERSHIP_KIND_LABEL[kind as MembershipKind] ?? kind;
}

type Urgency = {
  daysLeft: number | null;
  left: number | null;
  forecast: number | null;
  endsFirst: string;
};

/** Когда закончится абонемент: срок или остаток по темпу клиента — что раньше. */
export function urgencyOf(m: CallMembershipRow, today: string): Urgency {
  const ends = day(m.ends_at);
  const daysLeft = ends ? daysBetween(today, ends) : null;
  const left = leftOf(m);
  const total =
    kindOf(m) === "personal" ? m.memberships?.personal_count : m.memberships?.visits_count;
  const started = day(m.started_at);
  let pace = DEFAULT_PACE;
  if (total && left != null && started) {
    const elapsed = daysBetween(started, today);
    const used = total - left;
    if (elapsed >= MIN_HISTORY_DAYS && used > 0)
      pace = Math.min(1, Math.max(1 / 14, used / elapsed));
  }
  const byVisits = left != null ? Math.round(left / pace) : null;
  let forecast: number | null;
  let endsFirst: string;
  if (byVisits == null && daysLeft == null) [forecast, endsFirst] = [null, ""];
  else if (byVisits == null) [forecast, endsFirst] = [daysLeft, "Срок"];
  else if (daysLeft == null || byVisits < daysLeft) [forecast, endsFirst] = [byVisits, "Занятия"];
  else [forecast, endsFirst] = [daysLeft, "Срок"];
  return { daysLeft, left, forecast: forecast == null ? null : Math.max(0, forecast), endsFirst };
}

/**
 * Приоритет закончившегося: чем недавнее, тем привычка ходить свежее и
 * тем легче вернуть — 1 до 14 дней назад, 2 — до 45, 3 — раньше
 * (дата неизвестна — 3).
 */
export function lapsedPriority(daysAgo: number | null): 1 | 2 | 3 {
  if (daysAgo == null) return 3;
  if (daysAgo <= 14) return 1;
  if (daysAgo <= 45) return 2;
  return 3;
}

export function priorityOf(forecast: number | null): 1 | 2 | 3 {
  if (forecast == null) return 3;
  if (forecast <= 14) return 1;
  if (forecast <= 30) return 2;
  return 3;
}

const cmp = (a: number | null, b: number | null) => (a ?? 1e9) - (b ?? 1e9);

function describe(m: CallMembershipRow): string {
  const left = leftOf(m);
  const ends = day(m.ends_at);
  const parts = [nameOf(m)];
  if (left != null) parts.push(`ост. ${left}`);
  if (ends) parts.push(`до ${ends.split("-").reverse().join(".")}`);
  return parts.join(", ");
}

export function callLists(
  rows: CallMembershipRow[],
  clubName: (studioId: string) => string,
  today: string,
  langs: LanguageMap = {},
): CallLists {
  const byClient = new Map<string, CallMembershipRow[]>();
  for (const r of rows) {
    if (!r.clients) continue;
    const list = byClient.get(r.clients.id) ?? [];
    list.push(r);
    byClient.set(r.clients.id, list);
  }

  const call: (CallLine & { sortLeft: number | null })[] = [];
  const lapsed: LapsedLine[] = [];
  const renewed: RenewedLine[] = [];

  for (const list of byClient.values()) {
    const c = list[0].clients!;
    const base = {
      client: clientName(c),
      phones: phonesOf(c),
      lastVisit: day(c.last_visit_date),
      lang: langLabel(clientLanguage(langs[c.id])),
    };
    const status = (m: CallMembershipRow) => effectiveStatus(m, today);
    const live = list.filter((m) => LIVE.has(status(m)));

    // Следующий уже куплен и не начат (правило «Руководителю» дашборда):
    // ждёт в очереди или ждёт первого посещения — кроме пробного и разового.
    const bought = list.filter(
      (m) =>
        (status(m) === "pending" || status(m) === "awaiting") &&
        !NOT_RENEWAL.has(m.memberships?.kind ?? ""),
    );
    const open = live.filter((m) => !bought.includes(m));

    if (bought.length) {
      const cur = open[0] ?? null;
      renewed.push({
        ...base,
        club: clubName((cur ?? bought[0]).studio_id),
        membership: cur ? nameOf(cur) : "",
        endsAt: cur ? day(cur.ends_at) : null,
        left: cur ? leftOf(cur) : null,
        renewal: bought.map(nameOf).join("; "),
      });
      continue;
    }

    if (open.length) {
      const ranked = open
        .map((m) => ({ m, u: urgencyOf(m, today) }))
        .sort((a, b) => cmp(a.u.forecast, b.u.forecast) || cmp(a.u.left, b.u.left));
      const { m, u } = ranked[0];
      call.push({
        ...base,
        priority: priorityOf(u.forecast),
        club: clubName(m.studio_id),
        membership: nameOf(m),
        status: MEMBERSHIP_STATUS_LABEL[status(m)] ?? status(m),
        endsAt: day(m.ends_at),
        daysLeft: u.daysLeft,
        left: u.left,
        forecast: u.forecast,
        endsFirst: u.endsFirst,
        other: ranked
          .slice(1)
          .map((x) => describe(x.m))
          .join("; "),
        sortLeft: u.left,
      });
      continue;
    }

    // Нового нет: последний закончившийся (не возврат и не отмена).
    const ended = list
      .filter((m) => status(m) === "expired")
      .map((m) => {
        const ends = day(m.ends_at);
        const byTerm = ends != null && ends < today;
        // Отходил занятия раньше срока — конец по последнему посещению.
        const endedAt = byTerm ? ends : (base.lastVisit ?? ends);
        return { m, endedAt, how: byTerm ? "Истёк срок" : "Закончились занятия" };
      })
      .sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? ""));
    const last = ended[0];
    if (!last) continue;
    const daysAgo = last.endedAt ? daysBetween(last.endedAt, today) : null;
    if (daysAgo != null && daysAgo > LAPSED_DAYS) continue;
    lapsed.push({
      ...base,
      priority: lapsedPriority(daysAgo == null ? null : Math.max(0, daysAgo)),
      club: clubName(last.m.studio_id),
      membership: nameOf(last.m),
      kind: kindLabel(last.m.memberships?.kind),
      endedAt: last.endedAt,
      daysAgo: daysAgo == null ? null : Math.max(0, daysAgo),
      how: last.how,
    });
  }

  call.sort(
    (a, b) =>
      cmp(a.forecast, b.forecast) ||
      cmp(a.sortLeft, b.sortLeft) ||
      cmp(a.daysLeft, b.daysLeft) ||
      a.client.localeCompare(b.client, "ru"),
  );
  lapsed.sort((a, b) => cmp(a.daysAgo, b.daysAgo) || a.client.localeCompare(b.client, "ru"));
  renewed.sort((a, b) => a.client.localeCompare(b.client, "ru"));
  return { call: call.map(({ sortLeft: _, ...l }) => l), lapsed, renewed };
}
