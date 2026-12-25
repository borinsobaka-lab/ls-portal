import { cn } from "@/lib/utils";

export type ListItemLook = { active?: boolean; variant?: "ghost" | "outline" };

/** Вид строки списка — у кнопки (`ListItemButton`) и у ссылки (папки чатов на телефоне). */
export function listItemClass({ active, variant = "ghost" }: ListItemLook = {}) {
  return cn(
    "flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm max-md:min-h-11 max-md:gap-3 max-md:px-4 max-md:[&_svg]:size-5 transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
    variant === "outline" && "border border-input bg-background",
    // Текущий пункт темнее наведения (bg-accent = bg-muted): иначе их
    // различал только вес шрифта.
    active && "bg-foreground/[0.07] font-semibold hover:bg-foreground/[0.07]",
  );
}
