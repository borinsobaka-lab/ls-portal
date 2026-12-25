import type { Indicator } from "@/hooks/use-active-indicator";

/**
 * Сама плашка: тёмная пилюля под активным табом или сегментом —
 * «вдавленная», как тёмные кнопки (btn-pressed, решение владельца
 * 2026-12-18; в тёмной теме не действует).
 */
export function ActiveIndicator({ indicator }: { indicator: Indicator | null }) {
  if (!indicator) return null;
  return (
    <span
      aria-hidden
      data-active-indicator
      className="pointer-events-none absolute left-0 top-0 rounded-full bg-selected btn-pressed duration-200 ease-out motion-reduce:!transition-none"
      style={{
        // Свойства перехода — в style: btn-pressed задаёт свои (более сильным
        // селектором), и плашка перестала бы переезжать.
        transitionProperty: "transform, width, height",
        width: indicator.width,
        height: indicator.height,
        transform: `translate(${indicator.left}px, ${indicator.top}px)`,
      }}
    />
  );
}
