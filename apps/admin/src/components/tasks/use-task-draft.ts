/**
 * Состояние полей «задачи впрок» — регулярной и шаблона (`task-draft-fields.tsx`)
 * и сборка `RecurrenceTask` из них.
 */
import { useState } from "react";
import { toast } from "sonner";

import { descriptionDraft, pmToBlocks } from "@/lib/rich-text/blocknote";
import { cleanLists, type DraftList } from "@/lib/tasks/logic";
import type { RecurrenceTask } from "@/lib/tasks/types";

const NONE = "none";

export type TaskDraft = ReturnType<typeof useTaskDraft>;

export function useTaskDraft(t: RecurrenceTask) {
  const [title, setTitle] = useState(t.title ?? "");
  const [project, setProject] = useState(t.project_id || NONE);
  const [assignees, setAssignees] = useState<string[]>(t.assignees ?? []);
  const [taskMode, setTaskMode] = useState<"shared" | "separate">(
    // У новой — «Отдельная каждому»; у прежней с несколькими — как была.
    (t.assignees?.length ?? 0) > 1 ? (t.mode ?? "shared") : "separate",
  );
  const [head, setHead] = useState<string | null>(t.head || null);
  const [coassignees, setCoassignees] = useState<string[]>(t.coassignees ?? []);
  const [watchers, setWatchers] = useState<string[]>(t.watchers ?? []);
  // Описание с оформлением (картинки, списки) уходит как есть, пока текст не трогали.
  const doc = Array.isArray(t.description) && t.description.length ? t.description : null;
  const [descDoc, setDescDoc] = useState<unknown[] | null>(doc);
  const [descEditor, setDescEditor] = useState(() => descriptionDraft(doc));
  const [lists, setLists] = useState<DraftList[]>(t.checklists ?? []);
  const [days, setDays] = useState(
    t.deadline_days === null || t.deadline_days === undefined ? "" : String(t.deadline_days),
  );
  const [deadlineTime, setDeadlineTime] = useState(t.deadline_time ?? "");
  const [urgent, setUrgent] = useState(!!t.urgent);
  const [review, setReview] = useState(!!t.requires_review);
  const [resultRequired, setResultRequired] = useState(!!t.result_required);
  const [tags, setTags] = useState<string[]>(t.tags ?? []);
  const [reminder, setReminder] = useState(
    t.reminder?.before_minutes != null ? String(t.reminder.before_minutes) : "none",
  );
  const [titleError, setTitleError] = useState<string | null>(null);

  /** Обязательное, но пустое — подписи полей; сами поля краснеют. */
  const missing = (): string[] => {
    if (title.trim()) return [];
    setTitleError("Напишите, что сделать");
    return ["Название задачи"];
  };

  /** Задача для записи; чего-то не хватает — подсказка на экране и null. */
  const build = (): RecurrenceTask | null => {
    if (missing().length) return null;
    if (reminder !== "none" && days.trim() === "") {
      toast.info("Напоминание — от срока: сначала задайте срок задачи");
      return null;
    }
    const n = days.trim() === "" ? null : Math.max(0, Math.min(365, Number(days)));
    return {
      title: title.trim(),
      project_id: project === NONE ? null : project,
      description: descDoc ?? pmToBlocks(descEditor),
      assignees,
      head,
      mode: taskMode,
      coassignees,
      watchers,
      checklists: cleanLists(lists),
      urgent,
      requires_review: review,
      result_required: resultRequired,
      tags,
      reminder: reminder === "none" ? null : { before_minutes: Number(reminder) },
      deadline_days: n,
      deadline_time: n === null ? null : deadlineTime || null,
      // Регулярная по шаблону: его люди остаются доступны и после правки.
      ...(t.template_id ? { template_id: t.template_id } : {}),
    };
  };

  return {
    missing,
    build,
    title,
    setTitle,
    project,
    setProject,
    assignees,
    setAssignees,
    head,
    setHead,
    taskMode,
    setTaskMode,
    coassignees,
    setCoassignees,
    watchers,
    setWatchers,
    setDescDoc,
    descEditor,
    setDescEditor,
    lists,
    setLists,
    days,
    setDays,
    deadlineTime,
    setDeadlineTime,
    urgent,
    setUrgent,
    review,
    setReview,
    resultRequired,
    setResultRequired,
    tags,
    setTags,
    reminder,
    setReminder,
    titleError,
    setTitleError,
  };
}
