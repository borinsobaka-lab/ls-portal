/**
 * «ИИ-агенты» — подписи и инструкции подключения без React (+ тест).
 * Названия пунктов меню клиентов — как у них на экране на декабрь 2026:
 * меняются у клиентов — поправить здесь.
 */
import type { AgentConnection } from "./data";

export type ConnectionState = "active" | "expired" | "off";

/** Работает ли подключение: отключённое и просроченное агенту не отвечают. */
export function connectionState(c: Pick<AgentConnection, "active" | "expires_at">, now: Date) {
  if (c.active) return "active" satisfies ConnectionState;
  if (c.expires_at && new Date(c.expires_at).getTime() <= now.getTime())
    return "expired" satisfies ConnectionState;
  return "off" satisfies ConnectionState;
}

export const CONNECTION_STATE_LABEL: Record<ConnectionState, string> = {
  active: "Работает",
  expired: "Срок истёк",
  off: "Отключено",
};

export const modeLabel = (canWrite: boolean) => (canWrite ? "Чтение и действия" : "Только чтение");

/** Срок ключа в форме: дни; null — бессрочный. */
export const KEY_TERMS: { value: string; label: string; days: number | null }[] = [
  { value: "30", label: "30 дней", days: 30 },
  { value: "90", label: "90 дней", days: 90 },
  { value: "365", label: "1 год", days: 365 },
  { value: "none", label: "Без срока", days: null },
];

export type GuideKey =
  | "claude"
  | "chatgpt"
  | "alice"
  | "gigacowork"
  | "claude-code"
  | "cursor"
  | "other";

export type ClientGuide = {
  key: GuideKey;
  label: string;
  /** Шаги: текст; `copy` — что скопировать на этом шаге. */
  steps: { text: string; copy?: string }[];
  /** Нужен ключ доступа (у клиента нет входа через портал). */
  needsKey?: boolean;
};

/** Имя сервера в настройках клиентов — латиницей, без пробелов. */
const SERVER_NAME = "ladyfitpro";

export function clientGuides(serverUrl: string): ClientGuide[] {
  return [
    {
      key: "claude",
      label: "Claude",
      steps: [
        { text: "В Claude откройте «Настройки» → «Коннекторы» → «Добавить свой коннектор»." },
        { text: "Назовите его «LadyFitPro» и вставьте адрес сервера.", copy: serverUrl },
        {
          text: "Нажмите «Подключить»: откроется портал — выберите разделы и нажмите «Разрешить».",
        },
      ],
    },
    {
      key: "chatgpt",
      label: "ChatGPT",
      steps: [
        {
          text: "В ChatGPT откройте «Настройки» → «Приложения и коннекторы» → «Дополнительно» и включите «Режим разработчика».",
        },
        { text: "Нажмите «Создать» и вставьте адрес сервера MCP.", copy: serverUrl },
        { text: "Вход — OAuth: откроется портал — выберите разделы и нажмите «Разрешить»." },
      ],
    },
    // Алиса и ГигаКоворк входят только по ключу: OAuth своих серверов у них нет.
    {
      key: "alice",
      label: "Алиса (Яндекс)",
      needsKey: true,
      steps: [
        {
          text: "Нажмите здесь, на портале, «Создать ключ» и скопируйте ключ: Алиса входит по нему.",
        },
        {
          text: "Откройте alice.yandex.ru или приложение «Алиса AI», включите режим «Действуй!» → «Плагины» → «Новый плагин» («+»). Нужна подписка «Алиса Плюс».",
        },
        {
          text: "Название — «LadyFitPro», описание и инструкция — «Задачи, чаты, календарь и база знаний портала LadyFitPro». В «Адрес MCP-сервера» вставьте адрес сервера.",
          copy: serverUrl,
        },
        {
          text: "В «Дополнительно» оставьте протокол Streamable HTTP, способ авторизации — «API-токен», имя HTTP-заголовка — Authorization, а в шаблон заголовка вставьте строку как есть, со скобками.",
          copy: "Bearer {token}",
        },
        { text: "В «Токен аккаунта» вставьте ключ и нажмите «Создать»." },
      ],
    },
    {
      key: "gigacowork",
      label: "ГигаКоворк (Сбер)",
      needsKey: true,
      steps: [
        {
          text: "Подключается ГигаКоворк — платформа ИИ-агентов Сбера для бизнеса. В обычный ГигаЧат свой сервер MCP добавить нельзя.",
        },
        {
          text: "Нажмите здесь, на портале, «Создать ключ» и скопируйте ключ: ГигаКоворк входит по нему.",
        },
        {
          text: "В ГигаКоворке откройте «Управление расширениями» → «Коннекторы» → «Создать коннектор». Тип подключения — Streamable HTTP, тип аутентификации — «Токен доступа», адрес MCP-сервера — адрес портала.",
          copy: serverUrl,
        },
        {
          text: "Нажмите «Добавить» и вставьте свой ключ в окне входа. «Добавить и войти в аккаунт» не выбирайте: тогда вся компания работала бы от вашего имени.",
        },
      ],
    },
    {
      key: "claude-code",
      label: "Claude Code",
      steps: [
        {
          text: "Выполните команду в терминале.",
          copy: `claude mcp add --transport http ${SERVER_NAME} ${serverUrl}`,
        },
        {
          text: "В Claude Code наберите /mcp, выберите ladyfitpro и «Authenticate»: откроется портал — нажмите «Разрешить».",
        },
      ],
    },
    {
      key: "cursor",
      label: "Cursor",
      steps: [
        {
          text: "Добавьте сервер в файл .cursor/mcp.json (или «Settings» → «MCP» → «Add new MCP server»).",
          copy: JSON.stringify({ mcpServers: { [SERVER_NAME]: { url: serverUrl } } }, null, 2),
        },
        { text: "Cursor откроет портал для входа — нажмите «Разрешить»." },
      ],
    },
    {
      key: "other",
      label: "Другой",
      needsKey: true,
      steps: [
        { text: "Адрес сервера MCP (Streamable HTTP).", copy: serverUrl },
        {
          text: "Если агент не умеет входить через портал (OAuth), создайте ключ доступа — кнопка «Создать ключ» — и передавайте его в заголовке каждого запроса.",
          copy: "Authorization: Bearer <ключ>",
        },
      ],
    },
  ];
}

/** Как подключить ключом — показывается один раз вместе с ключом. */
export function keySnippets(serverUrl: string, key: string): { label: string; text: string }[] {
  return [
    {
      label: "Claude Code",
      text: `claude mcp add --transport http ${SERVER_NAME} ${serverUrl} --header "Authorization: Bearer ${key}"`,
    },
    {
      label: "Файл настроек (Cursor и другие)",
      text: JSON.stringify(
        {
          mcpServers: {
            [SERVER_NAME]: { url: serverUrl, headers: { Authorization: `Bearer ${key}` } },
          },
        },
        null,
        2,
      ),
    },
  ];
}

/** Ошибки серверных функций и базы — словами. */
export function agentErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (message.includes("mcp_not_configured"))
    return "Подключение ИИ-агентов на сервере портала ещё не настроено";
  if (message.includes("mcp_forbidden")) return "Вам нельзя подключать ИИ-агентов";
  if (message.includes("mcp_no_sections")) return "Выберите хотя бы один раздел";
  if (message.includes("mcp_too_many")) return "Слишком много подключений — отключите лишние";
  if (message.includes("name_required")) return "Введите название";
  if (message.includes("not_found")) return "Подключение не найдено — обновите страницу";
  if (message.includes("forbidden")) return "Нет прав на это действие";
  return message || "Не получилось — попробуйте ещё раз";
}
