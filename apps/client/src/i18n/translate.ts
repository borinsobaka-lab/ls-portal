import { formatDate, formatNumber, formatTime } from "./format";
import { INTL_LOCALE } from "./locales";

/**
 * Строки интерфейса — по-русски (приложение только на русском, решение
 * владельца 2026-12-17). t() остался тонкой обёрткой: подстановка {имя},
 * русские формы числа, даты и числа в ru-RU — чтобы не переписывать сотни
 * мест вызова.
 */

export type Vars = Record<string, string | number>;

function interpolate(text: string, vars?: Vars) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}

const pluralRules = new Intl.PluralRules(INTL_LOCALE);
/** Формы: 1 тренировка | 2 тренировки | 5 тренировок; дроби — как «2». */
function pluralIndex(n: number): number {
  const category = pluralRules.select(n);
  return category === "one" ? 0 : category === "few" || category === "other" ? 1 : 2;
}

export type Translator = {
  /** Строка интерфейса: t("Записаться"), t("Осталось {n} мест", { n }). */
  (key: string, vars?: Vars): string;
  /** Число со словом: t.plural(n, "{n} тренировка|{n} тренировки|{n} тренировок"). */
  plural: (n: number, forms: string, vars?: Vars) => string;
  /** Тег Intl (ru-RU) — для localeCompare. */
  intl: string;
  /** Дата: t.date(d, { day: "numeric", month: "long" }). */
  date: (value: Date | string | number, options: Intl.DateTimeFormatOptions) => string;
  /** Время «19:00». */
  time: (value: Date | string | number, options?: Intl.DateTimeFormatOptions) => string;
  /** Число с разделителями: t.number(1200) → «1 200». */
  number: (value: number, options?: Intl.NumberFormatOptions) => string;
  /** Первая буква заглавной («пн» → «Пн»). */
  capitalize: (text: string) => string;
};

const t = ((key: string, vars?: Vars) => interpolate(key, vars)) as Translator;
t.plural = (n, forms, vars) => {
  const variants = forms.split("|");
  const form = variants[Math.min(pluralIndex(n), variants.length - 1)] ?? "";
  return interpolate(form, { n, ...vars });
};
t.intl = INTL_LOCALE;
t.date = formatDate;
t.time = formatTime;
t.number = formatNumber;
t.capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** Переводчик (один на приложение). */
export function getTranslator(): Translator {
  return t;
}

/** То же для кода вне компонентов (обработчики, запросы, тосты). */
export function currentT(): Translator {
  return t;
}

/** Переводчик в компоненте: const t = useT(); t("Записаться"). */
export function useT(): Translator {
  return t;
}

/** Пометка строки в константах модуля; показывают её через t(option.label). */
export function msg<S extends string>(text: S): S {
  return text;
}
