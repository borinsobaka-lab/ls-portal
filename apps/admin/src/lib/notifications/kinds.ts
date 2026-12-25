/**
 * Виды уведомлений портала: подписи в настройках и пуш по умолчанию. Пуш по
 * умолчанию дублирует база (notif_default_push — актуальное определение в
 * последней миграции, где она есть) — тест сверяет.
 * Новый вид: строка здесь и, если пуш по умолчанию выключен, — в функции
 * базы новой миграцией.
 *
 * Правило (решение владельца 2026-12-16, вместо прежнего «тихо по
 * умолчанию»): уведомления приходят всегда — пуш по умолчанию включён у всех
 * видов, выключить вид человек может сам в настройках.
 */
import type { AccessRight } from "@/lib/access/logic";

export type NotifKind = {
  key: string;
  /** Блок в настройках. */
  group: string;
  label: string;
  hint?: string;
  defaultPush: boolean;
  /** Показывать в настройках только людям с этим правом (и суперадминистратору). */
  right?: AccessRight;
  /** Не показывать в настройках (служебные). */
  hidden?: boolean;
};

export const NOTIF_KINDS: NotifKind[] = [
  {
    key: "chat.direct",
    group: "Чаты",
    label: "Личные сообщения",
    defaultPush: true,
  },
  {
    key: "chat.mention",
    group: "Чаты",
    label: "Упоминания и ответы на мои сообщения",
    defaultPush: true,
  },
  {
    key: "chat.call",
    group: "Чаты",
    label: "Видеозвонки",
    hint: "Когда вам звонят, а портал не открыт перед глазами",
    defaultPush: true,
  },
  {
    key: "chat.channel",
    group: "Чаты",
    label: "Посты в каналах",
    hint: "Объявления компании и отделов",
    defaultPush: true,
  },
  {
    key: "chat.ack",
    group: "Чаты",
    label: "Просьба отметить «Прочитал»",
    defaultPush: true,
  },
  {
    key: "chat.scheduled",
    group: "Чаты",
    label: "Отложенное сообщение не отправлено",
    defaultPush: true,
  },
  {
    key: "chat.group",
    group: "Чаты",
    label: "Сообщения в группах",
    hint: "Без звука в отдельных чатах — в самом чате",
    defaultPush: true,
  },
  {
    key: "task.assigned",
    group: "Задачи",
    label: "Мне поставили задачу или пункт чек-листа",
    defaultPush: true,
  },
  {
    key: "task.comment",
    group: "Задачи",
    label: "Новые комментарии в обсуждении моих задач",
    hint: "Без них — «Уведомления: нет» в самой задаче",
    defaultPush: true,
  },
  {
    key: "task.review",
    group: "Задачи",
    label: "Моя задача ждёт проверки",
    hint: "Поставленная мной или та, где я руководитель",
    defaultPush: true,
  },
  {
    key: "task.status",
    group: "Задачи",
    label: "Статус задачи с руководителем изменился",
    hint: "Взяли в работу, отложили, отменили, возобновили — руководителю задачи и исполнителю",
    defaultPush: true,
  },
  {
    key: "task.returned",
    group: "Задачи",
    label: "Задачу вернули на доработку",
    defaultPush: true,
  },
  {
    key: "task.soon",
    group: "Задачи",
    label: "Срок задачи через час",
    defaultPush: true,
  },
  {
    key: "task.overdue",
    group: "Задачи",
    label: "Задача просрочена",
    hint: "Один раз — в момент просрочки",
    defaultPush: true,
  },
  {
    key: "task.reminder",
    group: "Задачи",
    label: "Мои напоминания",
    defaultPush: true,
  },
  {
    key: "task.digest",
    group: "Задачи",
    label: "Сводка просроченного у исполнителей",
    hint: "Раз в день, утром — по задачам, которые я поставил",
    defaultPush: true,
  },
  {
    key: "task.done",
    group: "Задачи",
    label: "Поставленная мной задача завершена",
    defaultPush: true,
  },
  {
    key: "task.result",
    group: "Задачи",
    label: "Исполнитель записал результат по поставленной мной задаче",
    hint: "Пока задача в работе; при завершении результат придёт вместе с ним",
    defaultPush: true,
  },
  {
    key: "task.accepted",
    group: "Задачи",
    label: "Мою работу приняли",
    defaultPush: true,
  },
  {
    key: "task.deadline",
    group: "Задачи",
    label: "Срок задачи перенесли",
    defaultPush: true,
  },
  {
    key: "cal.invite",
    group: "Календарь",
    label: "Приглашение на встречу",
    defaultPush: true,
  },
  {
    key: "cal.change",
    group: "Календарь",
    label: "Встречу перенесли или отменили",
    defaultPush: true,
  },
  {
    key: "cal.remind",
    group: "Календарь",
    label: "Напоминания о встречах и событиях",
    hint: "Когда — выбирается у события; у каждого участника свои",
    defaultPush: true,
  },
  {
    key: "cal.reply",
    group: "Календарь",
    label: "Ответы участников на моё приглашение",
    defaultPush: true,
  },
  {
    key: "inbox.vk",
    group: "Аналитика",
    label: "Новые сообщения в «Диалогах VK»",
    hint: "Приходят тем, кто включил уведомления в самих «Диалогах VK»",
    defaultPush: true,
  },
  {
    key: "test",
    group: "Служебные",
    label: "Проверка уведомлений",
    defaultPush: true,
    hidden: true,
  },
  {
    key: "company.birthday",
    group: "Компания",
    label: "Дни рождения коллег по подразделению",
    hint: "Утром в день рождения",
    defaultPush: true,
  },
  {
    key: "portal.agent",
    group: "Портал",
    label: "ИИ-агент подключён к порталу",
    hint: "Когда к порталу от вашего имени подключается новый ИИ-агент",
    defaultPush: true,
  },
  {
    key: "dev.comment",
    group: "Разработка",
    label: "Новые комментарии в «Что тестировать»",
    hint: "Под чек-листами, где вы уже писали",
    defaultPush: true,
    right: "preview.dev",
  },
];

