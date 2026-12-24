/**
 * «Справка» в шапке разделов (решение владельца 2026-12-24): у каких разделов
 * она есть и какую тему открыть на этой странице. Сами инструкции —
 * components/help/content/, каждая своим чанком.
 *
 * Нет справки у «Чатов» и у разделов в работе — «Разработка», «Клуб»,
 * «Приложение», «Аналитика» (так решил владелец).
 */
import { railSectionKey } from "@/lib/nav-sections";

const HELP_SECTIONS = {
  tasks: "Задачи",
  calendar: "Календарь",
  kb: "База знаний",
  academy: "Академия",
  company: "Компания",
  notifications: "Уведомления",
  manage: "Управление",
} as const;

export type HelpSectionKey = keyof typeof HELP_SECTIONS;

export const helpTitle = (key: HelpSectionKey): string => HELP_SECTIONS[key];

const isHelpSection = (key: string): key is HelpSectionKey => key in HELP_SECTIONS;

/** Страницы «Управления», которые относятся к клубу: справки пока нет. */
const NO_HELP = ["/studios", "/export", "/import-1c"];

export function helpSectionOf(pathname: string): HelpSectionKey | null {
  if (NO_HELP.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return null;
  const key = railSectionKey(pathname);
  return isHelpSection(key) ? key : null;
}

/**
 * Тема этой страницы: у темы — адреса страниц (`/kb/:/analytics`, где `:` — один
 * любой кусок адреса), побеждает самый длинный подходящий, при равной длине —
 * где больше точных кусков; нет — первая тема.
 */
export function helpTopicFor<T extends { id: string; pages?: string[] }>(
  topics: T[],
  pathname: string,
): T | undefined {
  const parts = pathname.split("/").filter(Boolean);
  let best: T | undefined = topics[0];
  let bestScore = 0;
  for (const topic of topics)
    for (const page of topic.pages ?? []) {
      const want = page.split("/").filter(Boolean);
      if (want.length > parts.length) continue;
      if (!want.every((w, i) => w === ":" || w === parts[i])) continue;
      const score = want.length * 100 + want.filter((w) => w !== ":").length;
      if (score > bestScore) {
        best = topic;
        bestScore = score;
      }
    }
  return best;
}
