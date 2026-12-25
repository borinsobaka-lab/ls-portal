/**
 * Ошибки базы раздела «Чаты». Отдельно от data.ts (тот тянет клиент Supabase
 * браузера): тексты нужны и серверу — инструментам MCP.
 */
/** Ошибки базы — по-русски. */
export function chatErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const map: Record<string, string> = {
    chat_forbidden: "Нет доступа к этому чату",
    chat_peer_closed: "Этому человеку вам нельзя писать",
    reach_message: "Этому человеку вам нельзя писать",
    chat_message_empty: "Пустое сообщение",
    chat_message_too_long: "Сообщение слишком длинное",
    chat_post_admins_only: "В этой группе пишут только администраторы",
    chat_admin_only: "Это могут только администраторы группы",
    chat_owner_only: "Это может только владелец группы",
    chat_edit_forbidden: "Изменить можно только своё сообщение",
    chat_delete_forbidden: "Удалить это сообщение нельзя",
    chat_title_invalid: "Название — от 1 до 100 символов",
    chat_photo_invalid: "Картинка не загрузилась — выберите её ещё раз",
    chat_user_unknown: "Этого человека нет на портале",
    chat_file_invalid: "Файл не подходит",
    chat_too_many_files: "Не больше 20 файлов в сообщении",
    chat_too_many_folders: "Не больше 20 папок",
    chat_folder_color_invalid: "Такого цвета нет — выберите из предложенных",
    chat_folder_icon_invalid: "Такой иконки нет — выберите из предложенных",
    chat_folder_title_invalid: "Название папки — до 40 символов",
    chat_too_many_reactions: "Слишком много разных реакций",
    chat_auto_member:
      "Этот участник — из подразделения или «всей компании»: состав меняется в оргструктуре",
    chat_sources_forbidden: "Привязать можно только свои подразделения (вся компания — по праву)",
    chat_sources_invalid: "Проверьте состав из оргструктуры",
    chat_ack_remind_soon: "Напоминать можно не чаще раза в час",
    chat_ack_not_needed: "У этого сообщения нет отметки «Прочитал»",
    chat_schedule_time_invalid:
      "Время отправки — не раньше чем через минуту и не позже чем через год",
    chat_schedule_too_many: "Не больше 100 отложенных сообщений",
    chat_scheduled_not_found: "Отложенное сообщение уже отправлено или удалено",
    chat_poll_invalid: "Опрос: вопрос и от 2 до 10 разных вариантов, до 100 символов",
    chat_poll_closed: "Опрос закрыт",
    chat_topic_closed: "Тема закрыта: пишут только администраторы",
    chat_topics_off: "В этой группе темы выключены",
    chat_topics_exist: "Сначала удалите темы — тогда их можно выключить",
    chat_topics_group_only: "Темы бывают только в группах, не в каналах",
    chat_topics_limit: "Не больше 100 тем в группе",
  };
  for (const [k, v] of Object.entries(map)) if (msg.includes(k)) return v;
  return msg;
}
