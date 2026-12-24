const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Параметры адреса «Календаря»: событие и повторение, настройки, «Ждут ответа». */
export function calendarSearch(raw: Record<string, unknown>): {
  event?: string;
  at?: string;
  settings?: string;
  invites?: boolean;
} {
  const event = typeof raw.event === "string" && UUID_RE.test(raw.event) ? raw.event : undefined;
  const at =
    event && typeof raw.at === "string" && !Number.isNaN(Date.parse(raw.at)) ? raw.at : undefined;
  const settings =
    typeof raw.settings === "string" && (raw.settings === "new" || UUID_RE.test(raw.settings))
      ? raw.settings
      : undefined;
  const invites =
    raw.invites === true || raw.invites === "1" || raw.invites === 1 || raw.invites === "true";
  return {
    ...(event ? { event } : {}),
    ...(at ? { at } : {}),
    ...(settings ? { settings } : {}),
    ...(invites ? { invites: true } : {}),
  };
}
