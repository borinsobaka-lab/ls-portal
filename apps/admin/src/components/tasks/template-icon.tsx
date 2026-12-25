/**
 * Вид шаблона задачи — цветная иконка на подложке того же цвета (решение
 * владельца 2026-12-25): в карточке, в списке «Из шаблона», в форме шаблона.
 */
import { MarkIcon } from "@/components/mark-icon";
import { PALETTE_TONES } from "@/lib/palette";
import type { TemplateLook } from "@/lib/tasks/template-look";
import { cn } from "@/lib/utils";

export function TemplateIcon({ look, className }: { look: TemplateLook; className?: string }) {
  const [background, color] = PALETTE_TONES[look.color];
  return (
    <span
      className={cn(
        "flex size-16 shrink-0 items-center justify-center rounded-lg [&_svg]:size-3/5!",
        className,
      )}
      style={{ background, color }}
    >
      <MarkIcon icon={look.icon} />
    </span>
  );
}
