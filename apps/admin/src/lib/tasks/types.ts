/** Задачи портала — то, что отдают RPC `task_*` (db/migrations/2026-11-08_zz_tasks.sql). */

import type { ReachTarget } from "@/lib/people-reach";
import type { UploadedFile } from "@/lib/resumable-upload";

export type TaskStatus = "new" | "in_progress" | "review" | "done" | "deferred" | "cancelled";
/** head — «Руководитель задачи» (решение владельца 2026-12-24): права постановщика. */
export type MemberRole = "creator" | "head" | "assignee" | "coassignee" | "watcher";
/**
 * manager — руководитель участника, владелец или модератор проекта задачи,
 * «Администратор задач»: правит как постановщик; project — участник проекта
 * задачи: видит её; parent — постановщик или исполнитель родительской задачи:
 * видит подзадачу.
 */
export type TaskRole = MemberRole | "manager" | "project" | "parent";
export type TaskNotify = "all" | "mine" | "none";
export type DeadlineRule = "free" | "reason" | "forbid";

export type TaskMember = { user_id: string; role: MemberRole };

export type TaskRow = {
  id: string;
  number: number;
  title: string;
  status: TaskStatus;
  urgent: boolean;
  deadline: string | null;
  requires_review: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  batch_id: string | null;
  project_id: string | null;
  stage_id: string | null;
  recurrence_id: string | null;
  project: ProjectBrief | null;
  members: TaskMember[];
  my_roles: TaskRole[];
  notify: TaskNotify;
  unseen: boolean;
  check_total: number;
  check_done: number;
  files_count: number;
  /** Комментариев (без удалённых). */
  comments_count?: number;
  /** Чужих комментариев после того, как я последний раз открыл задачу. */
  comments_new?: number;
  /** Есть описание — значок на карточке доски. */
  has_description?: boolean;
  batch?: { total: number; done: number; cancelled: number; overdue: number };
  /** Подзадача: родительская задача. */
  parent_id: string | null;
  parent_number: number | null;
  subtasks_total: number;
  subtasks_done: number;
  /** «Нужен результат» — завершить только с результатом. */
  result_required: boolean;
  has_result: boolean;
  /** Теги задачи (общие для портала). */
  tags: TaskTag[];
};

export type TaskTag = { id: string; name: string; color: string | null };
export type TaskTagInfo = TaskTag & { count: number; can_edit: boolean };

/** Подзадача и родительская задача в карточке. */
export type TaskBrief = {
  id: string;
  number: number;
  title: string;
  status: TaskStatus;
  deadline: string | null;
  urgent: boolean;
  assignee_id: string | null;
};

/** Звено хлебных крошек карточки: родительская задача; hidden — человек её не видит. */
export type TaskAncestor =
  | { id: string; number: number; title: string; project: ProjectBrief | null }
  | { hidden: true };

export type ChecklistItem = {
  id: string;
  text: string;
  assignee_id: string | null;
  done_at: string | null;
  done_by: string | null;
};

export type Checklist = { id: string; title: string; items: ChecklistItem[] };

export type TaskFile = {
  id: string;
  path: string;
  name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  /** Миниатюра картинки для плитки (путь в бакете); у старых файлов её нет. */
  thumb?: string | null;
  uploaded_by: string | null;
  created_at: string;
};

export type TaskReminder = {
  id: string;
  remind_at: string;
  before_minutes: number | null;
  sent_at: string | null;
};

export type TaskFull = TaskRow & {
  description: unknown[] | null;
  deadline_rule: DeadlineRule;
  /** Удаляет только постановщик (решение владельца 2026-12-25). */
  can_delete: boolean;
  checklists: Checklist[];
  files: TaskFile[];
  reminders: TaskReminder[];
  result: { text: string; by: string | null; at: string } | null;
  /** Родительская; hidden — человек её не видит (только номер). */
  parent: TaskBrief | { number: number; hidden: true } | null;
  /** Все родительские — от самой верхней до ближайшей (хлебные крошки). */
  ancestors?: TaskAncestor[];
  subtasks: TaskBrief[];
  /** Задача из сообщения — участнику того чата. */
  source: { chat_id: string; seq: number } | null;
};

