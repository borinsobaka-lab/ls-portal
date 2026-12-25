/**
 * Набор иконок, которые человек выбирает сам: своей папке чатов, проекту
 * и шаблону «Задач» (решение владельца 2026-12-25). Ключ — в базе
 * (`chat_folders.icon`, `task_projects.icon`, `task_templates.icon`), null —
 * «Папка» (у шаблона — чек-лист). Здесь только
 * ключи и подписи (по ним ищут), рисунки — `components/mark-icons-set.tsx`,
 * отдельным чанком. Ключ, который уже выложен, не переименовывать.
 */
export const MARK_ICONS = [
  { key: "folder", label: "Папка" },
  { key: "notebook", label: "Блокнот" },
  { key: "book", label: "Книга" },
  { key: "book-bookmark", label: "Справочник" },
  { key: "documents", label: "Документы" },
  { key: "document", label: "Документ" },
  { key: "clipboard-check", label: "Чек-лист" },
  { key: "clipboard-list", label: "Список, регламент" },
  { key: "bookmark", label: "Закладка" },
  { key: "inbox", label: "Входящие" },
  { key: "box", label: "Коробка, архив" },
  { key: "layers", label: "Слои" },
  { key: "case", label: "Портфель, бизнес" },
  { key: "users", label: "Команда" },
  { key: "user", label: "Человек" },
  { key: "user-id", label: "Сотрудники, пропуск" },
  { key: "speaker", label: "Объявления" },
  { key: "handshake", label: "Партнёры, сделка" },
  { key: "chat", label: "Общение, чат" },
  { key: "phone", label: "Звонки, телефон" },
  { key: "letter", label: "Письма, почта" },
  { key: "plain", label: "Отправка, самолётик" },
  { key: "bell", label: "Уведомления, колокольчик" },
  { key: "question", label: "Вопросы, помощь" },
  { key: "buildings", label: "Офис, здания" },
  { key: "city", label: "Город" },
  { key: "home", label: "Дом, студия" },
  { key: "shop", label: "Магазин" },
  { key: "map", label: "Адрес, место" },
  { key: "global", label: "Мир, сайт" },
  { key: "compass", label: "Компас" },
  { key: "route", label: "Маршрут" },
  { key: "money", label: "Деньги, финансы" },
  { key: "wallet", label: "Касса, кошелёк" },
  { key: "card", label: "Оплата, карта" },
  { key: "bill", label: "Счёт, отчёт" },
  { key: "safe", label: "Сейф" },
  { key: "calculator", label: "Калькулятор, расчёты" },
  { key: "ticket", label: "Абонемент, билет" },
  { key: "tag", label: "Цены, ярлык" },
  { key: "bag", label: "Продажи, пакет" },
  { key: "cart", label: "Корзина, закупки" },
  { key: "delivery", label: "Доставка" },
  { key: "gift", label: "Подарок, акция" },
  { key: "graph", label: "Рост, показатели" },
  { key: "chart", label: "Диаграмма, аналитика" },
  { key: "pie-chart", label: "Доли, круговая диаграмма" },
  { key: "target", label: "Цель" },
  { key: "rocket", label: "Запуск, ракета" },
  { key: "flag", label: "Флаг" },
  { key: "bolt", label: "Молния, энергия" },
  { key: "fire", label: "Огонь, важное" },
  { key: "lightbulb", label: "Идея, лампочка" },
  { key: "crown", label: "Корона, франшиза" },
  { key: "star", label: "Звезда" },
  { key: "sparkles", label: "Блеск, новинки" },
  { key: "cup", label: "Кубок, достижения" },
  { key: "medal", label: "Медаль" },
  { key: "ranking", label: "Рейтинг" },
  { key: "like", label: "Нравится, палец вверх" },
  { key: "heart", label: "Сердце" },
  { key: "hand-heart", label: "Забота, сервис" },
  { key: "smile", label: "Улыбка" },
  { key: "academic", label: "Обучение, академия" },
  { key: "diploma", label: "Диплом" },
  { key: "dumbbell", label: "Гантель, тренировки" },
  { key: "running", label: "Бег, кардио" },
  { key: "stretching", label: "Растяжка" },
  { key: "meditation", label: "Йога, медитация" },
  { key: "swimming", label: "Плавание, бассейн" },
  { key: "ball", label: "Мяч, спорт" },
  { key: "heart-pulse", label: "Пульс, здоровье" },
  { key: "medkit", label: "Аптечка, медицина" },
  { key: "calendar", label: "Календарь, расписание" },
  { key: "alarm", label: "Будильник, смены" },
  { key: "stopwatch", label: "Секундомер" },
  { key: "hourglass", label: "Песочные часы" },
  { key: "shield", label: "Безопасность, правила" },
  { key: "lock", label: "Замок, личное" },
  { key: "key", label: "Ключ, доступы" },
  { key: "settings", label: "Настройки" },
  { key: "code", label: "Код, разработка" },
  { key: "smartphone", label: "Телефон, приложение" },
  { key: "laptop", label: "Ноутбук" },
  { key: "printer", label: "Принтер, печать" },
  { key: "camera", label: "Камера, фото" },
  { key: "gallery", label: "Картинки, галерея" },
  { key: "video", label: "Видео, съёмка" },
  { key: "clapperboard", label: "Хлопушка, монтаж" },
  { key: "microphone", label: "Микрофон" },
  { key: "music", label: "Музыка" },
  { key: "palette", label: "Палитра, дизайн" },
  { key: "paint-roller", label: "Ремонт, валик" },
  { key: "magic", label: "Волшебная палочка" },
  { key: "confetti", label: "Праздник, конфетти" },
  { key: "tshirt", label: "Футболка, форма" },
  { key: "broom", label: "Уборка, метла" },
  { key: "coffee", label: "Кофе, кафе" },
  { key: "suitcase", label: "Чемодан, командировка" },
  { key: "leaf", label: "Лист, экология" },
] as const;

export type MarkIconKey = (typeof MARK_ICONS)[number]["key"];

export const MARK_DEFAULT_ICON: MarkIconKey = "folder";

/** Ключ из базы; пустой или незнакомый — «Папка». */
export function markIconKey(key: string | null | undefined): MarkIconKey {
  return MARK_ICONS.find((i) => i.key === key)?.key ?? MARK_DEFAULT_ICON;
}

/** Поиск по подписи: каждое слово запроса — где угодно в ней, «ё» = «е». */
export function searchMarkIcons(query: string) {
  const norm = (s: string) => s.toLowerCase().replaceAll("ё", "е");
  const words = norm(query).split(/\s+/).filter(Boolean);
  return MARK_ICONS.filter((i) => words.every((w) => norm(i.label).includes(w)));
}
