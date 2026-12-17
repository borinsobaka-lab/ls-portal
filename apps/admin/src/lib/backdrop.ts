/**
 * Мягкий градиент сверху на фоне рабочей области — тот же, что на странице
 * входа (`soft-backdrop` в styles.css; решение владельца 2026-12-17). Пока
 * только с md (компьютер); не в базе знаний — там белый фон для чтения.
 * Классы — строками целиком, чтобы их видел Tailwind.
 */

/** Рабочая область разделов: градиент уходит в канву. */
export const WORKSPACE_BACKDROP = "md:soft-backdrop md:[--backdrop-base:var(--canvas)]";

/** Лента чата и пустой экран чатов: градиент уходит в фон ленты. */
export const CHAT_BACKDROP = "md:soft-backdrop md:[--backdrop-base:var(--chat-bg)]";
