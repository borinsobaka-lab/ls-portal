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
 * окно открыто сразу по шаблону (templates-page.tsx).
 * «Повтор» (решение владельца 2026-12-24): задача ставится сейчас, а
 * следующие — по расписанию (`task_recurrence_save` с `first_tasks`).
 * Копия (`copyOf`, openTaskCopy): поля, файлы и картинки исходной задачи,
 * без комментариев; пока не нажали «Поставить», ничего не создано.
 * Подзадача (`parent`) и задача из сообщения чата (`fromMessage`: название,
 * описание со ссылкой на сообщение, файлы сообщения) — этап 2.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarClock,
  ClipboardList,
  Eye,
  FolderOpen,
  ListChecks,
  Loader2,
  Paperclip,
  Repeat,
  RotateCw,
  Tag,
  UserPen,
  UserRound,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { useIsMobile } from "@/hooks/use-mobile";
import { useConfirm } from "@/components/confirm-dialog";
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
  PeopleField,
  PersonLine,
  ProjectTag,
  PropRow,
  SeveralModeHint,
  TASK_FIELD,
  TASK_SECTION,
  TaskBlockTitle,
} from "@/components/tasks/task-bits";
import { TaskTagsField } from "@/components/tasks/task-tags";
import { TemplatePicker } from "@/components/tasks/template-picker";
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
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import {
  formatFileSize,
  signedFileUrl,
  startResumableUpload,
  type ResumableUpload,
  type UploadedFile,
} from "@/lib/resumable-upload";
import {
  TASK_BUCKET,
  createTask,
  projectsQuery,
  saveAsTemplate,
  taskAction,
  workCalendarQuery,
  taskErrorText,
  updateTask,
  useMyProjects,
  useTaskClock,
  useWorkCalendar,
} from "@/lib/tasks/data";
import {
  cleanLists,
  plural,
  REMINDER_OPTIONS,
  taskCopyDraft,
  titleFromMessage,
  type DraftList,
} from "@/lib/tasks/logic";
import { openTaskWindow } from "@/lib/tasks/task-window";
import { deadlineOffset, templateDeadline } from "@/lib/tasks/templates";
import type {
  RecurrenceRule,
  RecurrenceTask,
  TaskBrief,
  TaskFull,
  TaskTemplate,
} from "@/lib/tasks/types";
import type { ChatAttachment } from "@/lib/chats/types";
import { descriptionDraft, pmToBlocks } from "@/lib/rich-text/blocknote";
import {
  copyDescriptionImages,
  descriptionHasFiles,
  hasPendingImages,
  uploadPendingImages,
  withoutDescriptionFiles,
  withoutPendingImages,
} from "@/lib/rich-text/pending-images";
import { cn } from "@/lib/utils";

const NONE = "none";

const TIPS = {
  project:
    "Задачу проекта видят все его участники; «Требует проверки» и правило срока — как в проекте.",
  assignees:
    "Исполнитель отвечает за результат. Несколько человек — выберите: одна общая задача или отдельная каждому.",
  coassignees: "Помогают исполнителю: видят задачу, ведут чек-листы и файлы, но не завершают.",
  watchers: "Только следят: видят задачу и обсуждение, уведомления — по своей настройке.",
  review: "Исполнитель не завершит задачу сам — отправит на проверку, вы примете или вернёте.",
  result: "Исполнитель не завершит задачу, пока не напишет результат: что сделано, ссылка, цифры.",
};

/** Сообщение чата, из которого ставят задачу. */
export type TaskFromMessage = {
  chatId: string;
  seq: number;
  text: string;
  authorName: string;
  attachments: ChatAttachment[];
  /** Бакет файлов сообщения. */
  bucket: string;
};

/** Описание из сообщения: текст и ссылка «Сообщение от …». */
function messageDoc(m: TaskFromMessage): unknown[] {
  const url = `${window.location.origin}/chats/${m.chatId}?m=${m.seq}`;
  const lines = m.text.replace(/\r/g, "").split("\n");
  return [
    ...lines.map((line) => ({
      type: "paragraph",
      content: line ? [{ type: "text", text: line, styles: {} }] : [],
    })),
    {
      type: "paragraph",
      content: [
        { type: "text", text: `Из чата, автор — ${m.authorName}: `, styles: { italic: true } },
        {
          type: "link",
          href: url,
          content: [{ type: "text", text: "открыть сообщение", styles: {} }],
        },
      ],
    },
  ];
}

type Upload = {
  key: string;
  name: string;
  size: number;
  progress: number;
  done?: UploadedFile;
  error?: string;
  waiting?: boolean;
};

