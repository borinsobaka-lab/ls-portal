/**
 * Подробная подача уведомления в ленте «Уведомлений» (решение владельца
 * 2026-12-18: раздел должен быть информативнее — название задачи крупно,
 * срок и проект отдельно, без номеров задач). Тексты собирает база
 * (task_notify, chat_notify_message, cal_*), здесь они раскладываются на
 * части: что случилось (`kicker`), о чём (`subject` — название задачи,
 * встречи, чата), подробности плашками (`details`: срок, проект, когда) и
 * цитата (`quote`: комментарий, сообщение, результат). Что не узнали —
 * показывается как есть: заголовок крупно, текст ниже.
 */
import { notifSection, type NotifSectionKey } from "./present";

export type NotifDetailKind = "deadline" | "project" | "when" | "text";

export type NotifDetail = {
  kind: NotifDetailKind;
  /** «Срок», «Проект», «Новый срок» — подпись перед значением (может не быть). */
  label: string | null;
  value: string;
  danger?: boolean;
};

export type NotifTone = "danger" | "warning" | "success" | "default";

export type NotifView = {
  section: NotifSectionKey;
  sectionLabel: string;
  /** Что случилось: «Задача просрочена», «Через 15 мин», «Вас упомянули». */
  kicker: string;
  /** О чём — крупно: название задачи, встречи, чата; null — нет. */
  subject: string | null;
  details: NotifDetail[];
  quote: { label: string | null; text: string } | null;
  tone: NotifTone;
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

/** «Срок: вчера, 18:00 · Проект: Ремонт» → плашки. */
function taskDetails(line: string, overdue: boolean): NotifDetail[] {
  return line.split(" · ").map((part): NotifDetail => {
    const m = /^(Срок|Новый срок|Проект):\s*(.+)$/.exec(part);
    if (!m) {
      if (part === "Срок снят") return { kind: "deadline", label: null, value: part };
      return { kind: "text", label: null, value: part };
    }
    if (m[1] === "Проект") return { kind: "project", label: "Проект", value: m[2] };
    return { kind: "deadline", label: m[1], value: m[2], danger: overdue };
  });
}

const QUOTE_RE = /^(Комментарий|Результат):\s*(.+)$/s;

function taskView(item: Source, base: Pick<NotifView, "section" | "sectionLabel">): NotifView {
  const [first, ...rest] = lines(item.body);
  const overdue = item.kind === "task.overdue";
  const details: NotifDetail[] = [];
  let quote: NotifView["quote"] = null;
  for (const line of rest) {
    const q = QUOTE_RE.exec(line);
    if (q) quote = { label: q[1], text: q[2] };
    else details.push(...taskDetails(line, overdue));
  }
  const urgent = /^Срочно:/.test(item.title);
  const tone: NotifTone = overdue
    ? "danger"
    : urgent || item.kind === "task.returned" || item.kind === "task.soon"
      ? "warning"
      : item.kind === "task.done" || item.kind === "task.accepted"
        ? "success"
        : "default";
  return {
    ...base,
    kicker: item.title,
    subject: first ? stripTaskNumber(first) : null,
    details,
    quote,
    tone,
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
    parts.forEach((p, i) =>
      details.push({ kind: i === 0 ? "when" : "text", label: null, value: p }),
    );
  } else if (item.kind === "cal.reply" || item.title === "Вас убрали из встречи") {
    // «Иван придёт» + название встречи в тексте.
    kicker = item.title;
    subject = first ?? null;
  } else {
    // Напоминание о событии на весь день: заголовок — само событие.
    kicker = item.kind === "cal.remind" ? "Напоминание" : base.sectionLabel;
    subject = item.title;
    parts.forEach((p, i) =>
      details.push({ kind: i === 0 ? "when" : "text", label: null, value: p }),
    );
  }
  for (const r of rest) details.push({ kind: "text", label: null, value: r });
  const cancelled =
    /^(Отменено|Встреча отменена)$/.test(kicker) || kicker === "Вас убрали из встречи";
  const tone: NotifTone = cancelled
    ? "danger"
    : kicker === "Начинается" || kicker.startsWith("Через")
      ? "warning"
      : / не придёт$/.test(kicker)
        ? "danger"
        : / придёт$/.test(kicker) && !kicker.includes("возможно")
          ? "success"
          : "default";
  return { ...base, kicker, subject, details, quote: null, tone };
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
      tone: "default",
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
      tone: "default",
    };
  }
  if (item.kind === "chat.channel") {
    return {
      ...base,
      kicker: "Пост в канале",
      subject: item.title,
      details: [],
      quote: body ? { label: null, text: body } : null,
      tone: "default",
    };
  }
  if (item.kind === "chat.direct") {
    return {
      ...base,
      kicker: "Личное сообщение",
      subject: item.title,
      details: [],
      quote: body ? { label: null, text: body } : null,
      tone: "default",
    };
  }
  if (item.kind === "chat.group") {
    return {
      ...base,
      kicker: "Сообщение в группе",
      subject: item.title,
      details: [],
      quote: body ? { label: null, text: body } : null,
      tone: "default",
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
      tone: "warning",
    };
  }
  if (item.kind === "chat.scheduled") {
    return {
      ...base,
      kicker: item.title,
      subject: null,
      details: [],
      quote: body ? { label: null, text: body } : null,
      tone: "danger",
    };
  }
  if (item.kind === "task.digest") {
    return {
      ...base,
      kicker: item.title,
      subject: body || null,
      details: [],
      quote: null,
      tone: "danger",
    };
  }
  if (item.kind === "company.birthday") {
    return {
      ...base,
      kicker: item.title,
      subject: body || null,
      details: [],
      quote: null,
      tone: "success",
    };
  }
  // Прочее (проверка уведомлений, «Диалоги VK»…): заголовок крупно, текст ниже.
  return {
    ...base,
    kicker: base.sectionLabel,
    subject: item.title,
    details: [],
    quote: body ? { label: null, text: body } : null,
    tone: "default",
  };
}
