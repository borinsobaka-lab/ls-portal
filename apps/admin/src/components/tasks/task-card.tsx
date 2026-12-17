/**
 * Карточка задачи (план, 3.4): слева — название, описание (редактор базы
 * знаний: картинки, файлы, оформление), чек-листы, файлы, «Комментарии» и
 * «История»; справа — статус и действия, срок, люди, «Требует проверки»,
 * напоминания, уведомления; этап 2 — подзадачи, результат, «Подзадача к» и
 * «Из сообщения в чате». Открывается панелью поверх списка (`?task=`) и
 * своей страницей `/tasks/1234`. Что можно — taskPerms (lib/tasks/logic.ts),
 * последнее слово — у базы.
 */
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Bell,
  Copy,
  CornerLeftUp,
  Eye,
  EyeOff,
  Loader2,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { DeadlinePicker } from "@/components/tasks/deadline-picker";
import { TaskChecklists } from "@/components/tasks/task-checklists";
import { TaskComments } from "@/components/tasks/task-comments";
import { TaskHistory } from "@/components/tasks/task-history";
import { TaskFiles } from "@/components/tasks/task-files";
import { TaskOrigin, TaskResult, TaskSubtasks } from "@/components/tasks/task-subtasks";
import { TaskTagsField } from "@/components/tasks/task-tags";
import { useConfirm } from "@/components/confirm-dialog";
import {
  AbsentNote,
  PeopleField,
  PersonLine,
  ProjectTag,
  TASK_BLOCK,
  TASK_FIELD,
  TASK_SECTION,
  TaskBlockTitle,
  TaskStatusChip,
  UrgentMark,
} from "@/components/tasks/task-bits";
import { PeoplePicker } from "@/components/chats/dialogs";
import { useAutosave, type AutosaveResult } from "@/components/kb/use-autosave";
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
import { FormField, InfoNote, SwitchRow } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { formatDateTime } from "@/lib/format";
import {
  projectQuery,
  setTaskResult,
  setTaskStatus,
  setTaskTags,
  taskAction,
  taskRpc,
  taskErrorText,
  updateTask,
  useMyProjects,
  useTaskCard,
  useTaskClock,
  useWorkCalendar,
  warmTaskCard,
} from "@/lib/tasks/data";
import {
  assigneeOf,
  creatorOf,
  formatMoment,
  isOverdue,
  memberIds,
  plural,
  REMINDER_OPTIONS,
  taskPerms,
  type StatusAction,
} from "@/lib/tasks/logic";
import type { TaskFull } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

const NONE = "none";

import { KbContent } from "@/components/kb/kb-content";
import { DescriptionField } from "@/components/description-field";
import { descriptionDraft, pmToBlocks } from "@/lib/rich-text/blocknote";
import { preloadDescriptionEditor } from "@/lib/rich-text/editor-chunk";

const TIPS = {
  review: "Исполнитель не завершит сам — отправит на проверку, постановщик примет или вернёт.",
  result: "Исполнитель не завершит задачу, пока не напишет результат: что сделано, ссылка, цифры.",
  notify:
    "«Только моё» — когда от вас нужно действие (поставили, на проверке, вернули, срок). Своё напоминание приходит всегда.",
};

type Ask = {
  title: string;
  description: string;
  label: string;
  required: boolean;
  confirm: string;
  /** Текст в поле сразу (правка результата). */
  initial?: string;
  rows?: number;
  run: (text: string) => Promise<void>;
};

