/**
 * Поля «задачи впрок» — у регулярной задачи и у шаблона: всё, что есть у новой
 * задачи (люди, проект, теги, описание, чек-листы, настройки), но срок —
 * «через N рабочих дней» от постановки. Хранится как `RecurrenceTask`
 * (lib/tasks/types.ts). Состояние — `use-task-draft.ts`,
 * `TaskDraftMain` — название и свойства, `TaskDraftDetails` — описание,
 * чек-листы и настройки (между ними у регулярной стоит расписание).
 */
import {
  CalendarClock,
  Eye,
  FolderOpen,
  ListChecks,
  Tag,
  UserPen,
  UserRound,
  Users,
} from "lucide-react";

import { DescriptionField } from "@/components/description-field";
import { ChecklistsEditor } from "@/components/tasks/checklists-editor";
import {
  PeopleField,
  PersonLine,
  ProjectTag,
  PropRow,
  SeveralModeHint,
  TASK_SECTION,
  TaskBlockTitle,
} from "@/components/tasks/task-bits";
import { TaskTagsField } from "@/components/tasks/task-tags";
import { FormField, SwitchRow } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { TaskDraft } from "@/components/tasks/use-task-draft";
import { useMyProjects } from "@/lib/tasks/data";
import { plural, REMINDER_OPTIONS } from "@/lib/tasks/logic";
import { cn } from "@/lib/utils";

const NONE = "none";

const TIPS = {
  review: "Исполнитель не завершит задачу сам — отправит на проверку, вы примете или вернёте.",
  deadline:
    "Считается в рабочих днях со дня постановки. Пусто — без срока; 0 — в тот же день. Без времени — к концу рабочего дня.",
  result: "Исполнитель не завершит задачу, пока не напишет результат: что сделано, ссылка, цифры.",
  reminder: "Напоминание вам — от срока каждой поставленной задачи. Без срока не работает.",
};

export function TaskDraftMain({
  draft,
  me,
  autoFocus = true,
  lockedProject,
}: {
  draft: TaskDraft;
  me: string;
  autoFocus?: boolean;
  /** Проект задан местом (шаблон проекта) — не выбирается. */
  lockedProject?: boolean;
}) {
  const projects = useMyProjects();
  const {
    title,
    setTitle,
    titleError,
    setTitleError,
    project,
    setProject,
    assignees,
    setAssignees,
    taskMode,
    setTaskMode,
    coassignees,
    setCoassignees,
    watchers,
    setWatchers,
    days,
    setDays,
    deadlineTime,
    setDeadlineTime,
    tags,
    setTags,
  } = draft;
  const dn = Number(days);
  const deadlineText =
    days.trim() === ""
      ? "Срок: без срока."
      : `Срок: ${dn === 0 ? "в день постановки" : `через ${dn} ${plural(dn, "рабочий день", "рабочих дня", "рабочих дней")}`}, ${deadlineTime ? `к ${deadlineTime}` : "к концу рабочего дня"}.`;
  return (
    <>
      <section className={cn(TASK_SECTION, "space-y-1.5")}>
        <Input
          autoFocus={autoFocus}
          value={title}
          maxLength={300}
          aria-label="Название задачи"
          aria-invalid={!!titleError}
          placeholder="Что сделать? Например: отчёт за неделю"
          className="h-auto px-3 py-2 text-xl font-semibold md:text-xl"
          onChange={(e) => {
            setTitle(e.target.value);
            setTitleError(null);
          }}
        />
        {titleError && <p className="text-sm text-destructive">{titleError}</p>}
      </section>

      {/* Свойства — строками в две колонки, как в «Новой задаче». */}
      <section className={cn(TASK_SECTION, "space-y-2")}>
        <div className="grid gap-x-8 sm:grid-cols-2">
          <div className="min-w-0">
            <PropRow icon={UserPen} label="Постановщик">
              <PersonLine id={me} />
            </PropRow>
            <PropRow icon={UserRound} label="Исполнитель">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <PeopleField value={assignees} onChange={setAssignees} addLabel="Выбрать" />
                {assignees.length === 0 && (
                  <span className="text-xs text-muted-foreground">не выбран — вам</span>
                )}
              </div>
            </PropRow>
            <PropRow icon={Users} label="Соисполнители">
              <PeopleField value={coassignees} onChange={setCoassignees} exclude={assignees} />
            </PropRow>
            <PropRow icon={Eye} label="Наблюдатели">
              <PeopleField
                value={watchers}
                onChange={setWatchers}
                exclude={[...assignees, ...coassignees]}
              />
            </PropRow>
          </div>
          <div className="min-w-0">
            <PropRow icon={CalendarClock} label="Срок">
              <div className="flex flex-wrap items-center gap-2 text-sm" title={TIPS.deadline}>
                <span className="text-muted-foreground">через</span>
                <Input
                  type="number"
                  min={0}
                  max={365}
                  value={days}
                  placeholder="—"
                  aria-label="Срок: через сколько рабочих дней"
                  className="h-8 w-16"
                  onChange={(e) => setDays(e.target.value)}
                />
                <span className="text-muted-foreground">раб. дн.</span>
                <span className="inline-flex items-center gap-2">
                  <span className="text-muted-foreground">к</span>
                  <Input
                    type="time"
                    value={deadlineTime}
                    aria-label="Срок: ко времени"
                    className="h-8 w-36 md:w-28"
                    disabled={days.trim() === ""}
                    onChange={(e) => setDeadlineTime(e.target.value)}
                  />
                </span>
              </div>
            </PropRow>
            {projects.length > 0 && !lockedProject && (
              <PropRow icon={FolderOpen} label="Проект">
                <Select value={project} onValueChange={setProject}>
                  <SelectTrigger aria-label="Проект" className="h-8">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Без проекта</SelectItem>
                    {projects.map((pr) => (
                      <SelectItem key={pr.id} value={pr.id}>
                        <ProjectTag project={pr} />
                      </SelectItem>
                    ))}
                    {project !== NONE && !projects.some((pr) => pr.id === project) && (
                      <SelectItem value={project}>Проект недоступен</SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </PropRow>
            )}
            <PropRow icon={Tag} label="Теги">
              <TaskTagsField value={tags} onChange={setTags} />
            </PropRow>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{deadlineText}</p>
        {assignees.length > 1 && (
          <SegmentedControl
            aria-label="Как поставить нескольким"
            fullWidth
            value={taskMode}
            onChange={setTaskMode}
            options={[
              { value: "separate", label: `Отдельная каждому (${assignees.length})` },
              { value: "shared", label: "Одна общая задача" },
            ]}
          />
        )}
        {assignees.length > 1 && <SeveralModeHint mode={taskMode} count={assignees.length} />}
      </section>
    </>
  );
}

export function TaskDraftDetails({ draft, id }: { draft: TaskDraft; id: string }) {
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
        <h3 className="font-semibold">Описание</h3>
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
          <ListChecks className="size-4 text-muted-foreground" /> Чек-листы
        </h3>
        <ChecklistsEditor lists={lists} onChange={setLists} />
      </section>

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
