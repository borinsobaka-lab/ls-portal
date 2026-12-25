/**
 * Уведомление в ленте «Уведомлений» — строкой списка (решение владельца
 * 2026-12-24: проще, без плашек и цитат-блоков). Тексты собирает база
 * (task_notify, chat_notify_message, cal_*), здесь они раскладываются на
 * части: что случилось (`kicker`), о чём (`subject` — название задачи,
 * встречи, чата), подробности (`details`: срок, проект, когда) и цитата
 * (`quote`: комментарий, сообщение, результат). Что не узнали — показывается
 * как есть: заголовок, текст ниже. `notifLine` собирает из частей строку.
 */
import { notifSection, type NotifSectionKey } from "./present";

export type NotifDetail = {
  /** «Срок», «Проект», «Новый срок» — подпись перед значением (может не быть). */
  label: string | null;
  value: string;
};

export type NotifView = {
  section: NotifSectionKey;
  sectionLabel: string;
  /** Что случилось: «Задача просрочена», «Через 15 мин», «Вас упомянули». */
  kicker: string;
  /** О чём: название задачи, встречи, чата; null — нет. */
  subject: string | null;
  details: NotifDetail[];
  quote: { label: string | null; text: string } | null;
  /** Просрочка — единственное, что в ленте красное. */
  overdue: boolean;
};

type Source = {
  kind: string;
  title: string;
  body: string | null;
  actor_name: string | null;
};

