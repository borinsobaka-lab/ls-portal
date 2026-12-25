/**
 * «Мой аккаунт» — по нажатию на свою аватарку (рейка, шапка и меню телефона;
 * решение владельца 2026-12-24): аватарка с заменой, сведения о себе (как в
 * карточке сотрудника), «ИИ-агенты» (кому можно их подключать — MCP.md),
 * настройки уведомлений и выход. ФИО, должность и почту меняет администратор
 * в «Пользователях и ролях».
 */
import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Bot, ChevronRight, ImagePlus, Loader2, LogOut, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { StaffAvatar } from "@/components/employee-photo";
import { PersonDetails } from "@/components/people/person-card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useAccountSignOut } from "@/hooks/use-account-sign-out";
import { staffProfileQuery, useStaffProfile } from "@/hooks/use-staff-profile";
import { updatePortalUserAccount } from "@/lib/access.functions";
import { USER_TYPE_LABEL } from "@/lib/access/logic";
import { mcpStatusQuery } from "@/lib/mcp/data";
import { NOTIFICATIONS_SETTINGS_URL } from "@/lib/nav-sections";
import { usePersonCard } from "@/lib/people";
import { squareImage, uploadToStorage } from "@/lib/storage";

export default function AccountDialog({ onClose }: { onClose: () => void }) {
  const { data: profile } = useStaffProfile();
  const { data: card, isLoading } = usePersonCard(profile?.id ?? null);
  const { signOut } = useAccountSignOut();
  const [leaving, setLeaving] = useState(false);
  const { data: mcp } = useQuery(mcpStatusQuery);
  const name = profile?.displayName || "Сотрудник";
  const sub = [card?.position_name, card?.user_type ? USER_TYPE_LABEL[card.user_type] : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0 sm:max-w-md">
        <DialogDescription className="sr-only">Мой аккаунт</DialogDescription>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex flex-col items-center gap-3 border-b bg-muted/40 px-6 pt-8 pb-5 text-center">
            <AvatarEditor userId={profile?.id} value={profile?.avatarUrl ?? null} name={name} />
            <div className="min-w-0">
              <DialogTitle className="text-lg font-semibold break-words">{name}</DialogTitle>
              {sub && <p className="mt-0.5 text-sm text-muted-foreground">{sub}</p>}
            </div>
          </div>
          {card ? (
            <PersonDetails card={card} />
          ) : (
            isLoading && (
              <div className="space-y-3 px-6 py-5">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-20 w-full" />
              </div>
            )
          )}
          {mcp?.allowed && (
            <div className="border-t px-6 py-3">
              <Link
                to="/agent-connections"
                search={{ tab: "mine" }}
                onClick={onClose}
                className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-2 text-sm hover:bg-muted"
              >
                <Bot className="size-5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">ИИ-агенты</span>
                  <span className="block text-muted-foreground">
                    {mcp.connections > 0
                      ? `Подключено: ${mcp.connections}`
                      : "Подключить своего ИИ-агента к порталу"}
                  </span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </div>
          )}
        </div>
        <DialogFooter className="gap-2 border-t px-4 py-3 sm:justify-between sm:px-6">
          <Button variant="outline" asChild>
            <Link to={NOTIFICATIONS_SETTINGS_URL} onClick={onClose}>
              <Bell className="size-4" /> Настройки уведомлений
            </Link>
          </Button>
          <Button
            disabled={leaving}
            onClick={() => {
              setLeaving(true);
              void signOut().then((ok) => (ok ? onClose() : setLeaving(false)));
            }}
          >
            {leaving ? <Loader2 className="size-4 animate-spin" /> : <LogOut className="size-4" />}
            Выйти
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Аватарка и «Сменить фото» / «Удалить»: сохраняется сразу. */
function AvatarEditor({
  userId,
  value,
  name,
}: {
  userId: string | undefined;
  value: string | null;
  name: string;
}) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const save = async (file: File | null) => {
    if (!userId) return;
    setBusy(true);
    try {
      const path = file
        ? await uploadToStorage("avatars", "staff", await squareImage(file, 512))
        : null;
      await updatePortalUserAccount({ data: { user_id: userId, email: null, avatar_url: path } });
      qc.setQueryData(staffProfileQuery.queryKey, (p) => p && { ...p, avatarUrl: path });
      // Справочник, карточка и короткие имена — с новой аватаркой у меня сразу.
      for (const key of ["staff-profile", "company_people", "person_card", "people_short"])
        void qc.invalidateQueries({ queryKey: [key] });
      toast.success(path ? "Фото обновлено" : "Фото удалено");
    } catch (e) {
      toast.error("Не удалось сменить фото", { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-center gap-3">
      <button
        type="button"
        aria-label="Сменить фото"
        title="Сменить фото"
        disabled={busy}
        onClick={() => input.current?.click()}
        className="relative cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <StaffAvatar value={value} name={name} className="size-24 text-3xl" />
        {busy && (
          <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 text-white">
            <Loader2 className="size-6 animate-spin" />
          </span>
        )}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void save(file);
        }}
      />
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !userId}
          onClick={() => input.current?.click()}
        >
          <ImagePlus className="size-4" /> {value ? "Сменить фото" : "Добавить фото"}
        </Button>
        {value && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void save(null)}>
            <Trash2 className="size-4" /> Удалить
          </Button>
        )}
      </div>
    </div>
  );
}
