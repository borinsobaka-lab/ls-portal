/**
 * Комментарии под чек-листом «Что тестировать» (решение владельца
 * 2026-12-25): фокус-группа пишет выводы и переписывается прямо в блоке — и
 * когда он свёрнут. Видны два последних (приходят вместе с чек-листами),
 * «Показать все» — вся переписка по 50. Новые — снизу, под ними поле:
 * Ctrl/Cmd+Enter — отправить. Уведомление о новом — тем, кто здесь уже писал.
 * Схема — db/migrations/2026-12-26_k_dev_test_comments.sql.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import { Loader2, MessageSquare, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { PersonChip } from "@/components/people/person-card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import {
  commentParts,
  DEV_TESTS_KEY,
  devTestErrorText,
  hasHiddenComments,
  type DevTestComment,
  type DevTestPlan,
} from "@/lib/dev/tests";
import { useDevTestComments } from "@/lib/dev/tests-data";
import { cn } from "@/lib/utils";

const MAX_LENGTH = 5000;

const when = (iso: string) => format(new Date(iso), "d MMMM, HH:mm", { locale: ru });

const isSubmitKey = (e: KeyboardEvent) => e.key === "Enter" && (e.metaKey || e.ctrlKey);

export function DevTestComments({
  plan,
  focusId,
}: {
  plan: DevTestPlan;
  /** Комментарий из уведомления (`/dev?plan=…&comment=…`) — показать и подсветить. */
  focusId?: string;
}) {
  const [all, setAll] = useState(false);
  const thread = useDevTestComments(plan.id, all);
  // Пока вся переписка грузится, остаются два последних.
  const items = (all && thread.items) || plan.comments;
  const listRef = useRef<HTMLUListElement>(null);

  // Из уведомления: комментария нет среди последних — раскрыть переписку.
  const focused = useRef<string | null>(null);
  const found = !!focusId && items.some((c) => c.id === focusId);
  useEffect(() => {
    if (!focusId || focused.current === focusId) return;
    if (!found && !all) return setAll(true);
    if (!found && thread.isPending) return;
    focused.current = focusId;
    // Удалён или очень давний — хотя бы к самой переписке.
    const target = document.getElementById(`dev-comment-${focusId}`) ?? listRef.current;
    requestAnimationFrame(() => target?.scrollIntoView({ block: "center" }));
  }, [focusId, found, all, thread.isPending]);

  return (
    <section aria-label={`Комментарии: ${plan.title}`} className="space-y-3 border-t px-4 py-4">
      <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="flex items-center gap-2 text-sm font-semibold">
          <MessageSquare className="size-4 text-muted-foreground" />
          Комментарии
          <span className="font-normal text-muted-foreground tabular-nums">
            {plan.comments_count}
          </span>
        </h4>
        {(all || hasHiddenComments(plan)) && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all && thread.isPending && <Loader2 className="animate-spin" />}
            {all ? "Показать последние" : "Показать все"}
          </Button>
        )}
      </div>

      {all && thread.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          disabled={thread.isFetchingNextPage}
          onClick={() => void thread.fetchNextPage()}
        >
          {thread.isFetchingNextPage && <Loader2 className="animate-spin" />}
          Показать более ранние
        </Button>
      )}

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Пока никто не писал. Поделитесь выводами первыми: что удобно, а что мешает.
        </p>
      ) : (
        <ul ref={listRef} className="space-y-2">
          {items.map((c) => (
            <CommentItem key={c.id} comment={c} lit={c.id === focusId} />
          ))}
        </ul>
      )}

      <Composer plan={plan} />
    </section>
  );
}

function CommentItem({ comment: c, lit }: { comment: DevTestComment; lit: boolean }) {
  const queryClient = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => queryClient.invalidateQueries({ queryKey: DEV_TESTS_KEY });

  const save = async () => {
    if (busy || draft === null) return;
    if (!draft.trim()) return void toast.info("Напишите комментарий");
    setBusy(true);
    try {
      const { error } = await supabase.rpc("dev_test_comment_edit", { p_id: c.id, p_body: draft });
      if (error) return void toast.error(devTestErrorText(error.message));
      await reload();
      setDraft(null);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!(await confirm({ title: "Удалить комментарий?", confirmLabel: "Удалить" }))) return;
    const { error } = await supabase.rpc("dev_test_comment_delete", { p_id: c.id });
    if (error) toast.error(devTestErrorText(error.message));
    void reload();
  };

  return (
    <li
      id={`dev-comment-${c.id}`}
      className={cn(
        "scroll-mt-36 rounded-md border bg-muted/30 px-3 py-2",
        lit && "border-orange-300 bg-orange-50 dark:border-orange-400/30 dark:bg-orange-400/10",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {c.author_id ? (
          <PersonChip userId={c.author_id} size="xs" className="text-sm font-medium" />
        ) : (
          <span className="text-sm font-medium">Бывший сотрудник</span>
        )}
        <span className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">
          {when(c.created_at)}
          {c.edited_at && " · изменён"}
        </span>
        {draft === null && (
          <span className="ml-auto flex shrink-0">
            {c.can_edit && (
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label="Изменить комментарий"
                title="Изменить"
                onClick={() => setDraft(c.body)}
              >
                <Pencil className="size-3.5" />
              </Button>
            )}
            {c.can_delete && (
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label="Удалить комментарий"
                title="Удалить"
                onClick={() => void remove()}
              >
                <Trash2 className="size-3.5" />
              </Button>
            )}
          </span>
        )}
      </div>
      {draft === null ? (
        <p className="mt-1 text-sm break-words whitespace-pre-wrap">
          {commentParts(c.body).map((p, i) =>
            p.href ? (
              <a
                key={i}
                href={p.href}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all underline underline-offset-2"
              >
                {p.text}
              </a>
            ) : (
              p.text
            ),
          )}
        </p>
      ) : (
        <div className="mt-2 space-y-2">
          <Textarea
            autoFocus
            aria-label="Текст комментария"
            maxLength={MAX_LENGTH}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setDraft(null);
              if (isSubmitKey(e)) {
                e.preventDefault();
                void save();
              }
            }}
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              Отмена
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void save()}>
              {busy && <Loader2 className="animate-spin" />}
              Сохранить
            </Button>
          </div>
        </div>
      )}
      {confirmDialog}
    </li>
  );
}

function Composer({ plan }: { plan: DevTestPlan }) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  // Один id на текст: повтор после обрыва связи не задваивает комментарий.
  const clientId = useRef<string | null>(null);

  const send = async () => {
    if (busy || !body.trim()) return;
    setBusy(true);
    clientId.current ??= crypto.randomUUID();
    try {
      const { error } = await supabase.rpc("dev_test_comment_add", {
        p_plan: plan.id,
        p_body: body,
        p_client_id: clientId.current,
      });
      if (error) return void toast.error(devTestErrorText(error.message));
      clientId.current = null;
      setBody("");
      await queryClient.invalidateQueries({ queryKey: DEV_TESTS_KEY });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <Textarea
        className="min-h-16"
        aria-label={`Комментарий к «${plan.title}»`}
        placeholder="Ваши выводы: что удобно, что мешает, чего не хватает"
        maxLength={MAX_LENGTH}
        value={body}
        readOnly={busy}
        onChange={(e) => {
          clientId.current = null;
          setBody(e.target.value);
        }}
        onKeyDown={(e) => {
          if (isSubmitKey(e)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="flex justify-end">
        <Button size="sm" disabled={busy || !body.trim()} onClick={() => void send()}>
          {busy && <Loader2 className="animate-spin" />}
          Отправить
        </Button>
      </div>
    </div>
  );
}
