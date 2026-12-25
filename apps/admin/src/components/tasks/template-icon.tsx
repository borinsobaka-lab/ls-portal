/**
 * Вид шаблона задачи — цветная иконка на подложке того же цвета (решение
 * владельца 2026-12-25): в карточке, в списке «Из шаблона», в форме шаблона.
 */
import { MarkIcon } from "@/components/mark-icon";
import type { PaletteKey } from "@/lib/palette";
import type { TemplateLook } from "@/lib/tasks/template-look";
import { cn } from "@/lib/utils";

/** Подложка и сама иконка: один тон палитры, светлый и насыщенный. */
const TONES: Record<PaletteKey, [background: string, color: string]> = {
  green: ["#d3f3e1", "#0f8a52"],
  yellow: ["#fbeebb", "#a87500"],
  orange: ["#ffe1c8", "#d1630f"],
  red: ["#fdd9d4", "#d23b2b"],
  purple: ["#e4dfff", "#6a4fe0"],
  blue: ["#d7e5ff", "#1f62e0"],
  sky: ["#d3ecf8", "#0f7fae"],
  lime: ["#e3f2c3", "#5c8a0c"],
  pink: ["#fbdaee", "#c93594"],
  gray: ["#e3e6ec", "#566072"],
  mint: ["#d3f5eb", "#1b8f76"],
  sand: ["#f5e8d2", "#a3762c"],
  peach: ["#ffe4d6", "#cf6a3a"],
  rose: ["#fde0e7", "#c95474"],
  lilac: ["#ede6fd", "#8562d0"],
  indigo: ["#dfe2fb", "#4450bd"],
  teal: ["#d0f0ed", "#14807a"],
  olive: ["#eeeecb", "#7a7a1f"],
  plum: ["#f0e0f7", "#8d4cab"],
  coffee: ["#efe3de", "#85584a"],
};

export function TemplateIcon({ look, className }: { look: TemplateLook; className?: string }) {
  const [background, color] = TONES[look.color];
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
