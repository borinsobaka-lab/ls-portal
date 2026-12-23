import { forwardRef, type SVGProps } from "react";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

type LucideProps = SVGProps<SVGSVGElement> & {
  size?: number | string;
  color?: string;
  strokeWidth?: number;
  absoluteStrokeWidth?: boolean;
};

/** Обёртка, принимающая пропсы в стиле lucide (size / color / strokeWidth). */
export function icon(art: IconSvgElement, displayName: string) {
  const Comp = forwardRef<SVGSVGElement, LucideProps>(function Comp(props, ref) {
    return <HugeiconsIcon ref={ref} icon={art} {...props} />;
  });
  Comp.displayName = displayName;
  return Comp;
}
