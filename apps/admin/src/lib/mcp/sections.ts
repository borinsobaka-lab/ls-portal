/**
 * Разделы портала, открытые агентам по MCP (MCP.md), и кому они открыты.
 * Агент получает инструменты раздела, только если раздел открыт самому
 * сотруднику — теми же правилами, что рейка портала (lib/nav-sections.ts):
 * «Чаты», «Задачи», «Календарь» — по праву тестового раздела, «Управление» —
 * по сетевым правам, остальное — любому человеку портала (что именно он там
 * увидит, решает база). Список совпадает с `mcp_sections()` в базе.
 */
export const MCP_SECTIONS = [
  "tasks",
  "chats",
  "calendar",
  "kb",
  "academy",
  "company",
  "notifications",
  "manage",
] as const;
export type McpSection = (typeof MCP_SECTIONS)[number];

export const MCP_SECTION_LABEL: Record<McpSection, string> = {
  tasks: "Задачи",
  chats: "Чаты",
  calendar: "Календарь",
  kb: "База знаний",
  academy: "Академия",
  company: "Компания",
  notifications: "Уведомления",
  manage: "Управление",
};

/** Что агент сможет в разделе — строкой на странице согласия и в «ИИ-агентах». */
export const MCP_SECTION_HINT: Record<McpSection, string> = {
  tasks: "Ваши задачи, проекты, «Мой план»: читать, ставить, менять, принимать, комментировать",
  chats: "Ваши чаты: читать и искать сообщения, писать, создавать группы",
  calendar: "Ваши календари и встречи: смотреть, создавать, отвечать на приглашения",
  kb: "Статьи баз знаний, открытые вам: читать и искать; редактору — писать и публиковать",
  academy: "Ваши курсы и уроки; тем, кто ведёт обучение, — курсы, назначения, проверка ответов",
  company: "Справочник сотрудников, оргструктура, дни рождения, отсутствия",
  notifications: "Лента ваших уведомлений и их настройки",
  manage: "Пользователи, роли, оргструктура, журнал — в пределах ваших прав управления",
};

/** Право тестового раздела: без него раздел закрыт и в портале. */
const SECTION_RIGHT: Partial<Record<McpSection, string>> = {
  tasks: "preview.tasks",
  chats: "preview.chats",
  calendar: "preview.calendar",
};

/** С любым из этих прав человеку открыто хоть что-то в «Управлении». */
export const MANAGE_RIGHTS = [
  "users.manage",
  "roles.manage",
  "structure.manage",
  "audit.view",
  "kb.admin",
  "portal.admin",
  "chats.bots",
] as const;

export function sectionOpen(section: McpSection, rights: readonly string[]): boolean {
  if (section === "manage") return MANAGE_RIGHTS.some((r) => rights.includes(r));
  const right = SECTION_RIGHT[section];
  return !right || rights.includes(right);
}

/** Разделы, открытые сотруднику, — из них он выбирает, что дать агенту. */
export function openSections(rights: readonly string[]): McpSection[] {
  return MCP_SECTIONS.filter((s) => sectionOpen(s, rights));
}

/** Разделы подключения, которые действуют сейчас: выбранные и открытые сотруднику. */
export function effectiveSections(
  chosen: readonly string[],
  rights: readonly string[],
): McpSection[] {
  return MCP_SECTIONS.filter((s) => chosen.includes(s) && sectionOpen(s, rights));
}

export function isMcpSection(value: unknown): value is McpSection {
  return typeof value === "string" && (MCP_SECTIONS as readonly string[]).includes(value);
}
