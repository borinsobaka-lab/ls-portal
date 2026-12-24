/**
 * «Новая задача» (TASKS_CHATS_PLAN.md, 4.1, 4.3). Устроена как карточка
 * задачи (task-card.tsx, решение владельца 2026-12-18 — окна единообразны):
 * название, свойства строками в две колонки (люди, срок, проект, теги),
 * разделы через линию — описание, чек-листы, файлы, настройки. Комментариев
 * нет — задачи ещё нет. Несколько
 * исполнителей — «Одна общая задача» (первый — исполнитель, остальные —
 * соисполнители с пунктом чек-листа на каждого) или «Отдельная задача
 * каждому».
 * «Из шаблона» в шапке заполняет поля, «Сохранить как шаблон» внизу — кладёт
 * заполненное в личные шаблоны (решение владельца 2026-12-23); `template` —
 * окно открыто сразу по шаблону (templates-page.tsx). По шаблону (решение
 * владельца 2026-12-24): сначала выбор «Полная карточка» или «Упрощённый вид»
 * (template-start.tsx; по шагам — template-guide.tsx, поля и постановка — те
 * же, отсюда), его описание — голубой плашкой, в первом блоке видны
 * только заполненные и обязательные поля (`TaskProps`), без обязательных —
 * со звёздочкой — задача не ставится; проверяет и база (`template_id`).
 * «Повтор» (решение владельца 2026-12-24): задача ставится сейчас, а
 * следующие — по расписанию (`task_recurrence_save` с `first_tasks`).
 * Копия (`copyOf`, openTaskCopy): поля, файлы и картинки исходной задачи,
 * без комментариев; пока не нажали «Поставить», ничего не создано.
 * Подзадача (`parent`) и задача из сообщения чата (`fromMessage`: название,
 * описание со ссылкой на сообщение, файлы сообщения) — этап 2.
 */
import { useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, ListChecks, ListOrdered, Loader2, X } from "lucide-react";
import { toast } from "sonner";

import { useIsMobile } from "@/hooks/use-mobile";
import { DescriptionField } from "@/components/description-field";
import { ChecklistsEditor } from "@/components/tasks/checklists-editor";
import { DeadlinePicker } from "@/components/tasks/deadline-picker";
import {
  FREQS,
  ScheduleExample,
  ScheduleFields,
  useSchedule,
} from "@/components/tasks/schedule-fields";
import {
  AbsentNote,
  RequiredMark,
  TASK_SECTION,
  TaskBlockTitle,
} from "@/components/tasks/task-bits";
import { NO_PROJECT, SeveralMode, TaskProps } from "@/components/tasks/task-props";
import { TaskUploadsSection } from "@/components/tasks/task-uploads";
import { TemplateGuide } from "@/components/tasks/template-guide";
import { TemplatePicker } from "@/components/tasks/template-picker";
import { TemplateAbout, TemplateStart, type FillMode } from "@/components/tasks/template-start";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField, SwitchRow } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { UnsavedFormContext } from "@/hooks/use-unsaved-changes";
import { useTaskUploads } from "@/hooks/use-task-uploads";
import { usePeople } from "@/lib/chats/people";
import { remindRequired } from "@/lib/required-fields";
import { signedFileUrl } from "@/lib/resumable-upload";
import {
  TASK_BUCKET,
  createTask,
  projectsQuery,
  saveAsTemplate,
  tagsQuery,
  taskAction,
  workCalendarQuery,
  taskErrorText,
  useMyProjects,
  useTaskClock,
  useWorkCalendar,
} from "@/lib/tasks/data";
import {
  cleanLists,
  formatDeadline,
  plural,
  REMINDER_OPTIONS,
  taskCopyDraft,
  titleFromMessage,
  type DraftList,
} from "@/lib/tasks/logic";
import { attachDescriptionImages, messageDoc, type TaskFromMessage } from "@/lib/tasks/new-task";
import { openTaskWindow } from "@/lib/tasks/task-window";
import {
  deadlineOffset,
  fieldLabel,
  filledFields,
  missingFields,
  templateDeadline,
  templateProject,
  visibleFields,
} from "@/lib/tasks/templates";
import { summaryValues, type GuideStep } from "@/lib/tasks/template-steps";
import type {
  RecurrenceRule,
  RecurrenceTask,
  TaskBrief,
  TaskFull,
  TaskTemplate,
} from "@/lib/tasks/types";
import { descriptionDraft, pmToBlocks } from "@/lib/rich-text/blocknote";
import {
  copyDescriptionImages,
  descriptionHasFiles,
  hasPendingImages,
  withoutDescriptionFiles,
  withoutPendingImages,
} from "@/lib/rich-text/pending-images";
import { cn } from "@/lib/utils";

