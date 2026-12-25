/**
 * Карточка задачи (решения владельца 2026-12-18, по образцу его
 * таск-трекера): модальное окно во всю высоту. Сверху — хлебные крошки
 * (проект, родительские задачи) и «⋯» у крестика (поделиться, копировать,
 * шаблон, удалить — решение владельца 2026-12-25); номеров у задач на экране
 * нет. Слева со своей прокруткой — название, свойства строками в две колонки
 * (первым — статус со стрелкой и галочкой; люди, срок, проект, теги), описание,
 * результат, чек-листы, файлы, подзадачи, настройки; справа — комментарии и
 * события задачи одной лентой (task-comments.tsx), всегда на экране. На
 * телефоне «Задача» и «Комментарии» — по очереди, переключателем.
 * Открывается окном поверх списка и досок (`?task=`) и своей страницей
 * `/tasks/<номер>` (номер — только в адресе). Что можно — taskPerms
 * (lib/tasks/logic.ts), последнее слово — у базы. Части — task-card-parts.tsx.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowUp,
  CalendarClock,
  ChevronDown,
  ClipboardList,
  Copy,
  Eye,
  FolderOpen,
  Share,
  Tag,
  Trash2,
  UserPen,
  UserCog,
  UserRound,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { DeadlinePicker } from "@/components/tasks/deadline-picker";
import { TaskCardSkeleton } from "@/components/tasks/task-card-skeleton";
import { TaskChecklists } from "@/components/tasks/task-checklists";
import { TaskComments } from "@/components/tasks/task-comments";
import { TaskFiles } from "@/components/tasks/task-files";
import { TaskOrigin, TaskResult, TaskSubtasks } from "@/components/tasks/task-subtasks";
import { useDeleteTask } from "@/components/tasks/use-delete-task";
import { TaskTagsField } from "@/components/tasks/task-tags";
import { useConfirm } from "@/components/confirm-dialog";
import {
  AbsentNote,
  PeopleField,
  PersonLine,
  ProjectTag,
  PropRow,
  TASK_FIELD,
  TASK_SECTION,
  TaskBlockTitle,
  UrgentMark,
} from "@/components/tasks/task-bits";
import { useAutosave, type AutosaveResult } from "@/components/kb/use-autosave";
import {
  AskTextDialog,
  DelegateButton,
  Reminders,
  StageField,
  StatusField,
  TaskCrumbs,
  WatchButton,
  type Ask,
} from "@/components/tasks/task-card-parts";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { RepeatRow } from "@/components/tasks/repeat-row";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { FormField, InfoNote, SwitchRow } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { ListItemButton } from "@/components/ui/list-item-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WindowMenu } from "@/components/ui/window-button";
import { useIsMobile } from "@/hooks/use-mobile";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { useWindowReady } from "@/hooks/use-window-stage";
import { formatDateTime } from "@/lib/format";
import {
  saveAsTemplate,
  setTaskResult,
  setTaskStatus,
  setTaskTags,
  taskAction,
  taskErrorText,
  updateTask,
  useMyProjects,
  useTaskCard,
  useTaskClock,
  useTaskHistory,
  useWorkCalendar,
  warmTaskCard,
} from "@/lib/tasks/data";
import { useTaskComments } from "@/lib/tasks/comments";
import {
  assigneeOf,
  creatorOf,
  emptyTaskFields,
  formatMoment,
  isOverdue,
  headOf,
  memberIds,
  plural,
  taskPerms,
  type StatusAction,
  type TaskField,
} from "@/lib/tasks/logic";
import { templateFiles, templateFromTask } from "@/lib/tasks/templates";
import type { TaskFull } from "@/lib/tasks/types";
import { openTaskCopy } from "@/lib/tasks/task-window";
import { cn } from "@/lib/utils";

const NONE = "none";

/** «Поделиться»: на телефоне — системное «Поделиться», иначе ссылка в буфер. */
async function shareTask(task: TaskFull) {
  const url = `${window.location.origin}/tasks/${task.number}`;
  if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
    try {
      await navigator.share({ title: task.title, url });
      return;
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast.success("Ссылка на задачу скопирована — отправьте её коллеге");
  } catch {
    toast.error("Не удалось скопировать ссылку");
  }
}

