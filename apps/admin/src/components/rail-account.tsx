import { lazy, Suspense, useState } from "react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { RailVersion } from "@/components/rail-version";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { avatarStyle } from "@/lib/avatar-color";
import { initials } from "@/lib/format";
import { useStorageUrl } from "@/lib/storage";

// Окно «Мой аккаунт» — отдельный чанк, грузится по нажатию на аватарку.
const AccountDialog = lazy(() => import("@/components/account-dialog"));

/** Аватарка вошедшего и окно «Мой аккаунт»: `open()` — показать, `dialog` — отрисовать. */
export function useAccountDialog() {
  const [open, setOpen] = useState(false);
  const { data: profile } = useStaffProfile();
  return {
    name: profile?.displayName ?? "",
    src: useStorageUrl("avatars", profile?.avatarUrl),
    open: () => setOpen(true),
    dialog: open && (
      <Suspense fallback={null}>
        <AccountDialog onClose={() => setOpen(false)} />
      </Suspense>
    ),
  };
}

export function AccountAvatar({
  name,
  src,
  className,
}: {
  name: string;
  src: string | null | undefined;
  className?: string;
}) {
  return (
    <Avatar className={className}>
      {src && <AvatarImage src={src} alt="" className="object-cover" />}
      <AvatarFallback className="text-sm font-semibold" style={avatarStyle(name)}>
        {initials(name, "?")}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * Последний пункт рейки, под «Клубами»: аватарка вошедшего. По нажатию — окно
 * «Мой аккаунт» (сведения, замена фото, выход; решение владельца 2026-12-24,
 * раньше — «Выход» под аватаркой). Ниже — версия админки (RailVersion).
 */
export function RailAccount() {
  const { name, src, open, dialog } = useAccountDialog();
  const label = name ? `Мой аккаунт: ${name}` : "Мой аккаунт";
  return (
    <>
      <button
        type="button"
        onClick={open}
        title={label}
        aria-label={label}
        className="group/rail flex w-full justify-center rounded-lg py-2 outline-none focus-visible:ring-2 focus-visible:ring-white/40"
      >
        <AccountAvatar
          name={name}
          src={src}
          className="size-9 ring-2 ring-white/20 transition group-hover/rail:ring-white/50"
        />
      </button>
      <RailVersion />
      {dialog}
    </>
  );
}
