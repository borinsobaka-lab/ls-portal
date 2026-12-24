/**
 * «Сменить автора» статьи (решение владельца 2026-10-28) — редакторам базы.
 * Список — люди портала (`kb_mention_candidates`, тот же запрос, что у
 * упоминаний «@»), сначала с доступом к базе. Выбранный автор пишется в
 * `kb_nodes.author_id` и не меняется при следующих публикациях; «Автор —
 * кто опубликовал» возвращает прежнее правило.
 */
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, RotateCcw } from "lucide-react";

import { PeoplePicker } from "@/components/people/people-picker";
import { useKbActions } from "@/components/kb/use-kb-actions";
import { ListItemButton } from "@/components/ui/list-item-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { supabase } from "@/integrations/supabase/client";
import type { PersonShort } from "@/lib/people";

type Candidate = PersonShort & { has_access: boolean };

export function KbAuthorPicker({
  baseId,
  nodeId,
  authorId,
}: {
  baseId: string;
  nodeId: string;
  /** Выбранный редактором автор; null — автор тот, кто опубликовал. */
  authorId: string | null;
}) {
  const qc = useQueryClient();
  const actions = useKbActions(baseId);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const { data: people, isLoading } = useQuery({
    queryKey: ["kb_mention_candidates", baseId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("kb_mention_candidates", { p_base: baseId });
      if (error) throw new Error(error.message);
      return (data ?? []) as Candidate[];
    },
    enabled: open,
    staleTime: 5 * 60_000,
    meta: { errorMessage: "Не удалось загрузить сотрудников" },
  });

  const save = async (next: string | null) => {
    if (next === authorId) {
      setOpen(false);
      return;
    }
    setSaving(true);
    try {
      const ok = await actions.update(nodeId, { author_id: next });
      if (ok) {
        // Имя и аватарку нового автора отдаёт kb_authors.
        await qc.invalidateQueries({ queryKey: ["kb_authors", baseId] });
        setOpen(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const candidates = useMemo(
    () =>
      [...(people ?? [])]
        .sort((a, b) => Number(b.has_access) - Number(a.has_access))
        .map((p) => ({
          user_id: p.user_id,
          full_name: p.full_name || "Без имени",
          avatar_url: p.avatar_url,
          subtitle: p.position_name,
          group: p.has_access ? "С доступом к базе" : "Без доступа к этой базе",
        })),
    [people],
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title="Сменить автора"
          aria-label="Сменить автора"
          className="tap-area relative inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Pencil className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(24rem,calc(100vw-2rem))] p-3" align="start">
        <PeoplePicker
          single
          people={candidates}
          loading={isLoading}
          selected={authorId ? [authorId] : []}
          onToggle={(id) => !saving && void save(id)}
          before={
            authorId && (
              <ListItemButton disabled={saving} onClick={() => void save(null)}>
                <RotateCcw /> Автор — кто опубликовал
              </ListItemButton>
            )
          }
        />
      </PopoverContent>
    </Popover>
  );
}
