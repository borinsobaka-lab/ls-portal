/**
 * Поля «задачи впрок» — у регулярной задачи и у шаблона: всё, что есть у новой
 * задачи (люди, проект, теги, описание, чек-листы, настройки), но срок —
 * «через N рабочих дней» от постановки (draft-deadline.tsx). Хранится как `RecurrenceTask`
 * (lib/tasks/types.ts). Состояние — `use-task-draft.ts`,
 * `TaskDraftMain` — название и свойства, `TaskDraftDetails` — описание,
 * чек-листы и настройки (между ними у регулярной стоит расписание).
 */
import type { ReactNode } from "react";
import { ListChecks } from "lucide-react";

import { DescriptionField } from "@/components/description-field";
import { ChecklistsEditor } from "@/components/tasks/checklists-editor";
import { DraftDeadline } from "@/components/tasks/draft-deadline";
import { RequiredMark, TASK_SECTION, TaskBlockTitle } from "@/components/tasks/task-bits";
import { SeveralMode, TaskProps } from "@/components/tasks/task-props";
import { FormField, SwitchRow } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { TaskDraft } from "@/components/tasks/use-task-draft";
import { REMINDER_OPTIONS } from "@/lib/tasks/logic";
import type { ProjectBrief, TemplateField } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

const TIPS = {
  review: "Исполнитель не завершит задачу сам — отправит на проверку, вы примете или вернёте.",
  result: "Исполнитель не завершит задачу, пока не напишет результат: что сделано, ссылка, цифры.",
  reminder: "Напоминание вам — от срока каждой поставленной задачи. Без срока не работает.",
};

export function TaskDraftMain({
  draft,
  me,
  autoFocus = true,
  lockedProject,
  deadline = true,
  extraProject,
  nobody,
  required,
  heading,
}: {
  draft: TaskDraft;
  me: string;
  autoFocus?: boolean;
  /** Проект задан местом (шаблон проекта) — не выбирается. */
  lockedProject?: boolean;
  /** У регулярной срок стоит рядом с расписанием (recurrence-dialog.tsx). */
  deadline?: boolean;
  /** Проект шаблона, где меня нет. */
  extraProject?: ProjectBrief | null;
  nobody?: string;
  /** Обязательные поля шаблона — со звёздочкой, как их увидят при постановке. */
  required?: readonly TemplateField[];
  /** Где кончается шаблон и начинается задача. */
  heading?: string;
}) {
  const { title, setTitle, titleError, setTitleError, assignees, taskMode, setTaskMode } = draft;
  return (
    <>
      <section className={cn(TASK_SECTION, "space-y-1.5")}>
        {heading && <h3 className="font-semibold">{heading}</h3>}
        <Input
          autoFocus={autoFocus}
          value={title}
          maxLength={300}
          aria-label="Название задачи"
          aria-invalid={!!titleError}
          placeholder="Что сделать? Например: отчёт за неделю"
          className="h-auto px-3 py-2 text-xl font-semibold"
          onChange={(e) => {
            setTitle(e.target.value);
            setTitleError(null);
          }}
        />
        {titleError && <p className="text-sm text-destructive">{titleError}</p>}
      </section>

      {/* Свойства — строками в две колонки, как в «Новой задаче». */}
      <section className={cn(TASK_SECTION, "space-y-2")}>
        <TaskProps
          state={draft}
          me={me}
          deadline={deadline ? <DraftDeadline draft={draft} className="h-8" /> : undefined}
          lockedProject={lockedProject}
          extraProject={extraProject}
          nobody={nobody}
          required={required}
        />
        {deadline && draft.days !== "" && (
          <p className="text-xs text-muted-foreground">
            Срок считается от дня, когда поставят задачу. Выходные и праздники не считаются.
          </p>
        )}
        <SeveralMode count={assignees.length} mode={taskMode} onChange={setTaskMode} />
      </section>
    </>
  );
}

export function TaskDraftDetails({
  draft,
  id,
  required = [],
  files,
}: {
  draft: TaskDraft;
  id: string;
  required?: readonly TemplateField[];
  /** Раздел «Файлы» — у шаблона. */
  files?: ReactNode;
}) {
  const {
    descEditor,
    setDescEditor,
    setDescDoc,
    lists,
    setLists,
    urgent,
    setUrgent,
    review,
    setReview,
    resultRequired,
    setResultRequired,
    reminder,
    setReminder,
  } = draft;
  return (
    <>
      <section className={cn(TASK_SECTION, "space-y-3")}>
        <h3 className="font-semibold">
          Описание{files !== undefined && " задачи"}
          {required.includes("description") && <RequiredMark />}
        </h3>
        <DescriptionField
          id={id}
          initialDoc={descEditor}
          onDocChange={(d) => {
            setDescEditor(d);
            setDescDoc(null);
          }}
          placeholder="Подробности, ссылки, что считать готовым"
        />
      </section>

      <section className={cn(TASK_SECTION, "space-y-3")}>
        <h3 className="flex items-center gap-2 font-semibold">
          <ListChecks className="size-4 text-muted-foreground" />
          <span>
            Чек-листы
            {required.includes("checklists") && <RequiredMark />}
          </span>
        </h3>
        <ChecklistsEditor lists={lists} onChange={setLists} />
      </section>

      {files}

      <section className={cn(TASK_SECTION, "space-y-4")}>
        <TaskBlockTitle>Настройки</TaskBlockTitle>
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <div className="min-w-0 space-y-3">
            <SwitchRow
              title="Требует проверки"
              tip={TIPS.review}
              checked={review}
              onCheckedChange={setReview}
            />
            <SwitchRow
              title="Нужен результат"
              tip={TIPS.result}
              checked={resultRequired}
              onCheckedChange={setResultRequired}
            />
            <SwitchRow title="Срочно" checked={urgent} onCheckedChange={setUrgent} />
          </div>
          <div className="min-w-0">
            <FormField label="Напомнить мне" hint={TIPS.reminder}>
              <Select value={reminder} onValueChange={setReminder}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REMINDER_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
          </div>
        </div>
      </section>
    </>
  );
}