/** «#8 bfgfdf» → «bfgfdf»: номера задач убраны из интерфейса (старые строки ленты). */
export function stripTaskNumber(s: string): string {
  return s.replace(/^#\d+\s+/, "").replace(/ · #\d+\s+/, " · ");
}

function lines(body: string | null): string[] {
  return (body ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** «Срок: вчера, 18:00 · Проект: Ремонт» → подробности. */
function taskDetails(line: string): NotifDetail[] {
  return line.split(" · ").map((part): NotifDetail => {
    const m = /^(Срок|Новый срок|Проект):\s*(.+)$/.exec(part);
    return m ? { label: m[1], value: m[2] } : { label: null, value: part };
  });
}

const QUOTE_RE = /^(Комментарий|Результат):\s*(.+)$/s;

function taskView(item: Source, base: Pick<NotifView, "section" | "sectionLabel">): NotifView {
  const [first, ...rest] = lines(item.body);
  const details: NotifDetail[] = [];
  let quote: NotifView["quote"] = null;
  for (const line of rest) {
    const q = QUOTE_RE.exec(line);
    if (q) quote = { label: q[1], text: q[2] };
    else details.push(...taskDetails(line));
  }
  return {
    ...base,
    kicker: item.title,
    subject: first ? stripTaskNumber(first) : null,
    details,
    quote,
    overdue: item.kind === "task.overdue",
  };
}

/** «Кто · Где» (чаты, комментарии задач): часть после имени автора. */
function afterActor(item: Source): string | null {
  const name = item.actor_name?.trim();
  const title = stripTaskNumber(item.title);
  if (name && title.startsWith(name + " · ")) return title.slice(name.length + 3);
  const i = title.indexOf(" · ");
  if (item.kind === "task.comment" && i > 0) return title.slice(i + 3);
  return null;
}

/** «Вас упомянули: текст» → ["Вас упомянули", "текст"]. */
function splitLead(body: string, leads: string[]): [string | null, string] {
  for (const lead of leads) {
    if (body === lead) return [lead, ""];
    if (body.startsWith(lead + ": ")) return [lead, body.slice(lead.length + 2)];
  }
  return [null, body];
}

const CAL_KICKER_RE =
  /^(Через \d+ мин|Начинается|Приглашение|Отменено|Встреча отменена|Встреча перенесена|Встреча изменена):\s*(.+)$/;

function calView(item: Source, base: Pick<NotifView, "section" | "sectionLabel">): NotifView {
  const m = CAL_KICKER_RE.exec(item.title);
  const [first, ...rest] = lines(item.body);
  const parts = first ? first.split(" · ") : [];
  const details: NotifDetail[] = [];
  let subject: string | null;
  let kicker: string;
  if (m) {
    kicker = m[1];
    subject = m[2];
    for (const p of parts) details.push({ label: null, value: p });
  } else if (item.kind === "cal.reply" || item.title === "Вас убрали из встречи") {
    // «Иван придёт» + название встречи в тексте.
    kicker = item.title;
    subject = first ?? null;
  } else {
    // Напоминание о событии на весь день: заголовок — само событие.
    kicker = item.kind === "cal.remind" ? "Напоминание" : base.sectionLabel;
    subject = item.title;
    for (const p of parts) details.push({ label: null, value: p });
  }
  for (const r of rest) details.push({ label: null, value: r });
  return { ...base, kicker, subject, details, quote: null, overdue: false };
}

export function notifView(item: Source): NotifView {
  const s = notifSection(item.kind);
  const base = { section: s.key, sectionLabel: s.label };
  const body = (item.body ?? "").trim();

  if (item.kind === "task.comment") {
    const [lead, text] = splitLead(body, ["Вас упомянули", "Ответ вам"]);
    return {
      ...base,
      kicker:
        lead === "Ответ вам"
          ? "Ответ на ваш комментарий"
          : lead
            ? "Вас упомянули в комментарии"
            : "Новый комментарий",
      subject: afterActor(item) ?? stripTaskNumber(item.title),
      details: [],
      quote: text ? { label: null, text } : null,
      overdue: false,
    };
  }
  if (item.kind.startsWith("task.") && item.kind !== "task.digest") return taskView(item, base);
  if (item.kind.startsWith("cal.")) return calView(item, base);

  if (item.kind === "chat.mention") {
    const [lead, text] = splitLead(body, ["Вас упомянули", "Ответ вам"]);
    return {
      ...base,
      kicker: lead === "Ответ вам" ? "Ответ на ваше сообщение" : (lead ?? "Упоминание"),
      // Личный чат — заголовок только имя: место — «Личные сообщения».
      subject: afterActor(item) ?? "Личные сообщения",
      details: [],
      quote: text ? { label: null, text } : null,
      overdue: false,
    };
  }
  if (item.kind === "dev.comment") {
    return {
      ...base,
      kicker: "Комментарий в «Что тестировать»",
      subject: afterActor(item) ?? item.title,
      details: [],
      quote: body ? { label: null, text: body } : null,
      overdue: false,
    };
  }
  if (item.kind === "chat.channel") {
    return {
      ...base,
      kicker: "Пост в канале",
      subject: item.title,
      details: [],
      quote: body ? { label: null, text: body } : null,
      overdue: false,
    };
  }
  if (item.kind === "chat.direct") {
    return {
      ...base,
      kicker: "Личное сообщение",
      subject: item.title,
      details: [],
      quote: body ? { label: null, text: body } : null,
      overdue: false,
    };
  }
  if (item.kind === "chat.group") {
    return {
      ...base,
      kicker: "Сообщение в группе",
      subject: item.title,
      details: [],
      quote: body ? { label: null, text: body } : null,
      overdue: false,
    };
  }
  if (item.kind === "chat.ack") {
    const m = /^«(.+?)»: (.*)$/s.exec(body);
    return {
      ...base,
      kicker: item.title,
      subject: m ? m[1] : null,
      details: [],
      quote: (m ? m[2] : body) ? { label: null, text: m ? m[2] : body } : null,
      overdue: false,
    };
  }
  if (item.kind === "chat.scheduled") {
    return {
      ...base,
      kicker: item.title,
      subject: null,
      details: [],
      quote: body ? { label: null, text: body } : null,
      overdue: false,
    };
  }
  if (item.kind === "task.digest") {
    return {
      ...base,
      kicker: item.title,
      subject: body || null,
      details: [],
      quote: null,
      overdue: true,
    };
  }
  if (item.kind === "company.birthday") {
    return {
      ...base,
      kicker: item.title,
      subject: body || null,
      details: [],
      quote: null,
      overdue: false,
    };
  }
  // Прочее (проверка уведомлений, «Диалоги VK»…): заголовок, текст ниже.
  return {
    ...base,
    kicker: base.sectionLabel,
    subject: item.title,
    details: [],
    quote: body ? { label: null, text: body } : null,
    overdue: false,
  };
}

export type NotifLine = {
  /** Первая строка — о чём; нет — что случилось. */
  title: string;
  /** Что случилось — начало второй строки; null — уже в первой. */
  event: string | null;
  /** Кто — после события, с аватаркой; null — нет или имя уже есть в тексте. */
  actor: string | null;
  /** Остальное второй строки: срок, проект, время встречи. */
  meta: string[];
  /** Комментарий, сообщение, результат — одной строкой. */
  quote: string | null;
};

/** Уведомление строкой списка: заголовок, под ним одна строка подробностей. */
export function notifLine(view: NotifView, actorName: string | null): NotifLine {
  const actor = actorName?.trim();
  const title = view.subject ?? view.kicker;
  const known = `${title} ${view.kicker}`;
  const meta = view.details.map((d) => (d.label ? `${d.label}: ${d.value}` : d.value));
  const quote = view.quote
    ? [view.quote.label, view.quote.text.replace(/\s+/g, " ").trim()].filter(Boolean).join(": ")
    : null;
  return {
    title,
    event: view.subject ? view.kicker : null,
    actor: actor && !known.includes(actor) ? actor : null,
    meta,
    quote,
  };
}