import { KbContent } from "@/components/kb/kb-content";
import { DescriptionField } from "@/components/description-field";
import { descriptionDraft, pmToBlocks } from "@/lib/rich-text/blocknote";
import { hasPendingImages, withoutPendingImages } from "@/lib/rich-text/pending-images";
import { preloadDescriptionEditor } from "@/lib/rich-text/editor-chunk";

const TIPS = {
  review: "Исполнитель не завершит сам — отправит на проверку, постановщик примет или вернёт.",
  result: "Исполнитель не завершит задачу, пока не напишет результат: что сделано, ссылка, цифры.",
  notify:
    "«Только моё» — когда от вас нужно действие (поставили, на проверке, вернули, срок). Своё напоминание приходит всегда.",
};

/**
 * Задача окном поверх списка и досок (`?task=`; решение владельца
 * 2026-12-18 — модальное окно вместо панели справа): с sm — по центру во
 * всю высоту экрана, на телефоне — шторка почти во весь экран.
 */
export function TaskModal({
  number,
  onClose,
  focusComment,
}: {
  number: number | undefined;
  onClose: () => void;
  /** Комментарий, к которому прокрутить (ссылка из уведомления). */
  focusComment?: string;
}) {
  // Окно закрывается с содержимым, а не пустым: пока оно уезжает, на экране
  // последняя карточка — тем же элементом, поэтому она не перерисовывается.
  const card = useRef<ReactNode>(null);
  if (number)
    card.current = (
      <TaskCard
        key={`${number}:${focusComment ?? ""}`}
        number={number}
        onClose={onClose}
        focusComment={focusComment}
      />
    );
  return (
    <Dialog open={!!number} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        // Фокус — не на первый контрол шапки (с обводкой фокуса).
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="h-[94dvh] max-h-[94dvh] gap-0 p-0 sm:h-[90dvh] sm:max-h-[90dvh] sm:max-w-6xl"
      >
        <DialogTitle className="sr-only">Задача</DialogTitle>
        <DialogDescription className="sr-only">Карточка задачи</DialogDescription>
        {card.current}
      </DialogContent>
    </Dialog>
  );
}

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
  // Сначала выезжает окно с болванкой, карточка встаёт следом: построенная
  // вместе с окном, она на телефоне держала бы его первый кадр. Комментарии
  // и события за это время уже грузятся.
  const ready = useWindowReady();
  if (isPending || (task && !ready))
    return (
      <>
        {task && <TaskFeedWarmup taskId={task.id} />}
        <TaskCardSkeleton />
      </>
    );
  if (error || !task)
    return (
      <div className="space-y-3 p-6 text-center">
        <p className="font-medium">Задача не найдена</p>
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

/** Загрузить комментарии и события, пока их лента ещё не на экране. */
function TaskFeedWarmup({ taskId }: { taskId: string }) {
  useTaskComments(taskId);
  useTaskHistory(taskId);
  return null;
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
  // Телефон: задача или комментарии (по ссылке на комментарий — сразу они).
  const [pane, setPane] = useState<"task" | "comments">(focusComment ? "comments" : "task");
  // На телефоне лента строится, когда её открыли (дальше остаётся: в поле
  // может быть начатый комментарий), до этого — только загружается.
  const phone = useIsMobile();
  const [feedUsed, setFeedUsed] = useState(!phone || pane === "comments");
  if (!feedUsed && (!phone || pane === "comments")) setFeedUsed(true);
  const [editTitle, setEditTitle] = useState<string | null>(null);
  const [editDesc, setEditDesc] = useState(false);
  // Закреплённая строка с названием — пока блок названия не виден в
  // прокрутке левой колонки.
  const scrollRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLElement>(null);
  const [titleHidden, setTitleHidden] = useState(false);
  useEffect(() => {
    const root = scrollRef.current;
    const el = titleRef.current;
    if (!root || !el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setTitleHidden(!e.isIntersecting), {
      root,
      threshold: 0,
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  // Пока статус меняется, список не открывается второй раз.
  const [statusLock, setStatusLock] = useState(false);
  const { confirm, confirmDialog } = useConfirm();
  const navigate = useNavigate();
  const deleteWithConfirm = useDeleteTask(confirm);
  const [deleting, setDeleting] = useState(false);
  const remove = async () => {
    setDeleting(true);
    const gone = await deleteWithConfirm(task);
    setDeleting(false);
    if (!gone) return;
    // Окно — закрыть, своя страница задачи — к списку.
    if (onClose) onClose();
    else void navigate({ to: "/tasks", replace: true });
  };
  const projects = useMyProjects();
  const assignee = assigneeOf(task);
  const creator = creatorOf(task);
  const head = headOf(task);
  const lead = head ? [head] : [];
  const co = memberIds(task, "coassignee");
  const watchers = memberIds(task, "watcher");
  const late = isOverdue(task);
  // Пустые поля свёрнуты под «Показать больше» (решение владельца 2026-12-25).
  // Очищенное сейчас поле остаётся на месте до «Показать меньше» — иначе оно
  // исчезло бы вместе с открытым списком; заполненное показывается сразу.
  const empty = emptyTaskFields(task, perms.boss);
  const [folded, setFolded] = useState(empty);
  if (folded.some((f) => !empty.includes(f))) setFolded(folded.filter((f) => empty.includes(f)));
  const shown = (f: TaskField) => !folded.includes(f);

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
    if (action === "return" && task.status === "review") {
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
            .map((s) => `«${s.title}»`)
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
  // Последнее описание из редактора: картинка в нём может ещё грузиться.
  const descLatest = useRef<unknown[] | null>(null);
  const openDesc = () => {
    setBaseline(task.description ?? []);
    descLatest.current = null;
    setEditDesc(true);
  };
  const closeDesc = () => {
    // Загрузку картинки допишет в описание открытый редактор — не закрываем.
    if (hasPendingImages(descLatest.current)) {
      toast.info("Картинка ещё загружается — подождите пару секунд");
      return;
    }
    void flush();
    setEditDesc(false);
  };

  const commentsLabel = `Комментарии${task.comments_count ? ` · ${task.comments_count}` : ""}`;

  return (
    <div className="@container/card flex h-full min-h-0 flex-col">
      {/* Комментарии справа — когда карточке хватает ширины (на странице рядом
          ещё меню), иначе вкладкой: `@4xl/card`. */}
      {/* ---- Шапка: хлебные крошки, «Срочно», «Просрочена», «⋯» с действиями ---- */}
      <header
        className={cn(
          "flex shrink-0 items-center gap-x-3 border-b py-3 pl-4 max-md:gap-x-2.5 max-sm:py-2 sm:pl-6",
          // Справа в окне — крестик.
          onClose ? "pr-13" : "pr-4 sm:pr-6",
        )}
      >
        <TaskCrumbs task={task} />
        {task.urgent && <UrgentMark className="shrink-0" />}
        {late && <span className="shrink-0 text-sm font-medium text-destructive">Просрочена</span>}
        <WindowMenu label="Действия с задачей" className="ml-auto">
          <ListItemButton
            title="Ссылка на задачу — отправить коллеге"
            onClick={() => void shareTask(task)}
          >
            <Share className="text-muted-foreground" />
            Поделиться
          </ListItemButton>
          <ListItemButton
            title="Новая задача с теми же полями и файлами, без комментариев — проверите и поставите"
            onClick={() => openTaskCopy(task)}
          >
            <Copy className="text-muted-foreground" />
            Копировать задачу
          </ListItemButton>
          <ListItemButton
            title="Личный шаблон: люди, чек-листы, описание, файлы, теги и настройки — без срока"
            onClick={() =>
              quiet(
                saveAsTemplate(qc, {
                  ...templateFromTask(task),
                  files: templateFiles(task),
                }).then(() => {
                  toast.success("Шаблон сохранён — он в «Задачи» → «Шаблоны»");
                }),
              )
            }
          >
            <ClipboardList className="text-muted-foreground" />
            Сохранить как шаблон
          </ListItemButton>
          {/* Удаляет только постановщик (решение владельца 2026-12-25). */}
          {task.can_delete && (
            <ListItemButton
              className="text-destructive hover:text-destructive"
              title="Удалить задачу навсегда"
              disabled={deleting}
              onClick={() => void remove()}
            >
              <Trash2 />
              Удалить
            </ListItemButton>
          )}
        </WindowMenu>
      </header>

      {/* Телефон: задача и комментарии — по очереди, во весь экран. */}
      <div className="shrink-0 border-b px-4 py-2 @4xl/card:hidden">
        <SegmentedControl
          value={pane}
          onChange={setPane}
          fullWidth
          aria-label="Что показать"
          options={[
            { value: "task", label: "Задача" },
            { value: "comments", label: commentsLabel },
          ]}
        />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] @4xl/card:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]">
        {/* ---- Слева: содержимое задачи, своя прокрутка ---- */}
        <div
          ref={scrollRef}
          className={cn(
            "min-h-0 overflow-y-auto px-4 pt-2 pb-5 max-md:pb-4 sm:px-6",
            pane !== "task" && "@max-4xl/card:hidden",
          )}
        >
          {/* Название прокрутилось вверх — компактная закреплённая строка с
              ним; нажатие возвращает к началу задачи (решение владельца
              2026-12-18). */}
          {/* -top-2 — вровень с краем колонки: иначе строка липнет под её
              отступом pt-2 и над ней видна щель с текстом. */}
          <div className="sticky -top-2 z-20 h-0">
            <button
              type="button"
              tabIndex={titleHidden ? 0 : -1}
              aria-hidden={!titleHidden}
              title="Наверх"
              onClick={() => scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
              className={cn(
                "absolute inset-x-0 top-0 -mx-4 flex items-center gap-2 border-b bg-background/95 px-4 py-2 text-left shadow-sm backdrop-blur transition-[opacity,transform] duration-150 sm:-mx-6 sm:px-6",
                titleHidden
                  ? "translate-y-0 opacity-100"
                  : "pointer-events-none -translate-y-1 opacity-0",
              )}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{task.title}</span>
              <ArrowUp className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </div>
          <div className="divide-y">
            {/* Отступы у названия меньше, чем у разделов (решение владельца 2026-12-25). */}
            <section ref={titleRef} className="space-y-1 pb-2">
              {editTitle !== null ? (
                <Input
                  autoFocus
                  value={editTitle}
                  maxLength={300}
                  aria-label="Название задачи"
                  className="-mx-2 h-auto w-[calc(100%+1rem)] px-2 py-1 text-xl font-semibold"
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
            </section>

            {/* Свойства — строками «значок, подпись — значение» в две колонки
                (решение владельца 2026-12-18, компактно, по образцу ClickUp). */}
            <section className={cn(TASK_SECTION, "@container space-y-2")}>
              <div className="grid gap-x-8 @xl:grid-cols-2">
                <div className="min-w-0">
                  <StatusField task={task} perms={perms} onAction={status} disabled={statusLock} />
                  <PropRow icon={UserPen} label="Постановщик">
                    <PersonLine id={creator} />
                  </PropRow>
                  <PropRow icon={UserRound} label="Исполнитель">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      {perms.boss ? (
                        <PeopleField
                          single
                          reach="task"
                          title="Исполнитель"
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
                  </PropRow>
                  {(perms.boss || head) && shown("head") && (
                    <PropRow icon={UserCog} label="Руководитель задачи">
                      {perms.boss ? (
                        <PeopleField
                          single
                          reach="task"
                          title="Руководитель задачи"
                          value={lead}
                          onChange={(ids) =>
                            quiet(
                              taskAction(qc, "task_set_head", {
                                p_task: task.id,
                                p_user: ids[0] ?? null,
                              }),
                            )
                          }
                          exclude={assignee ? [assignee] : []}
                        />
                      ) : (
                        <PersonLine id={head} />
                      )}
                    </PropRow>
                  )}
                  {shown("coassignees") && (
                    <PropRow icon={Users} label="Соисполнители">
                      {perms.boss ? (
                        <PeopleField
                          reach="task"
                          title="Соисполнители"
                          value={co}
                          onChange={(ids) => setMembers({ co: ids })}
                          exclude={[...(assignee ? [assignee] : []), ...lead]}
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
                    </PropRow>
                  )}
                  {shown("watchers") && (
                    <PropRow icon={Eye} label="Наблюдатели">
                      {perms.boss ? (
                        <PeopleField
                          reach="watch"
                          title="Наблюдатели"
                          value={watchers}
                          onChange={(ids) => setMembers({ watchers: ids })}
                          exclude={[...(assignee ? [assignee] : []), ...lead, ...co]}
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
                    </PropRow>
                  )}
                </div>
                <div className="min-w-0">
                  {shown("deadline") && (
                    <PropRow icon={CalendarClock} label="Срок">
                      <DeadlinePicker
                        id="task-card-deadline"
                        value={task.deadline}
                        onChange={changeDeadline}
                        tz={tz}
                        workdayEnd={workdayEnd}
                        calendar={calendar}
                        allowClear={perms.boss}
                        disabled={!perms.deadline}
                        fieldSize="sm"
                        className={cn(late && "border-destructive text-destructive")}
                      />
                    </PropRow>
                  )}
                  {shown("project") && (
                    <PropRow icon={FolderOpen} label="Проект">
                      {perms.edit ? (
                        <Select
                          value={task.project_id ?? NONE}
                          onValueChange={(v) =>
                            quiet(updateTask(qc, task, { project_id: v === NONE ? null : v }))
                          }
                        >
                          <SelectTrigger aria-label="Проект" fieldSize="sm">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE}>Без проекта</SelectItem>
                            {task.project && !projects.some((p) => p.id === task.project_id) && (
                              <SelectItem value={task.project.id}>
                                <ProjectTag project={task.project} />
                              </SelectItem>
                            )}
                            {projects.map((p) => (
                              <SelectItem key={p.id} value={p.id}>
                                <ProjectTag project={p} />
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
                    </PropRow>
                  )}
                  {task.project_id && <StageField task={task} canMove={perms.worker} />}
                  {shown("tags") && (
                    <PropRow icon={Tag} label="Теги">
                      <TaskTagsField
                        value={task.tags.map((t) => t.id)}
                        disabled={!perms.worker}
                        onChange={(ids) => quiet(setTaskTags(qc, task, ids))}
                      />
                    </PropRow>
                  )}
                  {shown("repeat") && <RepeatRow task={task} />}
                </div>
              </div>
              {(folded.length > 0 || empty.length > 0) && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="-ml-2 px-2 text-muted-foreground"
                  aria-expanded={folded.length === 0}
                  onClick={() => setFolded(folded.length > 0 ? [] : empty)}
                >
                  <ChevronDown className={cn("size-4", folded.length === 0 && "rotate-180")} />
                  {folded.length > 0 ? "Показать больше" : "Показать меньше"}
                </Button>
              )}
              {task.status !== "done" && task.status !== "cancelled" && (
                <AbsentNote ids={[...(assignee ? [assignee] : []), ...co]} until={task.deadline} />
              )}
              <WatchButton task={task} me={me} />
            </section>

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
                    onDocChange={(doc) => {
                      const blocks = pmToBlocks(doc) ?? [];
                      descLatest.current = blocks;
                      // Картинка, что ещё грузится, запишется, когда загрузится.
                      schedule(withoutPendingImages(blocks));
                    }}
                    images={{ folder: `tasks/${task.id}` }}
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

            <section className={cn(TASK_SECTION, "@container space-y-4")}>
              <TaskBlockTitle>Настройки</TaskBlockTitle>
              <div className="grid gap-x-8 gap-y-5 @xl:grid-cols-2">
                <div className="min-w-0 space-y-3">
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
                </div>
                <div className="min-w-0 space-y-4">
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
              </div>
            </section>
          </div>
          <p className="pt-5 text-xs text-muted-foreground">
            {task.recurrence_id ? "Регулярная задача · " : ""}Поставлена{" "}
            {formatDateTime(task.created_at)}
            {task.completed_at ? ` · закрыта ${formatDateTime(task.completed_at)}` : ""}
          </p>
        </div>

        {/* ---- Справа: комментарии и события — всегда на экране ---- */}
        <aside
          className={cn(
            "flex min-h-0 flex-col bg-muted/40 @4xl/card:border-l",
            pane !== "comments" && "@max-4xl/card:hidden",
          )}
        >
          {feedUsed ? (
            <TaskComments task={task} me={me} tz={tz} focusId={focusComment} />
          ) : (
            <TaskFeedWarmup taskId={task.id} />
          )}
        </aside>
      </div>

      <AskTextDialog ask={ask} onClose={() => setAsk(null)} />
      {confirmDialog}
    </div>
  );
}