export type TaskEvent = {
  id: number;
  actor_id: string | null;
  kind: string;
  data: Record<string, unknown>;
  reason: string | null;
  created_at: string;
};

export type TaskCounters = {
  overdue: number;
  /** Ждут моей проверки: я постановщик или руководитель задачи. */
  review: number;
  /** Из них — поставленные мной («Поручил») и где я руководитель («Руковожу»). */
  review_own?: number;
  review_lead?: number;
  unseen: number;
  badge: number;
  /** Открытые задачи с моим невыполненным пунктом чек-листа — «Пункты на мне». */
  checklist?: number;
  /** Руководитель или заместитель подразделения — пункт «Подчинённые». */
  leader?: boolean;
};

/** Порядок списка; title … status — столбцы таблицы (`task_list`). */
export type TaskSort =
  | "deadline"
  | "urgent"
  | "created"
  | "title"
  | "assignee"
  | "creator"
  | "status";

/** Группировка списка и дорожки досок. */
export type TaskGroupBy = "project" | "assignee" | "status" | "deadline";

/** Вкладки «Мои задачи» (роль в задаче). */
export type RoleTab = "do" | "help" | "assigned" | "lead" | "watch" | "all";

/** Фильтры списка — в адресе и в сохранённых фильтрах. */
export type TaskFilters = {
  role?: RoleTab;
  status?: TaskStatus[];
  deadline?: "overdue" | "today" | "week" | "none" | "range";
  dfrom?: string;
  dto?: string;
  creator?: string;
  assignee?: string;
  cfrom?: string;
  cto?: string;
  q?: string;
  done?: boolean;
  mine?: boolean;
  all?: boolean;
  /** Задачи проекта (его участникам). */
  project?: string;
  /** Задачи людей моих подразделений («Подчинённые»). */
  team?: boolean;
  /** Порядок: по сроку (по умолчанию), срочные первыми, новые первыми, по столбцу. */
  sort?: TaskSort;
  /** Столбец — по убыванию; нет — по возрастанию. */
  dir?: "desc";
  /** Задачи с этим тегом. */
  tag?: string;
  /** Только срочные (доска «Моего плана», считает браузер). */
  urgent?: boolean;
  /** Задачи, где этот человек — соисполнитель (доска «Моего плана»). */
  coassignee?: string;
  /** Группировка списка (вид, в базу не уходит). */
  group?: TaskGroupBy;
  /** Вместе с открытыми — завершённые за последние N дней (канбан проекта). */
  doneDays?: number;
  /** Завершённые за период (переход из отчёта руководителя). */
  zfrom?: string;
  zto?: string;
};

// ---- Проекты (веха 4) ----------------------------------------------------------

export type ProjectBrief = {
  id: string;
  title: string;
  color: string | null;
  /** Ключ `lib/mark-icons.ts`, null — «Папка». */
  icon: string | null;
};
export type ProjectRole = "owner" | "moderator" | "member";

export type Project = ProjectBrief & {
  description: string | null;
  visibility: "closed" | "open";
  deadline_rule: DeadlineRule;
  requires_review: boolean;
  unit_id: string | null;
  unit_scope: "all" | "heads";
  with_subunits: boolean;
  chat_id: string | null;
  archived_at: string | null;
  created_at: string;
  my_role: ProjectRole | null;
  can_manage: boolean;
  member_count: number;
  open_count: number;
  overdue_count: number;
};

export type ProjectFull = Project & {
  members: { user_id: string; role: ProjectRole; source: "manual" | "unit" }[];
  stages: {
    id: string;
    title: string;
    sort_mode?: "deadline" | "created";
    /** Ключ палитры; у «Входящих» и «Готово» цвет постоянный. */
    color?: string | null;
  }[];
};

