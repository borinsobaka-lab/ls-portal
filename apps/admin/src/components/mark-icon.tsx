/**
 * Иконка, выбранная человеком: папка чатов, проект (`lib/mark-icons.ts`).
 * «Папка» — сразу, остальные рисунки — отдельным чанком: пока он грузится,
 * место иконки пустое, того же размера.
 */
import { forwardRef, useSyncExternalStore, type ComponentProps } from "react";

import type { NavIcon } from "@/components/nav-icon";
import { Folder } from "@/components/nav-icons-more";
import { MARK_DEFAULT_ICON, markIconKey, type MarkIconKey } from "@/lib/mark-icons";

type IconSet = Record<MarkIconKey, NavIcon>;

let iconSet: IconSet | null = null;
let loading = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!iconSet && !loading) {
    loading = true;
    import("@/components/mark-icons-set")
      .then((m) => {
        iconSet = m.MARK_ICON_SET;
        for (const l of listeners) l();
      })
      // Нет сети — попробуем снова со следующей показанной иконкой.
      .catch(() => {})
      .finally(() => {
        loading = false;
      });
  }
  return () => {
    listeners.delete(listener);
  };
}

/** Все рисунки набора; null — ещё грузятся. */
export function useMarkIconSet(): IconSet | null {
  return useSyncExternalStore(
    subscribe,
    () => iconSet,
    () => null,
  );
}

type IconProps = ComponentProps<NavIcon>;

const Loaded = forwardRef<SVGSVGElement, IconProps & { iconKey: MarkIconKey }>(function Loaded(
  { iconKey, active, ...props },
  ref,
) {
  const Icon = useMarkIconSet()?.[iconKey];
  return Icon ? (
    <Icon ref={ref} active={active} {...props} />
  ) : (
    <svg ref={ref} viewBox="0 0 24 24" {...props} />
  );
});

const cache = new Map<MarkIconKey, NavIcon>([[MARK_DEFAULT_ICON, Folder]]);

/** Компонент иконки по ключу — для `icon` пункта меню; на ключ всегда один и тот же. */
export function markIcon(key: string | null | undefined): NavIcon {
  const iconKey = markIconKey(key);
  let Icon = cache.get(iconKey);
  if (!Icon) {
    Icon = forwardRef<SVGSVGElement, Omit<IconProps, "ref">>(function MarkIconByKey(props, ref) {
      return <Loaded ref={ref} iconKey={iconKey} {...props} />;
    }) as NavIcon;
    cache.set(iconKey, Icon);
  }
  return Icon;
}

/** Иконка по ключу из базы; залитая (`active`), если не сказано иначе. */
export function MarkIcon({
  icon,
  active = true,
  ...props
}: Omit<IconProps, "ref"> & { icon: string | null | undefined }) {
  const iconKey = markIconKey(icon);
  return iconKey === MARK_DEFAULT_ICON ? (
    <Folder aria-hidden active={active} {...props} />
  ) : (
    <Loaded aria-hidden iconKey={iconKey} active={active} {...props} />
  );
}
