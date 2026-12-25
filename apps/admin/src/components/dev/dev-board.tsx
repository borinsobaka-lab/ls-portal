/**
 * Доска «Разработки» (решение владельца 2026-12-16): заявки на доработки из
 * «Идея или ошибка» и «Сообщить об ошибке» колонками «Новое → В работе → Проверка → Готово».
 * Переносит суперадминистратор — перетаскиванием карточки (с компьютера) или
 * статусом в окне заявки; фокус-группа смотрит. Логика — lib/dev/board.ts.
 */
import { useState, type DragEvent, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Paperclip, Trash2 } from "lucide-react";
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { InfoNote } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { CountBadge } from "@/components/ui/status-chip";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConfirm } from "@/components/confirm-dialog";
import { BugReportAttachments } from "@/components/bug-report-files";
import { bugReportFilesLabel } from "@/lib/bug-reports/files";
import {
  DEV_STATUSES,
  DEV_STATUS_COLUMN,
  DEV_STATUS_DOT,
  DEV_STATUS_LABEL,
  devColumns,
  devPageLabel,
  isDevStatus,
  moveDevReport,
  type DevReport,
  type DevStatus,
} from "@/lib/dev/board";
import { endBoardDrag, startBoardDrag } from "@/lib/board-drag";
import {
  BOARD_TOUCH_OVER_CLASS,
  useBoardTouchDrag,
  useCoarsePointer,
} from "@/lib/board-touch-drag";
import { useChunkedList } from "@/hooks/use-chunked-list";
import { cn } from "@/lib/utils";

export const DEV_BOARD_KEY = ["portal_bug_reports", "dev-board"] as const;

const when = (iso: string) => format(new Date(iso), "dd.MM.yy HH:mm", { locale: ru });
const author = (r: DevReport) => r.author_name || r.author_email || "Сотрудник";

/** Перенос и удаление: сразу на экране, сбой — назад. */
function useDevActions() {
  const queryClient = useQueryClient();
  const reload = () => queryClient.invalidateQueries({ queryKey: ["portal_bug_reports"] });

  const move = async (id: string, status: DevStatus) => {
    const before = queryClient.getQueryData<DevReport[]>(DEV_BOARD_KEY);
    if (before?.find((r) => r.id === id)?.status === status) return true;
    if (before)
      queryClient.setQueryData<DevReport[]>(
        DEV_BOARD_KEY,
        moveDevReport(before, id, status, new Date().toISOString()),
      );
    const { error } = await supabase.rpc("dev_board_set_status", {
      p_id: id,
      p_status: status,
    });
    if (error) {
      if (before) queryClient.setQueryData(DEV_BOARD_KEY, before);
      toast.error("Не удалось перенести: " + error.message);
      return false;
    }
    void reload();
    return true;
  };

  const remove = async (id: string) => {
    const { error } = await supabase.rpc("portal_bug_report_delete", { p_id: id });
    if (error) {
      toast.error(error.message);
      return false;
    }
    toast.success("Заявка удалена");
    await reload();
    return true;
  };

  return { move, remove };
}

