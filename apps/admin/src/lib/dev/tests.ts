/**
 * «Разработка» → «Что тестировать» (решение владельца 2026-12-16): чек-листы
 * фокус-группы. Каждый отмечает свои пункты; «Закончить тестирование» — когда
 * отмечены все. Логика без React и запросов (+ тест). Схема —
 * db/migrations/2026-12-16_zzzzzz_dev_test_plans.sql.
 */

export type DevTestItem = {
  id: string;
  title: string;
  /** Что проверить — по строке на действие. */
  details: string | null;
  checked: boolean;
};

export type DevTestPerson = {
  user_id: string;
  /** Сколько пунктов отметил(а). */
  checked: number;
  finished_at: string | null;
};

export type DevTestComment = {
  id: string;
  plan_id: string;
  author_id: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
  can_edit: boolean;
  can_delete: boolean;
};

export type DevTestCommentsPage = { items: DevTestComment[]; has_more: boolean };

export type DevTestPlan = {
  id: string;
  title: string;
  description: string | null;
  /** Когда я закончил(а) тестирование; null — ещё тестирую. */
  finished_at: string | null;
  items: DevTestItem[];
  people: DevTestPerson[];
  comments_count: number;
  /** Два последних комментария, от старых к новым. */
  comments: DevTestComment[];
};

/** Описание пункта — строками (пустые не показываем). */
export function detailLines(details: string | null | undefined): string[] {
  return (details ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export function planProgress(plan: DevTestPlan): { done: number; total: number } {
  return { done: plan.items.filter((i) => i.checked).length, total: plan.items.length };
}

/** Кнопка «Закончить тестирование» активна, только когда отмечено всё. */
export function canFinish(plan: DevTestPlan): boolean {
  const { done, total } = planProgress(plan);
  return !plan.finished_at && total > 0 && done === total;
}

/**
 * Кто протестировал (по времени окончания) и кто ещё тестирует (больше
 * отмеченного — выше; не начинавшие — в конце).
 */
export function splitPeople(plan: DevTestPlan): {
  finished: DevTestPerson[];
  testing: DevTestPerson[];
} {
  const finished = plan.people
    .filter((p) => p.finished_at)
    .sort((a, b) => (a.finished_at! < b.finished_at! ? -1 : 1));
  const testing = plan.people.filter((p) => !p.finished_at).sort((a, b) => b.checked - a.checked);
  return { finished, testing };
}

/** Прогресс тестирующего: «не начинал(а)» или «N из M». */
export function personProgressText(person: DevTestPerson, total: number): string {
  return person.checked === 0 ? "не начинал(а)" : `${person.checked} из ${total}`;
}

/** Раскрыть / свернуть чек-лист в списке раскрытых. */
export function toggleOpenPlan(open: string[], id: string, value: boolean): string[] {
  const rest = open.filter((v) => v !== id);
  return value ? [...rest, id] : rest;
}

/** Отметка пункта — сразу на экране (и в своей строке людей). */
export function withChecked(
  plans: DevTestPlan[],
  itemId: string,
  checked: boolean,
  me: string | null,
): DevTestPlan[] {
  return plans.map((plan) => {
    const item = plan.items.find((i) => i.id === itemId);
    if (!item || item.checked === checked) return plan;
    const delta = checked ? 1 : -1;
    const hasMe = !!me && plan.people.some((p) => p.user_id === me);
    return {
      ...plan,
      items: plan.items.map((i) => (i.id === itemId ? { ...i, checked } : i)),
      people: !me
        ? plan.people
        : hasMe
          ? plan.people.map((p) =>
              p.user_id === me ? { ...p, checked: Math.max(0, p.checked + delta) } : p,
            )
          : checked
            ? [...plan.people, { user_id: me, checked: 1, finished_at: null }]
            : plan.people,
    };
  });
}

/** «Закончить» / «Вернуться к тестированию» — сразу на экране. */
export function withFinished(
  plans: DevTestPlan[],
  planId: string,
  at: string | null,
  me: string | null,
): DevTestPlan[] {
  return plans.map((plan) => {
    if (plan.id !== planId) return plan;
    const checked = planProgress(plan).done;
    const people = !me
      ? plan.people
      : plan.people.some((p) => p.user_id === me)
        ? plan.people.map((p) => (p.user_id === me ? { ...p, finished_at: at } : p))
        : [...plan.people, { user_id: me, checked, finished_at: at }];
    return { ...plan, finished_at: at, people };
  });
}

const ERRORS: Record<string, string> = {
  dev_test_incomplete: "Отметьте все пункты, прежде чем закончить",
  dev_test_finished: "Тестирование закончено — сначала вернитесь к нему",
  dev_test_not_found: "Чек-лист не найден — обновите страницу",
  dev_comment_empty: "Напишите комментарий",
  dev_comment_too_long: "Комментарий слишком длинный — не больше 5000 знаков",
  dev_comment_not_found: "Комментарий уже удалён",
  forbidden: "Нет доступа к разделу «Разработка»",
};

export function devTestErrorText(message: string): string {
  const key = Object.keys(ERRORS).find((k) => message.includes(k));
  return key ? ERRORS[key] : message;
}

/** Текст комментария кусками: адреса — ссылками (точка и скобка в конце — не адрес). */
export function commentParts(body: string): { text: string; href?: string }[] {
  const parts: { text: string; href?: string }[] = [];
  let from = 0;
  for (const m of body.matchAll(/https?:\/\/[^\s<>"«»]+/g)) {
    const url = m[0].replace(/[.,;:!?)\]]+$/, "");
    if (m.index > from) parts.push({ text: body.slice(from, m.index) });
    parts.push({ text: url, href: url });
    from = m.index + url.length;
  }
  if (from < body.length) parts.push({ text: body.slice(from) });
  return parts;
}

/** Есть ли что раскрывать кнопкой «Показать все». */
export const hasHiddenComments = (plan: DevTestPlan) => plan.comments_count > plan.comments.length;

/** Ключ запроса чек-листов (сбрасывается вместе с доской «Разработки»). */
export const DEV_TESTS_KEY = ["portal_bug_reports", "dev-tests"] as const;
