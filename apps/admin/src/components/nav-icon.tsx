/**
 * Иконка меню: Solar, Outline у обычного пункта и BoldDuotone у активного
 * (проп `active`). Сами иконки — nav-icons.tsx и nav-icons-more.tsx.
 */
import { forwardRef, type ReactNode, type SVGProps } from "react";

export type NavIcon = ReturnType<typeof navIcon>;

type NavIconProps = SVGProps<SVGSVGElement> & { active?: boolean };

/** Залитый значок одного начертания (Solar Bold). */
export function solidIcon(displayName: string, paths: ReactNode) {
  const Comp = ({ ...props }: SVGProps<SVGSVGElement>) => (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" {...props}>
      {paths}
    </svg>
  );
  Comp.displayName = displayName;
  return Comp;
}

export function navIcon(displayName: string, paths: { outline: ReactNode; active: ReactNode }) {
  const Comp = forwardRef<SVGSVGElement, NavIconProps>(function Comp({ active, ...props }, ref) {
    return (
      <svg ref={ref} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" {...props}>
        {active ? paths.active : paths.outline}
      </svg>
    );
  });
  Comp.displayName = displayName;
  return Comp;
}