/** Поля задачи, которую ставит регулярная. */
export type RecurrenceTask = {
  title: string;
  description?: unknown[] | null;
  project_id?: string | null;
  assignees?: string[];
  /** Руководитель задачи. */
  head?: string | null;
  mode?: "shared" | "separate";
  coassignees?: string[];
  watchers?: string[];
  checklists?: { title: string; items: { text: string; assignee_id?: string | null }[] }[];
  urgent?: boolean;
  requires_review?: boolean;
  result_required?: boolean;
  /** id тегов (task_tags) — ставит task_recurrence_run. */
  tags?: string[];
  /** Напоминание постановщику: за N минут до срока (0 — в момент срока). */
  reminder?: { before_minutes: number } | null;
  /** Срок — через N рабочих дней от постановки (null — без срока). */
  deadline_days?: number | null;
  deadline_time?: string | null;
  /** Файлы шаблона (бакет task-files): у задачи по нему — те же, без копий. */
  files?: UploadedFile[];
  /** Шаблон, по которому ставят регулярную: его люди доступны и дальше. */
  template_id?: string | null;
};

/** Поля, которые шаблон может сделать обязательными; порядок — как в форме. */
export type TemplateField =
  | "assignee"
  | "head"
  | "coassignees"
  | "watchers"
  | "deadline"
  | "project"
  | "tags"
  | "description"
  | "checklists"
  | "files";

/** Шаблон задачи (task_templates_list). */
export type TaskTemplate = {
  id: string;
  name: string;
  /** Только себе / участникам проекта / выбранным отделам, ролям, людям / всем. */
  scope: "personal" | "project" | "custom" | "shared";
  project_id: string | null;
  project: ProjectBrief | null;
  owner_id: string | null;
  created_by: string | null;
  /** Проект, в который ставится задача (и тем, кого в нём нет). */
  task_project: ProjectBrief | null;
  /** Что это за шаблон и как заполнять (Markdown) — не описание задачи. */
  description: string | null;
  required: TemplateField[];
  /** Кому открыт (`custom`). */
  targets: ReachTarget[];
  /** Открыт мне; нет — вижу его только потому, что веду шаблоны. */
  available: boolean;
  task: RecurrenceTask;
  updated_at: string;
  /** Кто последним сохранил; null — неизвестно (правка до 2026-12-25). */
  updated_by: string | null;
  /** Вид в списке: ключи иконки и цвета (`templateLook`); null — подберёт портал. */
  icon: string | null;
  color: string | null;
  can_edit: boolean;
};

export type RecurrenceRule =
  | { freq: "daily" }
  | { freq: "workdays" }
  | { freq: "weekly"; weekdays: number[] }
  /** `monthdays` — с 2026-12-18; `monthday` — у старых правил (одно число). */
  | { freq: "monthly"; monthdays?: number[]; monthday?: number }
  | { freq: "after_close"; after_days: number };

export type Recurrence = {
  id: string;
  /** Кто ставит задачи; `mine = false` — поставил другой, я участник. */
  owner_id: string;
  mine: boolean;
  my_role: "head" | "assignee" | "coassignee" | "watcher" | null;
  task: RecurrenceTask;
  title: string;
  project: ProjectBrief | null;
  rule: RecurrenceRule;
  at_time: string;
  tz: string;
  mode: "wait" | "skip";
  active: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
  last_error: string | null;
  last_task: { number: number; status: TaskStatus } | null;
};

export type SavedFilter = { id: string; name: string; params: TaskFilters; sort_order: number };

/** «Мой план» — личная доска (task_plan_get). */
export type PlanColumn = {
  id: string;
  title: string;
  /** Цвет этапа — ключ палитры, lib/palette.ts; null — без цвета. */
  color?: string | null;
};
export type PlanCard = {
  /** null — «Входящие» (у завершённой — всегда null: она в «Готово»). */
  column_id: string | null;
  sort_order: number;
  /** Добавлена в план вручную (не по роли исполнителя / соисполнителя). */
  added: boolean;
  /** Постановщик вернул на доработку (последняя смена статуса): комментарий и когда. */
  returned?: { comment: string | null; at: string } | null;
  task: TaskRow;
};
export type TaskPlan = {
  columns: PlanColumn[];
  cards: PlanCard[];
  /** Цвет постоянных этапов: inbox — «Входящие», done — «Готово». */
  fixed_colors?: Partial<Record<"inbox" | "done", string>>;
};
