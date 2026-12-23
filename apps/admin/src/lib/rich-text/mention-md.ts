/**
 * Упоминание человека в Markdown комментария задачи: `[@Имя](mention:<id>)`.
 * Те же ссылки разбирает база (`task_comment_mentions`) — по ним уходит
 * уведомление «Вас упомянули».
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const AT_START = new RegExp(`^\\[@([^\\]\\n]+)\\]\\(mention:(${UUID})\\)`);

export function mentionMarkdown(id: string, label: string): string {
  return `[@${label.replace(/[[\]\n]/g, " ").trim()}](mention:${id})`;
}

/** Упоминание в начале строки: исходный текст, имя и id. */
export function readMention(src: string): { raw: string; label: string; id: string } | null {
  const m = AT_START.exec(src);
  return m ? { raw: m[0], label: m[1], id: m[2] } : null;
}

/** id из адреса ссылки `mention:<id>`; другая ссылка — null. */
export function mentionId(href: string | null | undefined): string | null {
  return new RegExp(`^mention:(${UUID})$`).exec(href ?? "")?.[1] ?? null;
}
