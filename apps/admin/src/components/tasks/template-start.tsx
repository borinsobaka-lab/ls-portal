/**
 * Шаблон выбрали — как заполнять (решение владельца 2026-12-24): «Полная
 * карточка» (вся форма задачи) или «Упрощённый вид» (по одному полю за шаг,
 * template-guide.tsx). Здесь же — голубая плашка с описанием шаблона, её пишет
 * автор шаблона.
 */
import { LayoutList, ListOrdered } from "lucide-react";

import { MarkdownDescription } from "@/components/markdown-description";
import { ChoiceCard } from "@/components/ui/choice-card";
import { DialogBody, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InfoNote } from "@/components/ui/form-field";
import type { TaskTemplate } from "@/lib/tasks/types";

export type FillMode = "full" | "guide";

const MODES = [
  {
    mode: "full" as const,
    icon: LayoutList,
    title: "Полная карточка",
    description: "Вся задача на одном экране. Поля заполняете в любом порядке.",
  },
  {
    mode: "guide" as const,
    icon: ListOrdered,
    title: "Упрощённый вид",
    description: "По одному полю за шаг, с подсказками. Удобно, если ставите задачу впервые.",
  },
];

export function TemplateStart({
  template,
  replaces = false,
  onPick,
}: {
  template: TaskTemplate;
  /** В окне уже что-то заполнили — шаблон это заменит. */
  replaces?: boolean;
  onPick: (mode: FillMode) => void;
}) {
  return (
    <>
      <DialogHeader className="border-b px-4 py-4 sm:px-6" data-narrow="">
        <DialogTitle>Как заполнить задачу?</DialogTitle>
        <DialogDescription className="break-words">
          Шаблон «{template.name}».
          {replaces && " Название и поля, которые в нём есть, заменятся."}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="grid gap-3 sm:grid-cols-2">
          {MODES.map((m) => (
            <ChoiceCard
              key={m.mode}
              stacked
              media={
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
                  <m.icon className="size-5" />
                </span>
              }
              title={m.title}
              description={m.description}
              onClick={() => onPick(m.mode)}
            />
          ))}
        </div>
      </DialogBody>
    </>
  );
}

export function TemplateAbout({ template }: { template: TaskTemplate }) {
  if (!template.description) return null;
  return (
    <InfoNote variant="help">
      <MarkdownDescription text={template.description} />
    </InfoNote>
  );
}
