/**
 * Вид шаблона задачи: иконка на цветной подложке (решение владельца
 * 2026-12-25 — вместо картинки). В базе — ключи (`task_templates.icon`,
 * `color`), сами рисунки — components/tasks/template-icons.tsx отдельным
 * чанком (пишет scripts/gen-nav-icons.ts по этому списку: набор Solar, как
 * меню и разделы базы знаний). Ключ — имя иконки Solar через дефис. Убирать
 * ключи нельзя — они сохранены в шаблонах. Тест — template-look.test.ts.
 */
import { PALETTE, type PaletteKey } from "@/lib/palette";

export const TEMPLATE_ICON_GROUPS: { title: string; icons: [key: string, label: string][] }[] = [
  {
    title: "Дела и документы",
    icons: [
      ["clipboard-check", "Чек-лист"],
      ["clipboard-list", "Список"],
      ["document-text", "Документ, договор"],
      ["notebook", "Блокнот"],
      ["folder-with-files", "Папка"],
      ["file-check", "Готовый файл"],
      ["archive-minimalistic", "Архив"],
      ["pen2", "Ручка, текст, подпись"],
      ["paperclip", "Скрепка, вложение"],
      ["printer", "Принтер, печать"],
      ["calculator", "Калькулятор, расчёт"],
      ["magnifier", "Лупа, поиск, проверка"],
      ["case", "Портфель, бизнес"],
      ["square-academic-cap", "Обучение"],
      ["diploma", "Диплом, сертификат"],
      ["book2", "Книга, инструкция"],
    ],
  },
  {
    title: "Дизайн и контент",
    icons: [
      ["palette", "Палитра, краски, дизайн"],
      ["paint-roller", "Валик, оформление, ремонт"],
      ["pipette", "Пипетка, цвет"],
      ["ruler-pen", "Линейка, макет"],
      ["magic-stick3", "Волшебная палочка"],
      ["gallery", "Картинка, фото"],
      ["camera", "Фотоаппарат, съёмка"],
      ["videocamera", "Видеокамера, видео"],
      ["clapperboard-play", "Хлопушка, ролик"],
      ["microphone", "Микрофон"],
      ["music-notes", "Музыка"],
      ["layers", "Слои"],
      ["scissors", "Ножницы, монтаж"],
      ["global", "Сайт, интернет"],
    ],
  },
  {
    title: "Клуб и тренировки",
    icons: [
      ["dumbbell", "Гантель, тренировка"],
      ["stretching", "Растяжка"],
      ["meditation", "Йога, медитация"],
      ["running", "Бег"],
      ["treadmill", "Беговая дорожка"],
      ["body", "Тело, диагностика"],
      ["heart-pulse", "Пульс, здоровье"],
      ["medical-kit", "Аптечка"],
      ["hanger", "Вешалка, форма"],
      ["t-shirt", "Футболка, мерч"],
      ["cosmetic", "Косметика, красота"],
      ["waterdrop", "Капля, вода"],
      ["cup-hot", "Кофе, чай"],
      ["leaf", "Лист, природа"],
    ],
  },
  {
    title: "Деньги и продажи",
    icons: [
      ["wallet", "Кошелёк, касса"],
      ["money-bag", "Мешок денег, финансы"],
      ["banknote2", "Купюра, наличные"],
      ["card", "Карта, оплата"],
      ["ruble", "Рубль"],
      ["hand-money", "Выплата, зарплата"],
      ["bill-list", "Счёт, чек"],
      ["tag-price", "Ценник"],
      ["sale", "Скидка, акция"],
      ["ticket-sale", "Билет, абонемент"],
      ["cart-large", "Корзина, закупка"],
      ["bag3", "Сумка, покупки"],
      ["shop", "Магазин"],
      ["graph-up", "Рост, показатели"],
      ["pie-chart2", "Диаграмма, отчёт"],
    ],
  },
  {
    title: "Люди и общение",
    icons: [
      ["user", "Человек, клиент"],
      ["users-group-rounded", "Команда"],
      ["user-plus", "Новый сотрудник, найм"],
      ["user-id", "Пропуск, анкета"],
      ["hand-shake", "Рукопожатие, партнёры"],
      ["hand-heart", "Сервис"],
      ["heart", "Сердце, забота"],
      ["like", "Палец вверх, отзыв"],
      ["smile-circle", "Улыбка, настроение"],
      ["chat-round-dots", "Чат, переписка"],
      ["phone-calling", "Звонок"],
      ["letter", "Письмо, почта"],
      ["plain", "Самолётик, рассылка"],
      ["bell", "Колокольчик, напоминание"],
    ],
  },
  {
    title: "Помещение и техника",
    icons: [
      ["home-smile", "Дом, студия"],
      ["buildings2", "Здание, аренда"],
      ["key", "Ключ, доступ"],
      ["lock-keyhole", "Замок, безопасность"],
      ["lightbulb", "Лампочка, свет, идея"],
      ["broom", "Метла, уборка"],
      ["washing-machine", "Стирка"],
      ["sledgehammer", "Молоток, ремонт"],
      ["settings", "Шестерёнка, настройка"],
      ["box", "Коробка, склад"],
      ["delivery", "Доставка"],
      ["laptop", "Ноутбук, компьютер"],
      ["smartphone", "Телефон, приложение"],
    ],
  },
  {
    title: "Время, места, события",
    icons: [
      ["calendar", "Календарь, расписание"],
      ["alarm", "Будильник, срок"],
      ["map-point", "Адрес, место"],
      ["suitcase", "Чемодан, командировка"],
      ["target", "Мишень, цель"],
      ["rocket", "Ракета, запуск"],
      ["flag", "Флаг, открытие"],
      ["crown", "Корона, франшиза"],
      ["cup-star", "Кубок, достижение"],
      ["star", "Звезда"],
      ["fire", "Огонь, срочное"],
      ["gift", "Подарок"],
      ["confetti", "Конфетти, праздник"],
      ["shield-check", "Щит, правила"],
    ],
  },
];

export const TEMPLATE_ICON_KEYS = TEMPLATE_ICON_GROUPS.flatMap((g) => g.icons.map(([k]) => k));
const KNOWN = new Set(TEMPLATE_ICON_KEYS);

export type TemplateLook = { icon: string; color: PaletteKey };

export const DEFAULT_TEMPLATE_ICON = "clipboard-check";

/**
 * Что показать: выбранное, а у шаблона без своего вида — чек-лист на цвете,
 * который считается от id: соседние карточки всё равно отличаются.
 */
export function templateLook(t: {
  id: string;
  icon: string | null;
  color: string | null;
}): TemplateLook {
  let h = 0;
  for (const ch of t.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return {
    icon: t.icon && KNOWN.has(t.icon) ? t.icon : DEFAULT_TEMPLATE_ICON,
    color: (PALETTE.find((c) => c.key === t.color) ?? PALETTE[h % PALETTE.length]).key,
  };
}

/** Поиск иконки по словам подписи; пустые группы не показываются. */
export function findTemplateIcons(query: string): typeof TEMPLATE_ICON_GROUPS {
  const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е");
  const words = norm(query).split(/\s+/).filter(Boolean);
  return TEMPLATE_ICON_GROUPS.map((g) => ({
    ...g,
    icons: g.icons.filter(([, label]) => words.every((w) => norm(label).includes(w))),
  })).filter((g) => g.icons.length > 0);
}