export const NOTIF_KIND_BY_KEY = new Map(NOTIF_KINDS.map((k) => [k.key, k]));

/** Канал доставки уведомления помимо ленты портала. */
export type NotifChannel = "push" | "email" | "messenger";

/**
 * Настройки видов — только отличия от умолчаний (их хранит база,
 * portal_user_settings.prefs): пуш по умолчанию — `defaultPush` вида, почта
 * по умолчанию выключена у всех видов (решение владельца 2026-11-08: не
 * засорять почту тем, кто её не читает; notif_email_allowed в базе),
 * мессенджер (Telegram, MAX) — включён у всех: человек сам подключил бота
 * (решение владельца 2026-12-17; notif_messenger_allowed в базе).
 */
export type NotifPrefs = Record<string, { push?: boolean; email?: boolean; messenger?: boolean }>;

function channelDefault(key: string, channel: NotifChannel): boolean {
  if (channel === "email") return false;
  if (channel === "messenger") return true;
  return NOTIF_KIND_BY_KEY.get(key)?.defaultPush ?? true;
}

/** Канал включён у вида: настройка человека, иначе умолчание. */
export function channelEnabled(prefs: NotifPrefs, key: string, channel: NotifChannel): boolean {
  const own = prefs[key]?.[channel];
  return typeof own === "boolean" ? own : channelDefault(key, channel);
}

/** Пуш включён у вида. */
export function pushEnabled(prefs: NotifPrefs, key: string): boolean {
  return channelEnabled(prefs, key, "push");
}

/** Письмо на почту включено у вида. */
export function emailEnabled(prefs: NotifPrefs, key: string): boolean {
  return channelEnabled(prefs, key, "email");
}

/** Включить или выключить канал вида; хранятся только отличия от умолчаний. */
export function withChannel(
  prefs: NotifPrefs,
  key: string,
  channel: NotifChannel,
  on: boolean,
): NotifPrefs {
  const next = { ...prefs };
  const own = { ...next[key] };
  if (on === channelDefault(key, channel)) delete own[channel];
  else own[channel] = on;
  if (Object.keys(own).length === 0) delete next[key];
  else next[key] = own;
  return next;
}

export function withPush(prefs: NotifPrefs, key: string, push: boolean): NotifPrefs {
  return withChannel(prefs, key, "push", push);
}

/** Сколько видов (из показываемых в настройках) уходит на почту. */
export function emailKindsCount(prefs: NotifPrefs): number {
  return NOTIF_KINDS.filter((k) => !k.hidden && emailEnabled(prefs, k.key)).length;
}