export function DevBoard({
  rows,
  canEdit,
  doneMore,
}: {
  rows: DevReport[];
  canEdit: boolean;
  /** Сделанные сверх загруженных — догрузить, когда «Готово» долистали. */
  doneMore?: { hasMore: boolean; onLoadMore: () => void };
}) {
  const { move, remove } = useDevActions();
  const { confirm, confirmDialog } = useConfirm();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<DevStatus | null>(null);
  const columns = devColumns(rows);
  const selected = rows.find((r) => r.id === selectedId) ?? null;

  const drop = (status: DevStatus) => (e: DragEvent) => {
    e.preventDefault();
    const id = e.dataTransfer.getData("text/plain") || dragId;
    setOver(null);
    setDragId(null);
    if (id) void move(id, status);
  };

  const askRemove = async (r: DevReport) => {
    if (
      !(await confirm({
        title: "Удалить заявку?",
        description: "Заявка и её файлы удалятся без возврата.",
      }))
    )
      return;
    if (await remove(r.id)) setSelectedId(null);
  };

  return (
    <>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {DEV_STATUSES.map((status) => (
          <section
            key={status}
            aria-label={DEV_STATUS_LABEL[status]}
            data-board-drop={status}
            onDragOver={
              canEdit
                ? (e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (over !== status) setOver(status);
                  }
                : undefined
            }
            onDragLeave={canEdit ? () => setOver((s) => (s === status ? null : s)) : undefined}
            onDrop={canEdit ? drop(status) : undefined}
            className={cn(
              "flex min-h-40 flex-col rounded-lg border p-2 transition-shadow",
              DEV_STATUS_COLUMN[status],
              BOARD_TOUCH_OVER_CLASS,
              over === status && "ring-2 ring-brand",
            )}
          >
            <header className="flex items-center gap-2 px-1.5 pt-0.5 pb-2">
              <span className={cn("size-2 shrink-0 rounded-full", DEV_STATUS_DOT[status])} />
              <h3 className="text-sm font-semibold">{DEV_STATUS_LABEL[status]}</h3>
              {status === "new" && columns.new.length > 0 ? (
                <CountBadge count={columns.new.length} className="ml-auto" />
              ) : (
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {columns[status].length}
                  {status === "done" && doneMore?.hasMore ? "+" : ""}
                </span>
              )}
            </header>
            <DevColumnCards
              rows={columns[status]}
              more={status === "done" ? doneMore : undefined}
              empty={canEdit ? "Перетащите сюда заявку" : "Пусто"}
              render={(r) => (
                <DevCard
                  key={r.id}
                  report={r}
                  draggable={canEdit}
                  dragging={dragId === r.id}
                  onDragStart={(e) => {
                    e.dataTransfer.setData("text/plain", r.id);
                    startBoardDrag(e);
                    setDragId(r.id);
                  }}
                  onDragEnd={(e) => {
                    endBoardDrag(e);
                    setDragId(null);
                    setOver(null);
                  }}
                  onOpen={() => setSelectedId(r.id)}
                  onTouchDrop={(to) => {
                    if (isDevStatus(to)) void move(r.id, to);
                  }}
                />
              )}
            />
          </section>
        ))}
      </div>

      <Dialog open={!!selected} onOpenChange={(o) => !o && setSelectedId(null)}>
        <DialogContent
          className={(selected?.attachments?.length ?? 0) > 0 ? "sm:max-w-2xl" : "sm:max-w-lg"}
        >
          {selected && (
            <DevReportDetails
              key={selected.id}
              report={selected}
              canEdit={canEdit}
              onMove={(status) => void move(selected.id, status)}
              onDelete={() => void askRemove(selected)}
              onClose={() => setSelectedId(null)}
            />
          )}
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </>
  );
}

/** Карточки колонки — частями (hooks/use-chunked-list.ts). */
function DevColumnCards({
  rows,
  more,
  empty,
  render,
}: {
  rows: DevReport[];
  more?: { hasMore: boolean; onLoadMore: () => void };
  empty: string;
  render: (r: DevReport) => ReactNode;
}) {
  const chunked = useChunkedList({
    total: rows.length,
    hasMore: more?.hasMore,
    onLoadMore: more?.onLoadMore,
  });
  return (
    <div className="flex flex-col gap-2">
      {rows.length === 0 ? (
        <p className="px-1.5 py-4 text-center text-xs text-muted-foreground">{empty}</p>
      ) : (
        rows.slice(0, chunked.limit).map(render)
      )}
      {chunked.more && (
        <div ref={chunked.sentinelRef}>
          <Skeleton className="h-16 w-full" />
        </div>
      )}
    </div>
  );
}

