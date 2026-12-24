import type * as React from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * Плитка показателя раздела: подпись и число («Не отработано», «Баланс ·
 * клуб»). Одна на все разделы — раньше её собирали на месте в каждом, и
 * подписи, отступы и болванки расходились. Плитки дашборда — свои
 * (`components/dashboard/stat-cards.tsx`: сравнение, график).
 *
 * tone — цвет числа, только когда оно требует внимания (страница сама решает,
 * когда: обычно при значении больше нуля). loading — болванка вместо числа при
 * настоящей подписи (system.md, «Скелетоны»). note — строка пояснения под
 * числом («80% от всех лидов»).
 *
 * Ряд плиток — в контейнере `stat-grid` (styles.css): на телефоне по две;
 * одна под другой они занимали весь первый экран.
 */
export function StatTile({
  label,
  icon,
  value,
  note,
  tone = "default",
  loading = false,
  className,
}: {
  label: React.ReactNode;
  icon?: React.ReactNode;
  value?: React.ReactNode;
  note?: React.ReactNode;
  tone?: "default" | "warning" | "negative";
  loading?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 rounded-lg border bg-background p-3 sm:p-4", className)}>
      <p className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground [&_svg]:size-4 [&_svg]:shrink-0">
        {icon}
        <span className="min-w-0 lg:truncate">{label}</span>
      </p>
      {loading ? (
        <Skeleton className="mt-1 h-8 w-20" />
      ) : (
        <p
          className={cn(
            "mt-1 truncate text-2xl font-semibold tabular-nums",
            tone === "warning" && "text-amber-700",
            tone === "negative" && "text-destructive",
          )}
        >
          {value}
        </p>
      )}
      {note && !loading && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}
