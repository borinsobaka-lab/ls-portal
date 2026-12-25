/**
 * Вид шаблона задачи — цветная иконка на подложке того же цвета (решение
 * владельца 2026-12-25): в карточке, в списке «Из шаблона», в форме шаблона.
 * Рисунки — отдельным чанком: пока он грузится, видна подложка.
 */
import { lazy, Suspense } from "react";

import type { PaletteKey } from "@/lib/palette";
import type { TemplateLook } from "@/lib/tasks/template-look";
import { cn } from "@/lib/utils";

/** Рисунок по ключу; цвет — от текста. */
const Art = lazy(async () => {
  const { TEMPLATE_ICONS } = await import("@/components/tasks/template-icons");
  return {
    default: function TemplateArt({ icon, className }: { icon: string; className?: string }) {
      const Icon = TEMPLATE_ICONS[icon];
      return Icon ? <Icon aria-hidden className={className} /> : null;
    },
  };
});

export function TemplateArt(props: { icon: string; className?: string }) {
  return (
    <Suspense fallback={null}>
      <Art {...props} />
    </Suspense>
  );
}

/** Подложка и сама иконка: один тон, светлый и насыщенный. */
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
};

export function templateTone(key: PaletteKey) {
  const [background, color] = TONES[key];
  return { background, color };
}

export function TemplateIcon({ look, className }: { look: TemplateLook; className?: string }) {
  return (
    <span
      className={cn(
        "flex size-16 shrink-0 items-center justify-center rounded-lg [&_svg]:size-3/5!",
        className,
      )}
      style={templateTone(look.color)}
    >
      <TemplateArt icon={look.icon} />
    </span>
  );
}
