/**
 * «Разработка» — оранжевая плашка вверху обоих подразделов («Что тестировать»,
 * «Доработки»): пояснение и кто в фокус-группе (RPC `dev_focus_group`).
 * Оранжевый — цвет разработки (решение владельца 2026-12-17): иконка
 * раздела, кружок и полоса разделов в разработке (preview-mark.tsx).
 */
import { useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";

import { CodeSquare } from "@/components/nav-icons";
import { PersonChip } from "@/components/people/person-card";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { unwrap } from "@/lib/query";

type FocusMember = { user_id: string; full_name: string | null };

const DEV_INTRO_CLASS =
  "space-y-3 rounded-lg border border-orange-300 bg-orange-50 p-3 text-sm text-orange-950 dark:border-orange-400/30 dark:bg-orange-400/10 dark:text-orange-100";

export function DevIntro() {
  const group = useQuery({
    queryKey: ["portal_bug_reports", "focus-group"],
    queryFn: () => unwrap<FocusMember[]>(supabase.rpc("dev_focus_group")),
    staleTime: 5 * 60_000,
    meta: { errorMessage: "Не удалось загрузить фокус-группу" },
  });
  const members = group.data ?? [];

  return (
    <div className={DEV_INTRO_CLASS}>
      <div className="flex items-start gap-3">
        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-orange-500 text-white">
          <CodeSquare className="size-4" />
        </span>
        <div className="min-w-0 space-y-1">
          <p className="font-semibold">Это раздел фокус-группы</p>
          <p>
            В «Что тестировать» — чек-листы: что посмотреть и о чём подумать, под каждым —
            комментарии для выводов и обсуждения, а в конце — «Закончить тестирование». В
            «Доработках» — всё, что прислали кнопками «Идея или ошибка» и «Сообщить об ошибке»:
            заявка проходит путь «Новое» → «В работе» → «Проверка» → «Готово». Красная цифра в меню
            — новые заявки, которые ещё не взяли в работу.
          </p>
        </div>
      </div>

      <section className="space-y-2 border-t border-orange-300/70 pt-3 dark:border-orange-400/20">
        <h2 className="flex items-center gap-2 font-semibold">
          <Users className="size-4" />
          Фокус-группа
          {!group.isPending && <span className="font-normal opacity-70">{members.length}</span>}
        </h2>
        {group.isPending ? (
          <div className="flex flex-wrap gap-2">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-7 w-36 rounded-full" />
            ))}
          </div>
        ) : members.length === 0 ? (
          <p className="opacity-80">
            В фокус-группе пока никого: отметьте право «Разработка» в блоке «Тестовые разделы» у
            нужных ролей («Управление» → «Роли»).
          </p>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {members.map((m) => (
              <PersonChip key={m.user_id} userId={m.user_id} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