const NONE = NO_PROJECT;

const TIPS = {
  review: "Исполнитель не завершит задачу сам — отправит на проверку, вы примете или вернёте.",
  result: "Исполнитель не завершит задачу, пока не напишет результат: что сделано, ссылка, цифры.",
};

type NewTaskProps = {
  onClose: () => void;
  initialAssignee?: string;
  /** Задача в проект (страница проекта). */
  initialProject?: string;
  /** Подзадача к этой задаче. */
  parent?: Pick<TaskBrief, "id" | "number" | "title">;
  /** Задача из сообщения чата. */
  fromMessage?: TaskFromMessage;
  /** Своё действие после постановки (иначе — карточка в «Задачах»). */
  onCreated?: (numbers: number[]) => void;
  /** Поля — сразу из шаблона. */
  template?: TaskTemplate;
  /** Копия этой задачи. */
  copyOf?: TaskFull;
};

export function NewTaskDialog({ open, ...props }: NewTaskProps & { open: boolean }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && props.onClose()}>
      {/* Выбор вида и «Упрощённый вид» — уже (`data-narrow`). */}
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0 sm:max-w-4xl sm:has-[[data-narrow]]:max-w-xl">
        {open && <NewTask {...props} />}
      </DialogContent>
    </Dialog>
  );
}

/** Окно открыли по шаблону — сначала спрашиваем, как заполнять. */
function NewTask(props: NewTaskProps) {
  const [mode, setMode] = useState<FillMode | null>(props.template ? null : "full");
  if (!mode && props.template) return <TemplateStart template={props.template} onPick={setMode} />;
  return <TaskForm {...props} initialMode={mode ?? "full"} />;
}