export function TaskCard({
  number,
  onClose,
  focusComment,
}: {
  number: number;
  onClose?: () => void;
  /** Комментарий, к которому прокрутить (ссылка из уведомления). */
  focusComment?: string;
}) {
  const qc = useQueryClient();
  // Проект задачи известен по строке списка — грузим его вместе с карточкой.
  useEffect(() => warmTaskCard(qc, number), [qc, number]);
  const { data: task, isPending, error } = useTaskCard(number);
  if (isPending)
    return (
      <div className="flex h-60 items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  if (error || !task)
    return (
      <div className="space-y-3 p-6 text-center">
        <p className="font-medium">Задача #{number} не найдена</p>
        <p className="text-sm text-muted-foreground">
          Её удалили, или она видна только участникам и их руководителям.
        </p>
        {onClose && (
          <Button variant="outline" onClick={onClose}>
            Закрыть
          </Button>
        )}
      </div>
    );
  return <TaskCardBody key={task.id} task={task} onClose={onClose} focusComment={focusComment} />;
}

function TaskCardBody({
  task,
  onClose,
  focusComment,
}: {
  task: TaskFull;
  onClose?: () => void;
  focusComment?: string;
}) {
  const qc = useQueryClient();
  const { data: profile } = useStaffProfile();
  const me = profile?.id ?? "";
  const { tz, workdayEnd } = useTaskClock();
  const calendar = useWorkCalendar(tz);
  const perms = taskPerms(task);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [editTitle, setEditTitle] = useState<string | null>(null);
  const [editDesc, setEditDesc] = useState(false);
  // После смены статуса кнопки на миг не нажимаются: на месте «Начать»
  // оказывается «Завершить», и второй щелчок завершал бы задачу.
  const [statusLock, setStatusLock] = useState(false);
  const { confirm, confirmDialog } = useConfirm();
  const projects = useMyProjects();
  const assignee = assigneeOf(task);
  const creator = creatorOf(task);
  const co = memberIds(task, "coassignee");
  const watchers = memberIds(task, "watcher");
  const late = isOverdue(task);

  const run = async (p: Promise<unknown>, ok?: string) => {
    try {
      await p;
      if (ok) toast.success(ok);
    } catch (e) {
      toast.error(taskErrorText(e));
      throw e;
    }
  };
  const quiet = (p: Promise<unknown>, ok?: string) => void run(p, ok).catch(() => {});

  const setMembers = (next: { assignee?: string; co?: string[]; watchers?: string[] }) =>
    quiet(
      taskAction(qc, "task_set_members", {
        p_task: task.id,
        p_assignee: next.assignee ?? assignee,
        p_coassignees: next.co ?? co,
        p_watchers: next.watchers ?? watchers,
      }),
    );

  const status = (action: StatusAction) => {
    if (action === "return") {
      setAsk({
        title: task.status === "review" ? "Вернуть на доработку" : "Вернуть в работу",
        description: "Исполнитель получит уведомление с вашим комментарием.",
        label: "Что исправить",
        required: task.status === "review",
        confirm: "Вернуть",
        run: (text) => run(setTaskStatus(qc, task, "return", text)),
      });
      return;
    }
    if (action === "cancel") {
      setAsk({
        title: "Отменить задачу?",
        description:
          "Она уйдёт в завершённые со статусом «Отменена». Вернуть можно кнопкой «Возобновить».",
        label: "Причина",
        required: false,
        confirm: "Отменить задачу",
        run: (text) => run(setTaskStatus(qc, task, "cancel", text)),
      });
      return;
    }
    if (action === "complete") {
      void complete();
      return;
    }
    changeStatus(action);
  };
  const changeStatus = (action: StatusAction) => {
    setStatusLock(true);
    void run(setTaskStatus(qc, task, action))
      .catch(() => {})
      .finally(() => window.setTimeout(() => setStatusLock(false), 700));
  };

  // «Завершить»: открытые подзадачи и неотмеченные пункты чек-листов —
  // спросить; «Нужен результат» — сначала результат.
  const complete = async () => {
    const open = task.subtasks.filter((s) => s.status !== "done" && s.status !== "cancelled");
    const unchecked = task.check_total - task.check_done;
    const left = [
      open.length > 0
        ? `Не завершены ${open.length} ${plural(open.length, "подзадача", "подзадачи", "подзадач")}: ${open
            .slice(0, 3)
            .map((s) => `#${s.number}`)
            .join(", ")}${open.length > 3 ? "…" : ""} — они останутся в работе.`
        : "",
      unchecked > 0
        ? `В чек-листах не ${plural(unchecked, "отмечен", "отмечены", "отмечено")} ${unchecked} ${plural(unchecked, "пункт", "пункта", "пунктов")} из ${task.check_total}.`
        : "",
    ].filter(Boolean);
    if (
      left.length > 0 &&
      !(await confirm({
        title: "Завершить задачу?",
        description: left.join(" "),
        confirmLabel: task.requires_review && !perms.boss ? "На проверку" : "Завершить",
        destructive: false,
      }))
    )
      return;
    if (task.result_required && !task.result) {
      setAsk({
        title: "Результат задачи",
        description: "Постановщик просит результат: без него задачу не завершить.",
        label: "Что сделано",
        required: true,
        confirm: task.requires_review && !perms.boss ? "На проверку" : "Завершить",
        rows: 6,
        run: async (text) => {
          await run(setTaskResult(qc, task, text));
          await run(setTaskStatus(qc, task, "complete"));
        },
      });
      return;
    }
    changeStatus("complete");
  };

  const attachParent = () =>
    setAsk({
      title: "Сделать подзадачей",
      description: "Номер задачи, к которой относится эта, — например 1234.",
      label: "Номер родительской задачи",
      required: true,
      confirm: "Привязать",
      rows: 1,
      run: async (text) => {
        const n = Number(text.replace(/\D/g, ""));
        if (!n) {
          toast.error("Нужен номер задачи");
          throw new Error("bad number");
        }
        await run(
          (async () => {
            const parent = await taskRpc<{ id: string }>("task_get", { p_number: n });
            await updateTask(qc, task, { parent_id: parent.id });
          })(),
          `Теперь это подзадача #${n}`,
        );
      },
    });

  const changeDeadline = (iso: string | null) => {
    if (perms.deadline === "reason") {
      setAsk({
        title: "Перенести срок",
        description: `Новый срок — ${formatMoment(iso, tz)}. Постановщик увидит причину в истории и в уведомлении.`,
        label: "Причина переноса",
        required: true,
        confirm: "Перенести",
        run: (text) => run(updateTask(qc, task, { deadline: iso }, text)),
      });
      return;
    }
    quiet(updateTask(qc, task, { deadline: iso }));
  };

  const save = async (doc: unknown[]): Promise<AutosaveResult> => {
    try {
      await updateTask(qc, task, { description: doc });
      return "ok";
    } catch {
      return "error";
    }
  };
  const { state: saveState, schedule, setBaseline, flush } = useAutosave(save, 1500);
  const openDesc = () => {
    setBaseline(task.description ?? []);
    setEditDesc(true);
  };
  const closeDesc = () => {
    void flush();
    setEditDesc(false);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      {/* ---- Основное ---- */}
      <div className={cn(TASK_BLOCK, "min-w-0 divide-y")}>
        <header className={cn(TASK_SECTION, "space-y-2")}>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <button
              type="button"
              className="inline-flex items-center gap-1 font-medium hover:text-foreground"
              title="Скопировать ссылку на задачу"
              onClick={() =>
                void navigator.clipboard
                  .writeText(`${window.location.origin}/tasks/${task.number}`)
                  .then(() => toast.success("Ссылка скопирована"))
              }
            >
              #{task.number} <Copy className="size-3.5" />
            </button>
            <TaskStatusChip status={task.status} />
            {task.urgent && <UrgentMark />}
            {late && <span className="font-medium text-destructive">Просрочена</span>}
          </div>
          {editTitle !== null ? (
            <Input
              autoFocus
              value={editTitle}
              maxLength={300}
              aria-label="Название задачи"
              className="-mx-2 h-auto w-[calc(100%+1rem)] px-2 py-1 text-xl font-semibold md:text-xl"
              onChange={(e) => setEditTitle(e.target.value)}
              onBlur={() => {
                const v = editTitle.trim();
                setEditTitle(null);
                if (v && v !== task.title) quiet(updateTask(qc, task, { title: v }));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") setEditTitle(null);
              }}
            />
          ) : perms.edit ? (
            // Название — как поле: при наведении видна обводка, нажатие — правка.
            <h2 className="text-xl font-semibold">
              <button
                type="button"
                title="Изменить название"
                className="-mx-2 block w-[calc(100%+1rem)] cursor-text rounded-lg border border-transparent px-2 py-1 text-left break-words transition-colors hover:border-input focus-visible:border-ring focus-visible:outline-none"
                onClick={() => setEditTitle(task.title)}
              >
                {task.title}
              </button>
            </h2>
          ) : (
            <h2 className="text-xl font-semibold break-words">{task.title}</h2>
          )}
          <TaskOrigin task={task} canEdit={perms.edit} />
          {perms.actions.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1 lg:hidden">
              <StatusButtons perms={perms} onAction={status} disabled={statusLock} />
            </div>
          )}
        </header>

        <section className={cn(TASK_SECTION, "space-y-3")}>
          <div className="flex items-center gap-2">
            <h3 className="font-semibold">Описание</h3>
            {editDesc && (
              <span className="ml-auto text-xs text-muted-foreground">
                {saveState === "saving" || saveState === "pending"
                  ? "Сохраняется…"
                  : saveState === "error"
                    ? "Не сохранилось — повторим"
                    : "Сохранено"}
              </span>
            )}
          </div>
          {editDesc ? (
            // Тот же редактор, что в окне постановки и у события календаря
            // (решение владельца 2026-12-17); хранится документ BlockNote.
            <div
              className="space-y-2"
              onKeyDown={(e) => {
                if (e.key === "Escape" && !e.defaultPrevented) closeDesc();
              }}
            >
              <DescriptionField
                id="task-card-description"
                initialDoc={descriptionDraft(task.description)}
                onDocChange={(doc) => schedule(pmToBlocks(doc) ?? [])}
                placeholder="Подробности, ссылки, что считать готовым"
              />
              <div className="flex justify-end">
                <Button size="sm" onClick={closeDesc}>
                  Готово
                </Button>
              </div>
            </div>
          ) : perms.edit ? (
            // Описание — поле с обводкой: нажатие сразу открывает редактор
            // (ссылки внутри текста открываются, а не включают правку).
            <div
              role="button"
              tabIndex={0}
              title="Изменить описание"
              className={cn(TASK_FIELD, "cursor-text")}
              // Редактор — отдельный кусок: грузим его заранее, по наведению.
              onPointerEnter={preloadDescriptionEditor}
              onFocus={preloadDescriptionEditor}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("a, button, input, video, audio")) return;
                openDesc();
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  openDesc();
                }
              }}
            >
              {task.description && task.description.length > 0 ? (
                <div className="[&_.bn-editor]:px-0!">
                  <KbContent
                    nodeId={task.id}
                    filesFolder={`tasks/${task.id}`}
                    initial={task.description}
                    editable={false}
                    loading={<div className="h-6" />}
                  />
                </div>
              ) : (
                <span className="text-muted-foreground">
                  Добавьте описание: что сделать, зачем, ссылки
                </span>
              )}
            </div>
          ) : task.description && task.description.length > 0 ? (
            <div className="-mx-1 [&_.bn-editor]:px-1!">
              <KbContent
                nodeId={task.id}
                filesFolder={`tasks/${task.id}`}
                initial={task.description}
                editable={false}
                loading={<div className="h-6" />}
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Без описания</p>
          )}
        </section>

        <TaskResult
          task={task}
          canWrite={perms.worker}
          doer={task.my_roles.includes("assignee") || task.my_roles.includes("coassignee")}
          onSave={(text) => run(setTaskResult(qc, task, text))}
        />
        <TaskChecklists task={task} canWork={perms.work} me={me} />
        <TaskFiles task={task} canWork={perms.work} canRemoveAll={perms.boss} me={me} />
        <TaskSubtasks task={task} tz={tz} />

        <Tabs defaultValue="comments" className={TASK_SECTION}>
          <TabsList>
            <TabsTrigger value="comments">
              Комментарии
              {!!task.comments_count && (
                <span className="ml-1.5 text-muted-foreground tabular-nums">
                  {task.comments_count}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="history">История</TabsTrigger>
          </TabsList>
          <TabsContent value="comments" className="pt-3">
            <TaskComments task={task} me={me} focusId={focusComment} />
          </TabsContent>
          <TabsContent value="history" className="pt-3">
            <TaskHistory task={task} tz={tz} />
          </TabsContent>
        </Tabs>
      </div>

      {/* ---- Сбоку ---- */}
      <aside className="min-w-0 space-y-4">
        {perms.actions.length > 0 && (
          <div className={cn(TASK_BLOCK, "hidden flex-wrap gap-2 lg:flex")}>
            <StatusButtons perms={perms} onAction={status} disabled={statusLock} />
          </div>
        )}
        <div className={cn(TASK_BLOCK, "space-y-4")}>
          <TaskBlockTitle>Сроки и место</TaskBlockTitle>
          <FormField label="Срок" htmlFor="task-card-deadline">
            <DeadlinePicker
              id="task-card-deadline"
              value={task.deadline}
              onChange={changeDeadline}
              tz={tz}
              workdayEnd={workdayEnd}
              calendar={calendar}
              allowClear={perms.boss}
              disabled={!perms.deadline}
              className={cn(late && "border-destructive text-destructive")}
            />
          </FormField>
          <FormField label="Теги" htmlFor={null}>
            <TaskTagsField
              value={task.tags.map((t) => t.id)}
              disabled={!perms.worker}
              onChange={(ids) => quiet(setTaskTags(qc, task, ids))}
            />
          </FormField>
          <FormField label="Проект" htmlFor={null}>
            {perms.edit ? (
              <Select
                value={task.project_id ?? NONE}
                onValueChange={(v) =>
                  quiet(updateTask(qc, task, { project_id: v === NONE ? null : v }))
                }
              >
                <SelectTrigger aria-label="Проект">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Без проекта</SelectItem>
                  {task.project && !projects.some((p) => p.id === task.project_id) && (
                    <SelectItem value={task.project.id}>{task.project.title}</SelectItem>
                  )}
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : task.project ? (
              <Link
                to="/tasks/projects/$projectId"
                params={{ projectId: task.project.id }}
                className="text-sm hover:underline"
              >
                <ProjectTag project={task.project} />
              </Link>
            ) : (
              <span className="text-sm text-muted-foreground">—</span>
            )}
          </FormField>
          {task.project_id && <StageField task={task} canMove={perms.worker} />}
        </div>
        <div className={cn(TASK_BLOCK, "space-y-4")}>
          <TaskBlockTitle>Люди</TaskBlockTitle>
          <FormField label="Постановщик" htmlFor={null}>
            <PersonLine id={creator} />
          </FormField>
          <FormField label="Исполнитель" htmlFor={null}>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {perms.boss ? (
                <PeopleField
                  single
                  value={assignee ? [assignee] : []}
                  onChange={(ids) => ids[0] && setMembers({ assignee: ids[0] })}
                />
              ) : (
                <>
                  <PersonLine id={assignee} />
                  {perms.delegate && <DelegateButton task={task} />}
                </>
              )}
            </div>
          </FormField>
          {task.status !== "done" && task.status !== "cancelled" && (
            <AbsentNote ids={[...(assignee ? [assignee] : []), ...co]} until={task.deadline} />
          )}
          <FormField label="Соисполнители" htmlFor={null}>
            {perms.boss ? (
              <PeopleField
                value={co}
                onChange={(ids) => setMembers({ co: ids })}
                exclude={assignee ? [assignee] : []}
              />
            ) : co.length ? (
              <div className="flex flex-col gap-1.5">
                {co.map((id) => (
                  <PersonLine key={id} id={id} />
                ))}
              </div>
            ) : (
              <span className="text-sm text-muted-foreground">—</span>
            )}
          </FormField>
          <FormField label="Наблюдатели" htmlFor={null}>
            {perms.boss ? (
              <PeopleField
                value={watchers}
                onChange={(ids) => setMembers({ watchers: ids })}
                exclude={[...(assignee ? [assignee] : []), ...co]}
              />
            ) : watchers.length ? (
              <div className="flex flex-col gap-1.5">
                {watchers.map((id) => (
                  <PersonLine key={id} id={id} />
                ))}
              </div>
            ) : (
              <span className="text-sm text-muted-foreground">—</span>
            )}
          </FormField>
          <WatchButton task={task} me={me} />
        </div>
        <div className={cn(TASK_BLOCK, "space-y-4")}>
          <TaskBlockTitle>Настройки</TaskBlockTitle>
          {perms.edit && (
            <div className="space-y-3">
              <SwitchRow
                title="Требует проверки"
                tip={TIPS.review}
                checked={task.requires_review}
                onCheckedChange={(v) => quiet(updateTask(qc, task, { requires_review: v }))}
              />
              <SwitchRow
                title="Нужен результат"
                tip={TIPS.result}
                checked={task.result_required}
                onCheckedChange={(v) => quiet(updateTask(qc, task, { result_required: v }))}
              />
              <SwitchRow
                title="Срочно"
                checked={task.urgent}
                onCheckedChange={(v) => quiet(updateTask(qc, task, { urgent: v }))}
              />
            </div>
          )}
          {!perms.edit && task.requires_review && (
            <InfoNote>Требует проверки: постановщик примет работу или вернёт.</InfoNote>
          )}
          <Reminders task={task} tz={tz} />
          {perms.member && (
            <FormField label="Уведомления по задаче" tip={TIPS.notify}>
              <Select
                value={task.notify}
                onValueChange={(v) =>
                  quiet(taskAction(qc, "task_set_notify", { p_task: task.id, p_level: v }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Все</SelectItem>
                  <SelectItem value="mine">Только когда нужно моё действие</SelectItem>
                  <SelectItem value="none">Ничего</SelectItem>
                </SelectContent>
              </Select>
            </FormField>
          )}
        </div>
        {perms.edit && !task.parent_id && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={attachParent}>
              <CornerLeftUp className="size-4" /> Сделать подзадачей
            </Button>
          </div>
        )}
        <p className="px-1 text-xs text-muted-foreground">
          {task.recurrence_id ? "Регулярная задача · " : ""}Поставлена{" "}
          {formatDateTime(task.created_at)}
          {task.completed_at ? ` · закрыта ${formatDateTime(task.completed_at)}` : ""}
        </p>
        {onClose && (
          <Button variant="outline" className="w-full lg:hidden" onClick={onClose}>
            Закрыть
          </Button>
        )}
      </aside>

      <AskTextDialog ask={ask} onClose={() => setAsk(null)} />
      {confirmDialog}
    </div>
  );
}

function StageField({ task, canMove }: { task: TaskFull; canMove: boolean }) {
  const qc = useQueryClient();
  const member = task.my_roles.includes("project") || task.my_roles.includes("manager");
  const { data: project } = useQuery({ ...projectQuery(task.project_id ?? ""), enabled: member });
  if (!project) return null;
  const stage = project.stages.find((s) => s.id === task.stage_id) ?? project.stages[0];
  return (
    <FormField label="Стадия проекта" htmlFor={null}>
      {canMove || project.can_manage ? (
        <Select
          value={stage?.id}
          onValueChange={(v) =>
            void taskAction(qc, "task_set_stage", { p_task: task.id, p_stage: v }).catch((e) =>
              toast.error(taskErrorText(e)),
            )
          }
        >
          <SelectTrigger aria-label="Стадия проекта">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {project.stages.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="text-sm">{stage?.title ?? "—"}</span>
      )}
    </FormField>
  );
}

function StatusButtons({
  perms,
  onAction,
  disabled,
}: {
  perms: ReturnType<typeof taskPerms>;
  onAction: (a: StatusAction) => void;
  disabled?: boolean;
}) {
  return (
    <>
      {perms.actions.map((a) => (
        <Button
          key={a.action}
          size="sm"
          variant={a.primary ? "default" : a.danger ? "ghost" : "outline"}
          disabled={disabled}
          className={cn(a.danger && "text-destructive hover:text-destructive")}
          onClick={() => onAction(a.action)}
        >
          {a.label}
        </Button>
      ))}
    </>
  );
}

function DelegateButton({ task }: { task: TaskFull }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-8">
          <ArrowLeftRight className="size-4" /> Передать
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] space-y-2 p-3">
        <p className="text-sm text-muted-foreground">
          Новый исполнитель получит задачу, вы останетесь наблюдателем.
        </p>
        <PeoplePicker
          single
          selected={[]}
          exclude={[assigneeOf(task) ?? ""]}
          onToggle={(uid) => {
            setOpen(false);
            void taskAction(qc, "task_delegate", { p_task: task.id, p_user: uid, p_reason: null })
              .then(() => toast.success("Задача передана"))
              .catch((e) => toast.error(taskErrorText(e)));
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function WatchButton({ task, me }: { task: TaskFull; me: string }) {
  const qc = useQueryClient();
  const watching = task.members.some((m) => m.user_id === me && m.role === "watcher");
  const other = task.members.some((m) => m.user_id === me && m.role !== "watcher");
  if (other) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() =>
        void taskAction(qc, "task_watch", { p_task: task.id, p_on: !watching }).catch((e) =>
          toast.error(taskErrorText(e)),
        )
      }
    >
      {watching ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      {watching ? "Перестать наблюдать" : "Наблюдать"}
    </Button>
  );
}

function Reminders({ task, tz }: { task: TaskFull; tz: string }) {
  const qc = useQueryClient();
  const [value, setValue] = useState("");
  const options = REMINDER_OPTIONS.filter((o) => o.value !== "none");
  const add = (v: string) => {
    setValue("");
    if (!task.deadline) {
      toast.info("Напоминание по сроку — сначала поставьте срок");
      return;
    }
    void taskAction(qc, "task_reminder_set", {
      p_task: task.id,
      p_remind_at: v === "0" ? task.deadline : null,
      p_before_minutes: v === "0" ? null : Number(v),
    }).catch((e) => toast.error(taskErrorText(e)));
  };
  return (
    <FormField label="Напомнить мне" htmlFor={null}>
      <div className="space-y-1.5">
        {task.reminders.map((r) => (
          <div key={r.id} className="flex items-center gap-2 text-sm">
            <Bell
              className={cn(
                "size-4 shrink-0",
                r.sent_at ? "text-muted-foreground" : "text-chat-accent",
              )}
            />
            <span
              className={cn("min-w-0 flex-1", r.sent_at && "text-muted-foreground line-through")}
            >
              {formatMoment(r.remind_at, tz)}
              {r.before_minutes
                ? ` · ${REMINDER_OPTIONS.find((o) => o.value === String(r.before_minutes))?.label.toLowerCase() ?? ""}`
                : ""}
            </span>
            <button
              type="button"
              aria-label="Удалить напоминание"
              className="rounded p-0.5 text-muted-foreground hover:text-destructive"
              onClick={() =>
                void taskAction(qc, "task_reminder_delete", { p_id: r.id }).catch((e) =>
                  toast.error(taskErrorText(e)),
                )
              }
            >
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
        <Select value={value} onValueChange={add}>
          <SelectTrigger aria-label="Добавить напоминание">
            <SelectValue placeholder="+ Добавить напоминание" />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </FormField>
  );
}

function AskTextDialog({ ask, onClose }: { ask: Ask | null; onClose: () => void }) {
  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-md">
        {ask && <AskTextForm key={ask.title} ask={ask} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function AskTextForm({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const [text, setText] = useState(ask.initial ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <DialogForm
      confirmClose={false}
      onSubmit={async () => {
        if (ask.required && !text.trim()) {
          setError("Напишите пару слов");
          return;
        }
        setBusy(true);
        try {
          await ask.run(text.trim());
          onClose();
        } catch {
          // тост уже показан
        } finally {
          setBusy(false);
        }
      }}
    >
      <DialogHeader className="border-b px-4 py-4 sm:px-6">
        <DialogTitle>{ask.title}</DialogTitle>
        <DialogDescription>{ask.description}</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <FormField label={ask.label} required={ask.required} optional={!ask.required} error={error}>
          <Textarea
            autoFocus
            rows={ask.rows ?? 3}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
          />
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          <X className="size-4" /> Отмена
        </Button>
        <Button type="submit" disabled={busy}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          {ask.confirm}
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}
