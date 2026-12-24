/** Подписи «Кому можно»: виды настройки и цели — роль и карточка пользователя. */
import { CalendarDays, Eye, ListTodo, MessageCircle } from "lucide-react";

import { useAccessNames } from "@/hooks/use-access-names";
import { useReachUsers } from "@/hooks/use-reach-result";
import { usePeople } from "@/lib/chats/people";
import type { ReachKind, ReachTarget } from "@/lib/people-reach";

export const REACH_LABEL: Record<
  ReachKind,
  { icon: typeof Eye; title: string; short: string; hint: string }
> = {
  see: {
    icon: Eye,
    title: "Кого видит",
    short: "Видеть",
    hint: "Полная карточка: должность, контакты, подразделения, клубы. Остальных знает только по имени и аватарке.",
  },
  message: {
    icon: MessageCircle,
    title: "Кому пишет",
    short: "Писать",
    hint: "Личные чаты, звонки, добавление в группы. Тому, кто написал сам, ответить можно и без этого.",
  },
  task: {
    icon: ListTodo,
    title: "Кому ставит задачи",
    short: "Задачи",
    hint: "Исполнители и соисполнители. Наблюдателем и участником проекта может сделать и того, кому можно писать.",
  },
  meet: {
    icon: CalendarDays,
    title: "Кого зовёт на встречи",
    short: "Встречи",
    hint: "Участники событий в календаре.",
  },
};

/** Подпись цели: «Отдел продаж», «Роль: Партнёр», «Анна Петрова». */
export function useTargetName(): (t: ReachTarget) => string {
  const names = useAccessNames(false);
  const users = useReachUsers();
  const { name } = usePeople();
  return (t) =>
    t.type === "unit"
      ? (names.unit.get(t.id) ?? "Подразделение удалено")
      : t.type === "role"
        ? `Роль: ${names.role.get(t.id)?.name ?? "удалена"}`
        : (users?.find((u) => u.user_id === t.id)?.full_name ?? name(t.id));
}
