/** Мессенджеры чат-ботов — без логики: берут и чаты, и страница ботов. */
export type Messenger = "telegram" | "max";
export const MESSENGERS: Messenger[] = ["telegram", "max"];
export const MESSENGER_LABEL: Record<Messenger, string> = { telegram: "Telegram", max: "MAX" };

/** Ссылка на бота (с токеном входа из портала). */
export function botLink(messenger: Messenger, username: string, token?: string): string {
  const base = messenger === "telegram" ? `https://t.me/${username}` : `https://max.ru/${username}`;
  return token ? `${base}?start=${encodeURIComponent(token)}` : base;
}
