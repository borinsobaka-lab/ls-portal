/**
 * «Из шаблона» в окне «Новая задача» (решение владельца 2026-12-23): список
 * шаблонов — личных, проектов, отделов, ролей и для всех — с поиском; выбранный заполняет поля
 * окна. Шаблоны ведут в «Задачи» → «Шаблоны» (templates-page.tsx).
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ClipboardList } from "lucide-react";

import { TemplateIcon } from "@/components/tasks/template-icon";
import { Button } from "@/components/ui/button";
import { ListItemButton } from "@/components/ui/list-item-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { Skeleton } from "@/components/ui/skeleton";
import { templatesQuery } from "@/lib/tasks/data";
import { matchTemplate, plainText, templateScopeText } from "@/lib/tasks/templates";
import { templateLook } from "@/lib/tasks/template-look";
import type { TaskTemplate } from "@/lib/tasks/types";

export function TemplatePicker({ onPick }: { onPick: (t: TaskTemplate) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const { data: all = [], isPending } = useQuery({ ...templatesQuery, enabled: open });
  // Чужие «для выбранных» видит и тот, кто ведёт шаблоны, — ставить по ним не ему.
  const data = all.filter((t) => t.available);
  const found = data.filter((t) => matchTemplate(t, q));
  return (
    // modal: иначе окно задачи не даёт списку крутиться колесом.
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <ClipboardList className="size-4" /> Из шаблона
        </Button>
      </PopoverTrigger>
      {/* Поиск по шаблонам — не правка формы: закрытие окна о нём не спросит. */}
      <PopoverContent align="end" className="w-80 p-2" data-unsaved-ignore>
        {isPending ? (
          <div className="space-y-2 p-1">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : data.length === 0 ? (
          <div className="space-y-2 p-2 text-sm text-muted-foreground">
            <p>
              Шаблонов пока нет. Заполните задачу и нажмите «Сохранить как шаблон» внизу окна — в
              следующий раз она поставится в два нажатия.
            </p>
            <Link to="/tasks/templates" className="font-medium text-foreground underline">
              Открыть «Шаблоны»
            </Link>
          </div>
        ) : (
          <>
            {data.length > 6 && (
              <SearchInput
                value={q}
                onChange={setQ}
                placeholder="Найти шаблон"
                wrapperClassName="mb-2"
              />
            )}
            <div className="max-h-72 overflow-y-auto">
              {found.map((t) => (
                <ListItemButton
                  key={t.id}
                  onClick={() => {
                    setOpen(false);
                    setQ("");
                    onPick(t);
                  }}
                >
                  <TemplateIcon look={templateLook(t)} className="size-9 rounded-md" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{t.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {templateScopeText(t)}
                      {t.description && ` · ${plainText(t.description)}`}
                    </span>
                  </span>
                </ListItemButton>
              ))}
              {found.length === 0 && (
                <p className="px-3 py-4 text-sm text-muted-foreground">Ничего не нашлось</p>
              )}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