function DevCard({
  report: r,
  draggable,
  dragging,
  onDragStart,
  onDragEnd,
  onOpen,
  onTouchDrop,
}: {
  report: DevReport;
  draggable: boolean;
  dragging: boolean;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: (e: DragEvent<HTMLElement>) => void;
  onOpen: () => void;
  /** Отпустили пальцем над колонкой (`lib/board-touch-drag.ts`): её статус. */
  onTouchDrop: (status: string) => void;
}) {
  const files = r.attachments?.length ?? 0;
  const coarse = useCoarsePointer();
  const touch = useBoardTouchDrag<HTMLButtonElement>({
    enabled: draggable,
    onDrop: (status) => {
      if (status !== r.status) onTouchDrop(status);
    },
  });
  return (
    <button
      ref={touch.ref}
      type="button"
      // Пальцем — подержать и повести (useBoardTouchDrag), «родное» перетаскивание ему мешало.
      draggable={draggable && !coarse}
      data-board-card={r.id}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={() => {
        if (touch.consumeClick()) return;
        onOpen();
      }}
      onContextMenu={(e) => {
        if (touch.touchBusy()) e.preventDefault();
      }}
      className={cn(
        "relative w-full select-none [-webkit-touch-callout:none] data-[board-dragging]:opacity-40 rounded-md border border-black/5 bg-background p-2.5 text-left shadow-sm dark:border-white/10 dark:bg-card transition-shadow outline-none hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring",
        draggable && "cursor-grab active:cursor-grabbing",
        dragging && "opacity-40",
      )}
    >
      <span className="line-clamp-3 text-sm break-words whitespace-pre-wrap">{r.message}</span>
      <span className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 truncate" title={r.page_path}>
          {devPageLabel(r)}
        </span>
        {files > 0 && (
          <span
            className="inline-flex shrink-0 items-center gap-0.5"
            title={`Вложения: ${bugReportFilesLabel(files)}`}
          >
            <Paperclip className="size-3.5" />
            {files}
          </span>
        )}
      </span>
      <span className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{author(r)}</span>
        <span className="shrink-0 tabular-nums">{when(r.created_at)}</span>
      </span>
    </button>
  );
}

function DevReportDetails({
  report: r,
  canEdit,
  onMove,
  onDelete,
  onClose,
}: {
  report: DevReport;
  canEdit: boolean;
  onMove: (status: DevStatus) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  // Путь своего портала: открыть ту же страницу (без перехода на чужой адрес).
  const ownPath = r.page_path.startsWith("/") && !r.page_path.startsWith("//");
  return (
    <>
      <DialogHeader>
        <DialogTitle>Заявка на доработку</DialogTitle>
        <DialogDescription>
          {author(r)} · {when(r.created_at)}
          {r.author_name && r.author_email && ` · ${r.author_email}`}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="space-y-4">
          {canEdit ? (
            <SegmentedControl<DevStatus>
              aria-label="Статус"
              value={r.status}
              onChange={onMove}
              fullWidth
              options={DEV_STATUSES.map((s) => ({ value: s, label: DEV_STATUS_LABEL[s] }))}
            />
          ) : (
            <p className="flex items-center gap-2 text-sm">
              <span className={cn("size-2 rounded-full", DEV_STATUS_DOT[r.status])} />
              <span className="font-medium">{DEV_STATUS_LABEL[r.status]}</span>
              {r.status_at && <span className="text-muted-foreground">с {when(r.status_at)}</span>}
            </p>
          )}
          <p className="text-sm break-words whitespace-pre-wrap">{r.message}</p>
          <BugReportAttachments files={r.attachments ?? []} />
          <InfoNote>
            <span className="block font-medium text-foreground">{devPageLabel(r)}</span>
            {ownPath ? (
              <Link
                to={r.page_path}
                onClick={onClose}
                className="inline-flex items-center gap-1 break-all underline underline-offset-2"
              >
                {r.page_path}
                <ExternalLink className="size-3.5 shrink-0" />
              </Link>
            ) : (
              <span className="block break-all">{r.page_path}</span>
            )}
          </InfoNote>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <dt>Версия портала</dt>
            <dd>{r.app_version || "—"}</dd>
            <dt>Размер окна</dt>
            <dd>{r.viewport || "—"}</dd>
            <dt>Браузер</dt>
            <dd className="break-words">{r.user_agent || "—"}</dd>
            {r.resolved_at && (
              <>
                <dt>Готово</dt>
                <dd>
                  {when(r.resolved_at)}
                  {r.resolved_by_name && ` · ${r.resolved_by_name}`}
                </dd>
              </>
            )}
          </dl>
        </div>
      </DialogBody>
      {canEdit && (
        <DialogFooter>
          <Button variant="outline" onClick={onDelete}>
            <Trash2 />
            Удалить
          </Button>
        </DialogFooter>
      )}
    </>
  );
}
