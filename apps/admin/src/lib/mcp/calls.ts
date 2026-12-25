/**
 * Учёт вызовов инструментов MCP (MCP.md, «Аудит 2026-12-24») — чистая логика:
 *  * предмет действия для журнала — над чем был вызов (id и короткие значения
 *    параметров; текстов, которые пишет агент, в журнале нет);
 *  * повтор того же вызова: клиент, не дождавшись ответа, шлёт вызов ещё раз —
 *    сообщение, задача, комментарий задваивались бы. Тот же пишущий вызов
 *    (подключение + инструмент + параметры) в течение минуты второй раз не
 *    выполняется: возвращается прежний ответ с пометкой.
 */
import type { ToolCallResult } from "./protocol";

const SUBJECT_KEY = /(^id$|_id$|_ids$|^ids$|number|numbers$|_seq$|^seq$|^status$|^action$|^scope$)/;
const MAX_SUBJECT = 300;

const short = (value: unknown): string | null => {
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "string") return value.length <= 64 ? value : null;
  if (Array.isArray(value)) {
    const items = value.map(short).filter((v): v is string => v !== null);
    if (items.length === 0) return null;
    const shown = items.slice(0, 5).join(",");
    return items.length > 5 ? `${shown},…(${items.length})` : shown;
  }
  return null;
};

/** «task_number=15 status=done» — что трогал вызов; null — нечего записать. */
export function callSubject(args: Record<string, unknown>): string | null {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (!SUBJECT_KEY.test(key)) continue;
    const text = short(value);
    if (text !== null && text !== "") parts.push(`${key}=${text}`);
  }
  const subject = parts.join(" ");
  if (!subject) return null;
  return subject.length > MAX_SUBJECT ? subject.slice(0, MAX_SUBJECT - 1) + "…" : subject;
}

/** Параметры в устойчивом виде: порядок ключей не важен. */
export function stableArgs(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableArgs).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableArgs(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export const REPEAT_WINDOW_MS = 60_000;
export const REPEAT_NOTE =
  "\n[Повтор того же вызова за последнюю минуту: действие второй раз НЕ выполнялось, это ответ первого вызова. Нужно именно повторить — подождите минуту.]";

type Entry = { at: number; result: Promise<ToolCallResult> };

/** Память о недавних пишущих вызовах (в процессе сервера). */
export class RepeatGuard {
  private readonly seen = new Map<string, Entry>();
  constructor(
    private readonly windowMs = REPEAT_WINDOW_MS,
    private readonly maxEntries = 20_000,
  ) {}

  /**
   * Выполнить вызов или вернуть ответ такого же недавнего. Ответ с ошибкой
   * не запоминается — его можно повторить сразу.
   */
  async run(
    key: string,
    now: number,
    call: () => Promise<ToolCallResult>,
  ): Promise<{ result: ToolCallResult; repeated: boolean }> {
    const known = this.seen.get(key);
    if (known && now - known.at < this.windowMs) {
      const result = await known.result;
      if (!result.isError) {
        return { result: { ...result, text: result.text + REPEAT_NOTE }, repeated: true };
      }
    }
    const result = call();
    this.seen.set(key, { at: now, result });
    if (this.seen.size > this.maxEntries) this.sweep(now);
    let value: ToolCallResult;
    try {
      value = await result;
    } catch (e) {
      if (this.seen.get(key)?.result === result) this.seen.delete(key);
      throw e;
    }
    if (value.isError && this.seen.get(key)?.result === result) this.seen.delete(key);
    return { result: value, repeated: false };
  }

  private sweep(now: number) {
    for (const [key, entry] of this.seen) {
      if (now - entry.at >= this.windowMs) this.seen.delete(key);
    }
  }
}

/** Короткая память со сроком: права сотрудника, часовой пояс (в процессе сервера). */
export class TtlCache<T> {
  private readonly items = new Map<string, { until: number; value: Promise<T> }>();
  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 5000,
  ) {}

  get(key: string, now: number, load: () => Promise<T>): Promise<T> {
    const hit = this.items.get(key);
    if (hit && hit.until > now) return hit.value;
    const value = load();
    this.items.set(key, { until: now + this.ttlMs, value });
    // Сбой не запоминаем: следующий запрос спросит заново.
    value.catch(() => {
      if (this.items.get(key)?.value === value) this.items.delete(key);
    });
    if (this.items.size > this.maxEntries) {
      for (const [k, item] of this.items) if (item.until <= now) this.items.delete(k);
    }
    return value;
  }

  delete(key: string) {
    this.items.delete(key);
  }
}
