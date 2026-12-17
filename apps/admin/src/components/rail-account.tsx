import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { RailVersion } from "@/components/rail-version";
import { useAccountSignOut } from "@/hooks/use-account-sign-out";
import { initials } from "@/lib/format";
import { avatarStyle } from "@/lib/avatar-color";

/**
 * Последний пункт рейки, под «Клубами»: аватарка сотрудника и «Выход» под ней — по
 * аватарке видно, кто вошёл, имя — во всплывающей подсказке и в
 * подтверждении. Аватарку ставит владелец в «Доступах». Ниже — версия
 * админки (RailVersion).
 */
export function RailAccount() {
  const { name, src, handleSignOut, confirmDialog } = useAccountSignOut();
  return (
    <>
      <button
        type="button"
        onClick={handleSignOut}
        title={name ? `${name} — выйти` : "Выйти"}
        aria-label={name ? `Выйти (${name})` : "Выйти"}
        className="group/rail flex w-full flex-col items-center gap-1 rounded-lg py-2 outline-none focus-visible:ring-2 focus-visible:ring-white/40"
      >
        <Avatar className="size-8 ring-2 ring-white/20 transition group-hover/rail:ring-white/50">
          {src && <AvatarImage src={src} alt={name} className="object-cover" />}
          <AvatarFallback className="text-[11px] font-semibold" style={avatarStyle(name)}>
            {initials(name, "?")}
          </AvatarFallback>
        </Avatar>
        <span className="text-[11px] leading-tight font-medium text-white/70 group-hover/rail:text-white">
          Выход
        </span>
      </button>
      <RailVersion />
      {confirmDialog}
    </>
  );
}
