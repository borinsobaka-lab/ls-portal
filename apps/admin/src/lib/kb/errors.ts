/**
 * Ошибки базы знаний. Отдельно от data.ts (тот тянет клиент Supabase
 * браузера): тексты нужны и серверу — инструментам MCP.
 */
/** Ошибки RPC и триггеров базы знаний — по-русски для тоста. */
export function kbErrorText(error: unknown, fallback = "Не удалось сохранить"): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (message.includes("kb_draft_conflict"))
    return "Статью только что сохранил другой редактор. Обновите страницу, чтобы не затереть его правки.";
  if (message.includes("kb_move_into_self"))
    return "Нельзя перенести внутрь самой себя или своей вложенной статьи";
  if (message.includes("kb_parent_not_folder")) return "Переносить можно только в папку";
  if (message.includes("kb_folder_in_article"))
    return "Внутрь статьи можно вложить только статью, не папку";
  if (message.includes("kb_already_restored")) return "Это уже вернули из корзины";
  if (message.includes("kb_too_many_tags")) return "У статьи может быть не больше 10 тегов";
  if (message.includes("kb_tags_base_name_key")) return "Такой тег в базе уже есть";
  if (message.includes("kb_tag_empty")) return "Укажите название тега";
  if (message.includes("kb_tag_not_article")) return "Теги ставятся только статьям";
  if (message.includes("kb_bad_author"))
    return "Автором можно выбрать только действующего пользователя портала";
  if (message.includes("kb_access_bad_subject"))
    return "Кого-то из списка уже нет в портале — обновите страницу и проверьте список";
  if (message.includes("kb_access_too_many"))
    return "В списке доступа может быть не больше 200 строк";
  if (message.includes("kb_not_found")) return "Не нашлось — возможно, уже удалили";
  if (message.includes("kb_forbidden") || message.includes("row-level security"))
    return "Нет права на правку этой базы знаний";
  if (message.includes("foreign key") || message.includes("kb_nodes_parent_id_fkey"))
    return "Внутри есть статьи — сначала перенесите или удалите их";
  return message || fallback;
}