/**
 * Картинки описания из окна постановки — в папку каждой поставленной задачи
 * (`kb-media`, `tasks/<задача>/`) и описание целиком следом (задача уже
 * поставлена без них). Не вышло — предупреждение, задача остаётся.
 */
async function attachDescriptionImages(
  qc: ReturnType<typeof useQueryClient>,
  tasks: { id: string; number: number }[],
  description: unknown[],
) {
  let failed = 0;
  for (const t of tasks) {
    try {
      const up = await uploadPendingImages(description, `tasks/${t.id}`);
      failed += up.failed;
      await updateTask(qc, t, { description: up.blocks });
    } catch {
      failed++;
    }
  }
  if (failed)
    toast.warning(
      "Задача поставлена, но не все картинки описания загрузились — добавьте их в карточке",
    );
}

export function NewTaskDialog({
  open,
  onClose,
  initialAssignee,
  initialProject,
  parent,
  fromMessage,
  onCreated,
  template,
  copyOf,
}: {
  open: boolean;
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
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0 sm:max-w-4xl">
        {open && (
          <TaskForm
            onClose={onClose}
            initialAssignee={initialAssignee}
            initialProject={initialProject}
            parent={parent}
            fromMessage={fromMessage}
            onCreated={onCreated}
            template={template}
            copyOf={copyOf}
          />
        )}
      </DialogContent>
    </Dialog>
  );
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
}: {
  onClose: () => void;
  initialAssignee?: string;
  initialProject?: string;
  parent?: Pick<TaskBrief, "id" | "number" | "title">;
  fromMessage?: TaskFromMessage;
  onCreated?: (numbers: number[]) => void;
  template?: TaskTemplate;
  copyOf?: TaskFull;
}) {
  const phone = useIsMobile();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: profile } = useStaffProfile();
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
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [saving, setSaving] = useState(false);
  const schedule = useSchedule();
  const [repeat, setRepeat] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);
  const handles = useRef(new Map<string, ResumableUpload>());
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const map = handles.current;
    return () => map.forEach((h) => h.cancel(false));
  }, []);

  const addFiles = useCallback(
    (files: File[]) => {
      if (!me) return;
      for (const file of files) {
        const key = crypto.randomUUID();
        const patch = (p: Partial<Upload>) =>
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...p } : x)));
        setUploads((u) => [...u, { key, name: file.name, size: file.size, progress: 0 }]);
        const h = startResumableUpload(TASK_BUCKET, `new/${me}`, file, (s) => {
          if (s.status === "uploading") patch({ progress: s.share, waiting: false });
          else if (s.status === "waiting") patch({ progress: s.share, waiting: true });
          else if (s.status === "done") patch({ progress: 1, done: s.attachment, waiting: false });
          else patch({ error: s.message, waiting: false });
        });
        handles.current.set(key, h);
      }
    },
    [me],
  );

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
  const { confirm, confirmDialog } = useConfirm();
  // Редактор описания держит свой документ: шаблон подставляем новым полем.
  const [descRound, setDescRound] = useState(0);
  const fromTemplate = useRef<string | null>(null);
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
  const fillFrom = (tpl: TaskTemplate) => {
    const t = tpl.task;
    const doc = t.description?.length ? t.description : null;
    fromTemplate.current = t.title;
    setTitle(t.title);
    setTitleError(null);
    if (t.assignees?.length) {
      setAssignees(t.assignees);
      setMode(t.mode ?? "separate");
    }
    if (t.coassignees?.length) setCoassignees(t.coassignees);
    if (t.watchers?.length) setWatchers(t.watchers);
    if (doc) {
      setDescDoc(doc);
      setDescEditor(descriptionDraft(doc));
      setDescRound((n) => n + 1);
    }
    if (t.checklists?.length) setLists(t.checklists);
    // Проект, в котором открыли окно, и проект, где человека уже нет, не трогаем.
    if (t.project_id && !initialProject && projects.some((p) => p.id === t.project_id))
      setProject(t.project_id);
    setUrgent(!!t.urgent);
    setReview(!!t.requires_review);
    setResultRequired(!!t.result_required);
    if (t.tags?.length) setTags(t.tags);
    const due = templateDeadline(t, new Date(), tz, workdayEnd, calendar);
    if (due) setDeadline(due);
    setReminder(due && t.reminder ? String(t.reminder.before_minutes) : "none");
  };

  const pickTemplate = async (tpl: TaskTemplate) => {
    if (title.trim() && title !== fromTemplate.current) {
      const ok = await confirm({
        title: `Заполнить по шаблону «${tpl.name}»?`,
        description: "Название и поля, которые есть в шаблоне, заменятся.",
        confirmLabel: "Заполнить",
        destructive: false,
      });
      if (!ok) return;
    }
    fillFrom(tpl);
  };

  // Окно открыто по шаблону: ждём проекты и производственный календарь — от
  // них зависят проект и срок.
  const { isPending: projectsPending } = useQuery(projectsQuery);
  const { isPending: calendarPending } = useQuery(workCalendarQuery(tz));
  const waiting = projectsPending || calendarPending;
  const filled = useRef(false);
  useEffect(() => {
    if (!template || waiting || filled.current) return;
    filled.current = true;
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

  const saveTemplate = async () => {
    if (!title.trim()) {
      setTitleError("Напишите, что сделать");
      return;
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
      });
      toast.success("Шаблон сохранён — он в «Задачи» → «Шаблоны»", {
        description:
          "Срок, файлы и картинки в шаблон не входят. Срок «через N дней» задайте в нём.",
      });
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setSavingTemplate(false);
    }
  };

  const removeUpload = (key: string) => {
    handles.current.get(key)?.cancel();
    handles.current.delete(key);
    setUploads((u) => u.filter((x) => x.key !== key));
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
        } satisfies RecurrenceTask,
      },
    });

  const submit = async () => {
    if (!title.trim()) {
      setTitleError("Напишите, что сделать");
      return;
    }
    if (filesPending || imagesPending || uploads.some((u) => !u.done)) {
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
    const description = descDoc ?? pmToBlocks(descEditor);
    const withImages = description && hasPendingImages(description) ? description : null;
    try {
      const r = await createTask(qc, {
        title: title.trim(),
        assignees,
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
        files: uploads.flatMap((u) => (u.done ? [u.done] : [])),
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
      handles.current.clear();
      onClose();
      if (withImages) void attachDescriptionImages(qc, r.tasks, withImages);
      if (rule)
        await saveRepeat(r.tasks, rule, description).catch((e) =>
          toast.warning("Задача поставлена, но повтор не сохранился", {
            description: `${taskErrorText(e)}. Задайте его в карточке задачи.`,
          }),
        );
      if (r.tagsFailed)
        toast.warning("Задача поставлена, но теги не сохранились — добавьте их в карточке задачи");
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

  return (
    <DialogForm onSubmit={() => void submit()}>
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
          <TemplatePicker onPick={(t) => void pickTemplate(t)} />
        </div>
      </DialogHeader>
      <DialogBody className="py-5">
        <div className="divide-y">
          <section className={cn(TASK_SECTION, "space-y-1.5")}>
            <Input
              autoFocus
              value={title}
              maxLength={300}
              aria-label="Название задачи"
              aria-invalid={!!titleError}
              placeholder={
                phone ? "Что сделать?" : "Что сделать? Например: подготовить отчёт по Казани"
              }
              className="h-auto px-3 py-2 text-xl font-semibold"
              onChange={(e) => {
                setTitle(e.target.value);
                setTitleError(null);
              }}
            />
            {titleError && <p className="text-sm text-destructive">{titleError}</p>}
          </section>

          {/* Свойства — строками в две колонки, как в карточке задачи. */}
          <section className={cn(TASK_SECTION, "space-y-2")}>
            <div className="grid gap-x-8 sm:grid-cols-2">
              <div className="min-w-0">
                <PropRow icon={UserPen} label="Постановщик">
                  <PersonLine id={me} />
                </PropRow>
                <PropRow icon={UserRound} label="Исполнитель">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <PeopleField
                      reach="task"
                      title="Исполнители"
                      value={assignees}
                      onChange={setAssignees}
                      addLabel="Выбрать"
                    />
                    {assignees.length === 0 && (
                      <span className="text-xs text-muted-foreground">не выбран — вам</span>
                    )}
                  </div>
                </PropRow>
                <PropRow icon={Users} label="Соисполнители">
                  <PeopleField
                    reach="task"
                    title="Соисполнители"
                    value={coassignees}
                    onChange={setCoassignees}
                    exclude={assignees}
                  />
                </PropRow>
                <PropRow icon={Eye} label="Наблюдатели">
                  <PeopleField
                    reach="watch"
                    title="Наблюдатели"
                    value={watchers}
                    onChange={setWatchers}
                    exclude={[...assignees, ...coassignees]}
                  />
                </PropRow>
              </div>
              <div className="min-w-0">
                <PropRow icon={CalendarClock} label="Срок">
                  <DeadlinePicker
                    id="task-deadline"
                    value={deadline}
                    onChange={setDeadline}
                    tz={tz}
                    workdayEnd={workdayEnd}
                    calendar={calendar}
                    fieldSize="sm"
                    className={cn(lateDeadline && "border-destructive text-destructive")}
                  />
                </PropRow>
                {projects.length > 0 && (
                  <PropRow icon={FolderOpen} label="Проект">
                    <Select value={project} onValueChange={setProject}>
                      <SelectTrigger aria-label="Проект" title={TIPS.project} fieldSize="sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>Без проекта</SelectItem>
                        {projects.map((pr) => (
                          <SelectItem key={pr.id} value={pr.id}>
                            <ProjectTag project={pr} />
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </PropRow>
                )}
                <PropRow icon={Tag} label="Теги">
                  <TaskTagsField value={tags} onChange={setTags} />
                </PropRow>
                {!parent && (
                  <PropRow icon={Repeat} label="Повтор">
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
                  </PropRow>
                )}
              </div>
            </div>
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
            {lateDeadline && (
              <p className="text-sm font-medium text-destructive">
                Срок уже прошёл — задача сразу будет просроченной.
              </p>
            )}
            {assignees.length > 1 && (
              <SegmentedControl
                aria-label="Как поставить нескольким"
                fullWidth
                value={mode}
                onChange={setMode}
                options={[
                  { value: "separate", label: `Отдельная каждому (${assignees.length})` },
                  { value: "shared", label: "Одна общая задача" },
                ]}
              />
            )}
            {assignees.length > 1 && <SeveralModeHint mode={mode} count={assignees.length} />}
            <AbsentNote ids={[...assignees, ...coassignees]} until={deadline} />
          </section>

          <section className={cn(TASK_SECTION, "space-y-3")}>
            <h3 className="font-semibold">Описание</h3>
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
          </section>

          <section className={cn(TASK_SECTION, "space-y-3")}>
            <h3 className="flex items-center gap-2 font-semibold">
              <ListChecks className="size-4 text-muted-foreground" /> Чек-листы
            </h3>
            <ChecklistsEditor lists={lists} onChange={setLists} />
          </section>

          <section
            className={cn(TASK_SECTION, "space-y-3")}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              addFiles(Array.from(e.dataTransfer.files));
            }}
          >
            <h3 className="flex items-center gap-2 font-semibold">
              <Paperclip className="size-4 text-muted-foreground" /> Файлы
              {uploads.length > 0 && (
                <span className="text-sm font-normal text-muted-foreground">{uploads.length}</span>
              )}
            </h3>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                addFiles(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            {filesPending && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Копируем файлы…
              </p>
            )}
            {uploads.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {uploads.map((u) => (
                  <span
                    key={u.key}
                    className={cn(
                      "relative flex max-w-64 items-center gap-2 overflow-hidden rounded-md border bg-background py-1 pr-1 pl-2 text-xs",
                      u.error && "border-destructive text-destructive",
                    )}
                    title={u.error ?? u.name}
                  >
                    {u.waiting ? (
                      <WifiOff className="size-3.5 shrink-0 text-amber-600" />
                    ) : (
                      !u.done && !u.error && <Loader2 className="size-3.5 shrink-0 animate-spin" />
                    )}
                    <span className="truncate">{u.name}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {u.error
                        ? "ошибка"
                        : u.waiting
                          ? `${Math.round(u.progress * 100)}% · нет связи`
                          : formatFileSize(u.size)}
                    </span>
                    {u.waiting && (
                      <button
                        type="button"
                        className="rounded p-0.5 hover:bg-muted"
                        aria-label={`Повторить ${u.name}`}
                        onClick={() => handles.current.get(u.key)?.resume()}
                      >
                        <RotateCw className="size-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="rounded p-0.5 hover:bg-muted"
                      aria-label={`Убрать ${u.name}`}
                      onClick={() => removeUpload(u.key)}
                    >
                      <X className="size-3.5" />
                    </button>
                    {!u.done && !u.error && (
                      <span
                        className="absolute bottom-0 left-0 h-0.5 bg-chat-accent transition-[width]"
                        style={{ width: `${Math.round(u.progress * 100)}%` }}
                      />
                    )}
                  </span>
                ))}
              </div>
            )}
            <button
              type="button"
              className={cn(
                TASK_FIELD,
                "flex items-center justify-center gap-2 border-dashed py-4 text-muted-foreground",
              )}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip className="size-4" /> Добавить вложения
              <span className="hidden sm:inline">— или перетащите файлы сюда</span>
            </button>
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
          onClick={() => void saveTemplate()}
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
          {assignees.length > 1 && mode === "separate"
            ? `Поставить ${assignees.length} ${plural(assignees.length, "задачу", "задачи", "задач")}`
            : "Поставить задачу"}
        </Button>
      </DialogFooter>
      {confirmDialog}
    </DialogForm>
  );
}
