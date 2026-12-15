import { useState } from "react";
import type * as React from "react";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { StatusChip } from "@/components/ui/status-chip";
import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";
import { TRAINER_ROLES, type TrainerRole } from "@/lib/staff-directory";
import { useStorageUrl } from "@/lib/storage";
import { avatarStyle } from "@/lib/avatar-color";

/**
 * Кружок с фото или инициалами. Картинка — обычный <img loading="lazy">, а не
 * AvatarImage из Radix: тот заранее качает файл через new Image() — список в
 * 500 человек просил 500 аватарок разом, даже тех, до кого не долистали.
 * Ведёт себя так же: пока фото не пришло или не открылось — инициалы.
 */
function PhotoAvatar({
  src,
  name,
  className,
}: {
  src: string | null | undefined;
  name: string;
  className?: string;
}) {
  // Чьё фото и что с ним: у другого адреса состояние начинается заново.
  const [state, setState] = useState<{ src: string; status: "loaded" | "error" } | null>(null);
  const status = src && state?.src === src ? state.status : "loading";
  return (
    <Avatar className={className}>
      {status !== "loaded" && (
        <AvatarFallback className="font-semibold" style={avatarStyle(name)}>
          {initials(name)}
        </AvatarFallback>
      )}
      {src && status !== "error" && (
        <img
          key={src}
          // Фото из кэша браузера успевает прийти до подключения обработчиков.
          ref={(img) => {
            if (img?.complete && img.naturalWidth > 0 && status !== "loaded")
              setState({ src, status: "loaded" });
          }}
          src={src}
          alt={name}
          loading="lazy"
          decoding="async"
          onLoad={() => setState({ src, status: "loaded" })}
          onError={() => setState({ src, status: "error" })}
          className={cn(
            "aspect-square h-full w-full object-cover",
            // Пока грузится — поверх инициалов и невидимо, место не занимает.
            status !== "loaded" && "absolute inset-0 opacity-0",
          )}
        />
      )}
    </Avatar>
  );
}

/** Фото сотрудника справочника (бакет trainer-photos), без фото — инициалы. */
export function EmployeePhoto({
  value,
  name,
  className,
}: {
  value: string | null;
  name: string;
  className?: string;
}) {
  const src = useStorageUrl("trainers", value);
  return <PhotoAvatar src={src} name={name} className={className} />;
}

/** Аватарка учётной записи сотрудника (profiles.avatar_url, бакет avatars), без неё — инициалы. */
export function StaffAvatar({
  value,
  name,
  className,
}: {
  value: string | null | undefined;
  name: string;
  className?: string;
}) {
  const src = useStorageUrl("avatars", value);
  return <PhotoAvatar src={src} name={name} className={className} />;
}

/**
 * Сотрудник в выпадающем списке — аватарка и имя (решение владельца
 * 2026-10-11: во всех списках сотрудников админки, так проще найти глазами).
 * `photo` — фото из справочника «Сотрудники» (trainers.photo_url); у учётных
 * записей админки (касса) — `avatar` (profiles.avatar_url). Видно и в
 * закрытом поле: SelectValue повторяет содержимое пункта.
 */
export function StaffOption({
  name,
  photo,
  avatar,
  children,
}: {
  name: string;
  photo?: string | null;
  avatar?: string | null;
  /** Подпись вместо имени (например, «Имя (вы)»). */
  children?: React.ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {avatar !== undefined ? (
        <StaffAvatar value={avatar} name={name} className="size-5 shrink-0 text-xs" />
      ) : (
        <EmployeePhoto value={photo ?? null} name={name} className="size-5 shrink-0 text-xs" />
      )}
      <span className="truncate">{children ?? name}</span>
    </span>
  );
}

export function TrainerRoleBadge({ role }: { role: TrainerRole }) {
  const r = TRAINER_ROLES[role] ?? TRAINER_ROLES.trainer;
  return (
    // Роль — не статус и не оценка: нейтральная метка (system.md, «Чипы и
    // бейджи»). Свои цвета ролей (голубой, фиолетовый, зелёный) спорили со
    // статусами в той же строке — зелёный «Массажист» читался как «Активен».
    <StatusChip tone="neutral">{r.label}</StatusChip>
  );
}
