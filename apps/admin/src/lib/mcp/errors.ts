import { acadError } from "@/lib/academy/logic";
import { accessErrorText } from "@/lib/access/logic";
import { calErrorText } from "@/lib/calendar/logic";
import { chatErrorText } from "@/lib/chats/errors";
import { kbErrorText } from "@/lib/kb/errors";
import { reachErrorText } from "@/lib/people-reach";
import { taskErrorText } from "@/lib/tasks/errors";

/**
 * Отказ базы — текстом для агента: те же слова, что человек видит в портале
 * (тексты разделов), рядом — код ошибки базы, чтобы модель могла отличить
 * «нет прав» от «не найдено» и не повторять вызов зря.
 */
export type DbError = {
  message: string;
  details?: string | null;
  hint?: string | null;
  code?: string | null;
};

const COMMON: Record<string, string> = {
  forbidden: "Нет прав на это действие",
  not_portal_user: "Нет доступа к порталу",
  not_found: "Не найдено или нет доступа",
  too_many: "Слишком много за один раз",
  invalid: "Неверные данные",
  rate_limited: "Слишком часто — повторите позже",
};

const TRANSLATORS: ((message: string, detail: string | null) => string)[] = [
  // «Пользователи и роли» — первыми: их коды (access_*, org_*) точные, а
  // переводчики разделов ниже незнакомый код могут принять за «нет прав».
  (m, d) => accessErrorText(m, d),
  taskErrorText,
  chatErrorText,
  calErrorText,
  acadError,
  (m) => kbErrorText(new Error(m), m),
];

export function dbErrorText(error: DbError): string {
  const message = (error.message ?? "").trim();
  const detail = error.details?.trim() || null;
  let text = reachErrorText(message, detail) ?? COMMON[message] ?? null;
  if (!text) {
    for (const translate of TRANSLATORS) {
      const t = translate(message, detail);
      if (t && t !== message) {
        text = t;
        break;
      }
    }
  }
  if (!text) {
    if (error.code === "42501" || /permission denied|row-level security/i.test(message)) {
      text = "Нет прав на это действие";
    } else if (error.code === "PGRST202" || error.code === "42883") {
      text = "Сервер портала обновляется — повторите через минуту";
    } else if (error.code === "23505") {
      text = "Такое уже есть";
    } else if (error.code === "22P02") {
      text = "Неверное значение параметра (проверьте id и даты)";
    }
  }
  if (!text) return detail ? `${message} (${detail})` : message || "Ошибка базы";
  // Код — латиницей без пробелов: его модель сопоставит с подсказками инструмента.
  const code = /^[a-z][a-z0-9_]{2,60}$/.test(message) ? ` [${message}]` : "";
  const extra =
    detail && !text.includes(detail) && !reachErrorText(message, detail) ? ` (${detail})` : "";
  return `${text}${extra}${code}`;
}
