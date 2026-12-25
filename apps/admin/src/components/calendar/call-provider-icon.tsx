/** Где звонок события — значок и название: LadyFitPro или Zoom. */
import type { CallProvider } from "@/lib/calendar/types";
import { cn } from "@/lib/utils";

export function CallProviderIcon({
  provider,
  className,
}: {
  provider: CallProvider;
  className?: string;
}) {
  return (
    <img
      src={provider === "zoom" ? "/logos/zoom.svg?v=2" : "/icon-192.png"}
      alt=""
      aria-hidden
      draggable={false}
      className={cn("size-5 shrink-0 object-contain select-none", className)}
    />
  );
}