function TaskForm({
  onClose,
  initialAssignee,
  initialProject,
  parent: parentOf,
  fromMessage,
  onCreated,
  template,
  copyOf,
  initialMode,
}: NewTaskProps & { initialMode: FillMode }) {
  const phone = useIsMobile();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: profile } = useStaffProfile();
  const { name: personName } = usePeople();
  const { data: allTags = [] } = useQuery(tagsQuery);
  const me = profile?.id ?? "";
  const { tz, workdayEnd } = useTaskClock();
  const calendar = useWorkCalendar(tz);
  // Копия: поля исходной задачи; прошедший срок не берём. Подзадача копируется подзадачей.
  const [source] = useState(() => (copyOf ? taskCopyDraft(copyOf, me) : null));
  const parent =
    parentOf ?? (copyOf?.parent && !("hidden" in copyOf.parent) ? copyOf.parent : undefined);
  const [title, setTitle] = useState(() =>
    fromMessage ? titleFromMessage(fromMessage.text) : (source?.title ?? ""),
  );
  const [assignees, setAssignees] = useState<string[]>(
    initialAssignee ? [initialAssignee] : (source?.assignees ?? []),
  );
  const [mode, setMode] = useState<"shared" | "separate">("separate");
  const [deadline, setDeadline] = useState<string | null>(() =>
    source?.deadline && new Date(source.deadline) > new Date() ? source.deadline : null,
  );
  const [head, setHead] = useState<string | null>(source?.head ?? null);
  const [coassignees, setCoassignees] = useState<string[]>(source?.coassignees ?? []);
  const [watchers, setWatchers] = useState<string[]>(source?.watchers ?? []);
  const [lists, setLists] = useState<DraftList[]>(source?.checklists ?? []);
  const [project, setProject] = useState(initialProject ?? source?.project_id ?? NONE);
  // Описание из сообщения — документ; пока текст не трогали, уходит он (с оформлением).
  const [descDoc, setDescDoc] = useState<unknown[] | null>(() =>
    fromMessage
      ? messageDoc(fromMessage)
      : source?.description
        ? withoutDescriptionFiles(source.description)
        : null,
  );
  // Поле описания — редактор TipTap; его документ после правки.
  const [descEditor, setDescEditor] = useState(() => descriptionDraft(descDoc));
  const projects = useMyProjects();
  const [urgent, setUrgent] = useState(!!source?.urgent);
  const [review, setReview] = useState(!!source?.requires_review);
  const [resultRequired, setResultRequired] = useState(!!source?.result_required);
  const [tags, setTags] = useState<string[]>(source?.tags ?? []);
  const [reminder, setReminder] = useState("none");
  const files = useTaskUploads(me);
  const addFiles = files.add;
  const [saving, setSaving] = useState(false);
  const schedule = useSchedule();
  const [repeat, setRepeat] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);
  // Файлы сообщения или исходной задачи — копией (скачать и загрузить заново).
  const copied = useRef(false);
  const [filesPending, setFilesPending] = useState(false);
  useEffect(() => {
    const from = fromMessage
      ? { bucket: fromMessage.bucket, files: fromMessage.attachments, where: "из сообщения" }
      : copyOf
        ? { bucket: TASK_BUCKET, files: copyOf.files, where: "из исходной задачи" }
        : null;
    if (!from?.files.length || !me || copied.current) return;
    copied.current = true;
    setFilesPending(true);
    void (async () => {
      const files: File[] = [];
      for (const a of from.files) {
        try {
          const res = await fetch(await signedFileUrl(from.bucket, a.path));
          if (!res.ok) throw new Error(String(res.status));
          files.push(new File([await res.blob()], a.name, { type: a.mime }));
        } catch {
          toast.error(`Не удалось взять файл «${a.name}» ${from.where}`);
        }
      }
      addFiles(files);
      setFilesPending(false);
    })();
  }, [fromMessage, copyOf, me, addFiles]);

  // ---- Шаблоны ----
  const [fill, setFill] = useState(initialMode);
  const unsaved = useContext(UnsavedFormContext);
  /** Другой вид той же задачи: заполненное остаётся, и вопрос о закрытии тоже. */
  const switchFill = (next: FillMode) => {
    if (next === fill) return;
    unsaved?.carry();
    setFill(next);
  };
  // «Из шаблона» в этом окне: выбрали шаблон, осталось выбрать вид.
  const [picked, setPicked] = useState<TaskTemplate | null>(null);
  // Редактор описания держит свой документ: шаблон подставляем новым полем.
  const [descRound, setDescRound] = useState(0);
  const fromTemplate = useRef<string | null>(null);
  /** Шаблон, по которому ставят: описание, обязательные поля, что видно. */
  const [tpl, setTpl] = useState<TaskTemplate | null>(null);
  // Пробовали поставить без обязательных полей — подсвечиваем пустые.
  const [tried, setTried] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);

  // Картинки описания копии: скачиваются и ждут новой задачи, как вставленные.
  const [imagesPending, setImagesPending] = useState(
    () => !!source?.description && descriptionHasFiles(source.description),
  );
  const imagesCopied = useRef(false);
  useEffect(() => {
    if (!imagesPending || imagesCopied.current || !source?.description) return;
    imagesCopied.current = true;
    void copyDescriptionImages(source.description).then(({ blocks, lost }) => {
      setDescDoc(blocks);
      setDescEditor(descriptionDraft(blocks));
      setDescRound((n) => n + 1);
      setImagesPending(false);
      if (lost) toast.warning("Не все картинки и файлы описания удалось скопировать");
    });
  }, [imagesPending, source]);

  /** Поля из шаблона; чего в нём нет (люди, проект, срок) — остаётся как было. */
  const fillFrom = (next: TaskTemplate) => {
    const t = next.task;
    // Файлы — те же, что в шаблоне; прежнего шаблона — убираем.
    files.addStored(t.files ?? [], tpl?.task.files);
    setTpl(next);
    setTried(false);
    const doc = t.description?.length ? t.description : null;
    fromTemplate.current = t.title;
    setTitle(t.title);
    setTitleError(null);
    if (t.assignees?.length) {
      setAssignees(t.assignees);
      setMode(t.mode ?? "separate");
    }
    if (t.head) setHead(t.head);
    if (t.coassignees?.length) setCoassignees(t.coassignees);
    if (t.watchers?.length) setWatchers(t.watchers);
    if (doc) {
      setDescDoc(doc);
      setDescEditor(descriptionDraft(doc));
      setDescRound((n) => n + 1);
    }
    if (t.checklists?.length) setLists(t.checklists);
    // Проект, в котором открыли окно, не трогаем; чужой проект разрешает только
    // шаблон «для всех» или «для выбранных» (task_template_pass).
    const foreign = next.scope === "shared" || next.scope === "custom";
    if (t.project_id && !initialProject && (foreign || projects.some((p) => p.id === t.project_id)))
      setProject(t.project_id);
    setUrgent(!!t.urgent);
    setReview(!!t.requires_review);
    setResultRequired(!!t.result_required);
    if (t.tags?.length) setTags(t.tags);
    const due = templateDeadline(t, new Date(), tz, workdayEnd, calendar);
    if (due) setDeadline(due);
    setReminder(due && t.reminder ? String(t.reminder.before_minutes) : "none");
  };

  const descriptionBlocks = descDoc ?? pmToBlocks(descEditor);
  const filled = filledFields({
    assignees,
    head,
    coassignees,
    watchers,
    deadline,
    project_id: project === NONE ? null : project,
    tags,
    description: !!descriptionBlocks?.length,
    checklists: lists,
    files: files.uploads.length,
  });
  // Раздел «Описание» и прочие ниже видны всегда — прячутся только строки свойств.
  const required = tpl?.required ?? [];
  const missing = tried ? missingFields(required, filled) : [];

  // Окно открыто по шаблону: ждём проекты и производственный календарь — от
  // них зависят проект и срок.
  const { isPending: projectsPending } = useQuery(projectsQuery);
  const { isPending: calendarPending } = useQuery(workCalendarQuery(tz));
  const waiting = projectsPending || calendarPending;
  const applied = useRef(false);
  useEffect(() => {
    if (!template || waiting || applied.current) return;
    applied.current = true;
    fillFrom(template);
  });
  // Проект исходной задачи, где меня нет: поставить туда нельзя.
  if (
    source &&
    !projectsPending &&
    project !== NONE &&
    project === source.project_id &&
    !projects.some((p) => p.id === project)
  )
    setProject(NONE);

  const saveTemplate = async (form: HTMLFormElement | null) => {
    if (!title.trim()) {
      setTitleError("Напишите, что сделать");
      return remindRequired(form, ["Название задачи"]);
    }
    const doc = descDoc ?? pmToBlocks(descEditor);
    const clean = doc ? withoutDescriptionFiles(doc) : null;
    setSavingTemplate(true);
    try {
      await saveAsTemplate(qc, {
        title: title.trim(),
        description: clean,
        project_id: project === NONE ? null : project,
        assignees,
        head,
        mode,
        coassignees,
        watchers,
        checklists: cleanLists(lists),
        urgent,
        requires_review: review,
        result_required: resultRequired,
        tags,
        deadline_days: null,
        deadline_time: null,
        files: files.files.slice(0, 20),
      });
      files.keep();
      toast.success("Шаблон сохранён — он в «Задачи» → «Шаблоны»", {
        description:
          "Срок и картинки описания в шаблон не входят. Срок «через N дней», описание шаблона и обязательные поля задайте в нём.",
      });
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setSavingTemplate(false);
    }
  };

  /** Следующие задачи — с теми же полями; срок — через столько же рабочих дней. */
  const saveRepeat = (
    tasks: { id: string }[],
    rule: RecurrenceRule,
    description: unknown[] | null,
  ) =>
    taskAction(qc, "task_recurrence_save", {
      p_id: null,
      p: {
        rule,
        at_time: schedule.time,
        mode: schedule.mode,
        active: true,
        first_tasks: tasks.map((t) => t.id),
        task: {
          title: title.trim(),
          description: description ? withoutDescriptionFiles(description) : null,
          project_id: project === NONE ? null : project,
          assignees,
          head,
          mode,
          coassignees,
          watchers,
          checklists: cleanLists(lists),
          urgent,
          requires_review: review,
          result_required: resultRequired,
          tags,
          reminder: reminder === "none" || !deadline ? null : { before_minutes: Number(reminder) },
          ...offset,
          ...(tpl ? { template_id: tpl.id } : {}),
        } satisfies RecurrenceTask,
      },
    });

  const submit = async (form: HTMLFormElement) => {
    const empty = missingFields(required, filled).map(fieldLabel);
    if (!title.trim()) {
      setTitleError("Напишите, что сделать");
      empty.unshift("Название задачи");
    }
    if (empty.length) {
      setTried(true);
      return remindRequired(form, empty);
    }
    if (filesPending || imagesPending || files.pending) {
      toast.info("Дождитесь загрузки файлов или уберите их");
      return;
    }
    if (reminder !== "none" && reminder !== "0" && !deadline) {
      toast.info("Напоминание «за … до срока» — сначала поставьте срок");
      return;
    }
    const rule = repeat ? schedule.build() : null;
    if (repeat && !rule) return;
    setSaving(true);
    // Картинки описания ещё не в хранилище (папки задачи нет): задача
    // ставится без них, они грузятся в её папку следом (pending-images.ts).
    const description = descriptionBlocks;
    const withImages = description && hasPendingImages(description) ? description : null;
    try {
      const r = await createTask(qc, {
        title: title.trim(),
        template_id: tpl?.id ?? null,
        has_images: !!withImages,
        assignees,
        head,
        mode: assignees.length > 1 ? mode : "shared",
        deadline,
        coassignees,
        watchers,
        description: withImages ? withoutPendingImages(withImages) : description,
        checklists: cleanLists(lists),
        project_id: project === NONE ? null : project,
        parent_id: parent?.id ?? null,
        source: fromMessage ? { chat_id: fromMessage.chatId, seq: fromMessage.seq } : null,
        result_required: resultRequired,
        tags,
        files: files.files,
        urgent,
        requires_review: review,
        reminder:
          reminder === "none" || !deadline
            ? null
            : {
                before_minutes: reminder === "0" ? undefined : Number(reminder),
                remind_at: reminder === "0" ? deadline : undefined,
              },
      });
      files.keep();
      onClose();
      if (withImages) void attachDescriptionImages(qc, r.tasks, withImages);
      if (rule)
        await saveRepeat(r.tasks, rule, description).catch((e) =>
          toast.warning("Задача поставлена, но повтор не сохранился", {
            description: `${taskErrorText(e)}. Задайте его в карточке задачи.`,
          }),
        );
      if (copyOf) {
        // Остаёмся там, где копировали: копию открывают из уведомления.
        const n = r.tasks[0]?.number;
        toast.success(
          r.tasks.length === 1 ? "Копия задачи поставлена" : `Поставлено копий: ${r.tasks.length}`,
          {
            action:
              n && r.tasks.length === 1
                ? { label: "Открыть", onClick: () => openTaskWindow({ number: n }) }
                : undefined,
          },
        );
      } else if (onCreated) {
        toast.success(
          r.tasks.length === 1
            ? `Задача «${title.trim()}» поставлена`
            : `Поставлено ${r.tasks.length} ${plural(r.tasks.length, "задача", "задачи", "задач")}`,
        );
        onCreated(r.tasks.map((t) => t.number));
      } else if (r.tasks.length === 1) {
        toast.success(`Задача «${title.trim()}» поставлена`);
        void navigate({
          to: "/tasks",
          search: (s: Record<string, unknown>) => ({ ...s, task: r.tasks[0].number }),
        });
      } else {
        toast.success(
          `Поставлено ${r.tasks.length} ${plural(r.tasks.length, "задача", "задачи", "задач")}`,
        );
        void navigate({ to: "/tasks", search: { role: "assigned" } });
      }
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setSaving(false);
    }
  };

  const offset = deadlineOffset(deadline, new Date(), tz, calendar);
  const lateDeadline = !!deadline && new Date(deadline) < new Date();

  const submitLabel =
    assignees.length > 1 && mode === "separate"
      ? `Поставить ${assignees.length} ${plural(assignees.length, "задачу", "задачи", "задач")}`
      : "Поставить задачу";

  // ---- Поля: одни в полной форме и по шагам ----
  const titleField = (invalid: boolean) => (
    <Input
      autoFocus
      value={title}
      maxLength={300}
      aria-label="Название задачи"
      aria-invalid={invalid}
      placeholder={
        phone || fill === "guide"
          ? "Что сделать?"
          : "Что сделать? Например: подготовить отчёт по Казани"
      }
      className="h-auto px-3 py-2 text-xl font-semibold"
      onChange={(e) => {
        setTitle(e.target.value);
        setTitleError(null);
      }}
    />
  );
  const taskProps = {
    state: {
      assignees,
      setAssignees,
      head,
      setHead,
      coassignees,
      setCoassignees,
      watchers,
      setWatchers,
      project,
      setProject,
      tags,
      setTags,
    },
    me,
    required,
    extraProject: tpl ? templateProject(tpl) : null,
    deadline: (
      <DeadlinePicker
        id="task-deadline"
        value={deadline}
        onChange={(iso) => {
          setDeadline(iso);
          // По шагам напоминания не видно: без срока оно не даст поставить задачу.
          if (!iso && fill === "guide") setReminder("none");
        }}
        tz={tz}
        workdayEnd={workdayEnd}
        calendar={calendar}
        fieldSize="sm"
        className={cn(lateDeadline && "border-destructive text-destructive")}
      />
    ),
  };
  const lateNote = lateDeadline && (
    <p className="text-sm font-medium text-destructive">
      Срок уже прошёл — задача сразу будет просроченной.
    </p>
  );
  const severalMode = <SeveralMode count={assignees.length} mode={mode} onChange={setMode} />;
  const absentNote = <AbsentNote ids={[...assignees, ...coassignees]} until={deadline} />;
  const descriptionField = (
    <>
      {imagesPending && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Копируем картинки описания…
        </p>
      )}
      <DescriptionField
        key={descRound}
        id="task-description"
        initialDoc={descEditor}
        images="deferred"
        onDocChange={(doc) => {
          setDescEditor(doc);
          setDescDoc(null);
        }}
        placeholder="Подробности, ссылки, что считать готовым"
      />
    </>
  );
  const checklistsField = <ChecklistsEditor lists={lists} onChange={setLists} />;

  const renderStep = (step: Exclude<GuideStep, "review">, stepMissing: boolean) => {
    if (step === "title") return titleField(stepMissing);
    if (step === "description") return descriptionField;
    if (step === "checklists") return checklistsField;
    if (step === "files") return <TaskUploadsSection state={files} bare missing={stepMissing} />;
    return (
      <>
        <TaskProps {...taskProps} only={step} />
        {step === "assignee" && severalMode}
        {(step === "assignee" || step === "coassignees") && absentNote}
        {step === "deadline" && lateNote}
      </>
    );
  };

  if (fill === "guide" && !tpl)
    // Шаблон подставится, как только придут проекты и производственный календарь.
    return (
      <div className="flex min-h-64 items-center justify-center" data-narrow="">
        <DialogTitle className="sr-only">Новая задача</DialogTitle>
        <DialogDescription className="sr-only">Открываем шаблон</DialogDescription>
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  if (fill === "guide" && tpl)
    return (
      <TemplateGuide
        key={tpl.id}
        template={tpl}
        title={title}
        filled={filled}
        values={summaryValues(
          {
            assignees,
            head,
            coassignees,
            watchers,
            deadline: deadline ? formatDeadline(deadline, tz) : "",
            project:
              [...projects, templateProject(tpl)].find((p) => p?.id === project)?.title ?? "",
            tags: allTags.filter((t) => tags.includes(t.id)).map((t) => t.name),
            description: descriptionBlocks,
            checklists: lists,
            files: files.uploads.map((u) => u.name),
          },
          personName,
        )}
        renderStep={renderStep}
        saving={saving}
        submitLabel={submitLabel}
        onSubmit={(form) => void submit(form)}
        onFull={() => switchFill("full")}
        onClose={onClose}
      />
    );

  return (
    <DialogForm onSubmit={(form) => void submit(form)}>
      <DialogHeader className="relative border-b px-4 py-4 sm:px-6 sm:pr-48">
        <DialogTitle>
          {copyOf ? "Копия задачи" : parent ? "Новая подзадача" : "Новая задача"}
        </DialogTitle>
        <DialogDescription>
          {copyOf
            ? "Проверьте и поправьте поля. Задача появится, только когда вы нажмёте «Поставить»; комментарии не копируются."
            : parent
              ? `К задаче «${parent.title}». Постановщик — вы.`
              : fromMessage
                ? "Из сообщения: текст и файлы уже подставлены, в чате появится ссылка на задачу."
                : "Постановщик — вы: примете работу и увидите задачу в «Поручил»."}
        </DialogDescription>
        <div className="mt-2 sm:absolute sm:top-1/2 sm:right-14 sm:mt-0 sm:-translate-y-1/2">
          <TemplatePicker onPick={setPicked} />
        </div>
      </DialogHeader>
      <DialogBody className="py-5">
        <div className="divide-y">
          <section className={cn(TASK_SECTION, "space-y-1.5")}>
            {tpl && (
              <TemplateNote
                template={tpl}
                onRemove={() => {
                  setTpl(null);
                  setTried(false);
                }}
                onGuide={() => switchFill("guide")}
              />
            )}
            {titleField(!!titleError)}
            {titleError && <p className="text-sm text-destructive">{titleError}</p>}
          </section>

          {/* Свойства — строками в две колонки, как в карточке задачи. */}
          <section className={cn(TASK_SECTION, "space-y-2")}>
            <TaskProps
              key={tpl?.id ?? "all"}
              {...taskProps}
              missing={missing}
              visible={tpl ? visibleFields(tpl, filled) : null}
              repeat={
                parent ? undefined : (
                  <Select
                    value={repeat ? schedule.freq : NONE}
                    onValueChange={(v) => {
                      setRepeat(v !== NONE);
                      if (v !== NONE) schedule.setFreq(v as RecurrenceRule["freq"]);
                    }}
                  >
                    <SelectTrigger aria-label="Повтор" fieldSize="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Не повторять</SelectItem>
                      {FREQS.map((f) => (
                        <SelectItem key={f.value} value={f.value}>
                          {f.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )
              }
            />
            {repeat && (
              <div className="space-y-3 rounded-lg border bg-muted/30 p-3 sm:p-4">
                <ScheduleFields schedule={schedule} />
                <ScheduleExample
                  schedule={schedule}
                  deadlineDays={offset.deadline_days ?? null}
                  deadlineTime={offset.deadline_time ?? null}
                  firstPosted
                />
                <p className="text-sm text-muted-foreground">
                  Первая задача появится сейчас, следующие — сами по расписанию; времени на
                  выполнение у них будет столько же, сколько у первой. Файлы и картинки останутся
                  только в первой. Изменить или выключить повтор — в «Регулярных» или в карточке
                  задачи.
                </p>
              </div>
            )}
            {lateNote}
            {severalMode}
            {absentNote}
          </section>

          <section
            className={cn(TASK_SECTION, "space-y-3")}
            data-missing={missing.includes("description") || undefined}
          >
            <h3 className="font-semibold">
              Описание
              {required.includes("description") && <RequiredMark />}
            </h3>
            {missing.includes("description") && (
              <p className="text-xs text-destructive">Заполните описание</p>
            )}
            {descriptionField}
          </section>

          <section
            className={cn(TASK_SECTION, "space-y-3")}
            data-missing={missing.includes("checklists") || undefined}
          >
            <h3 className="flex items-center gap-2 font-semibold">
              <ListChecks className="size-4 text-muted-foreground" />
              <span>
                Чек-листы
                {required.includes("checklists") && <RequiredMark />}
              </span>
            </h3>
            {missing.includes("checklists") && (
              <p className="text-xs text-destructive">Добавьте хотя бы один пункт</p>
            )}
            {checklistsField}
          </section>

          <TaskUploadsSection
            state={files}
            copying={filesPending}
            required={required.includes("files")}
            missing={missing.includes("files")}
          />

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
                <FormField label="Напомнить мне">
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
        </div>
      </DialogBody>
      <DialogFooter className="items-center">
        <Button
          variant="ghost"
          className="sm:mr-auto"
          disabled={savingTemplate}
          onClick={(e) => void saveTemplate(e.currentTarget.closest("form"))}
        >
          {savingTemplate ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <ClipboardList className="size-4" />
          )}
          <span className="max-sm:hidden">Сохранить как шаблон</span>
          <span className="sm:hidden">В шаблон</span>
        </Button>
        <Button variant="outline" onClick={onClose}>
          Отмена
        </Button>
        <Button type="submit" disabled={saving}>
          {saving && <Loader2 className="size-4 animate-spin" />}
          {submitLabel}
        </Button>
      </DialogFooter>
      <Dialog open={!!picked} onOpenChange={(o) => !o && setPicked(null)}>
        <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0 sm:max-w-xl">
          {picked && (
            <TemplateStart
              template={picked}
              replaces={!!title.trim() && title !== fromTemplate.current}
              onPick={(m) => {
                fillFrom(picked);
                switchFill(m);
                setPicked(null);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </DialogForm>
  );
}

/** По какому шаблону ставят и что в нём заполнить (решение владельца 2026-12-24). */
function TemplateNote({
  template,
  onRemove,
  onGuide,
}: {
  template: TaskTemplate;
  onRemove: () => void;
  onGuide: () => void;
}) {
  return (
    <div className="mb-3 space-y-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <ClipboardList className="size-4 shrink-0" />
        <span className="min-w-0 truncate">
          Шаблон <span className="font-medium text-foreground">«{template.name}»</span>
        </span>
        <Button
          variant="ghost"
          size="sm"
          title="По одному полю за шаг; заполненное сохранится"
          onClick={onGuide}
        >
          <ListOrdered /> По шагам
        </Button>
        <Button
          variant="ghost"
          size="sm"
          title="Поля останутся как есть, но описание шаблона и обязательные поля пропадут"
          onClick={onRemove}
        >
          <X /> Убрать
        </Button>
      </div>
      <TemplateAbout template={template} />
    </div>
  );
}
