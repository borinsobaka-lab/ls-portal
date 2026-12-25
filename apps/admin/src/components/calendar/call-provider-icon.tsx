/** Где звонок события — значок и название: LadyFitPro, Zoom или Телемост. */
import type { CallProvider } from "@/lib/calendar/types";
import { cn } from "@/lib/utils";

const SRC: Record<CallProvider, string> = {
  meet: "/icon-192.png",
  zoom: "/logos/zoom.svg?v=2",
  telemost: "/logos/telemost.png",
};

export function CallProviderIcon({
  provider,
  className,
}: {
  provider: CallProvider;
  className?: string;
}) {
  return (
    <img
      src={SRC[provider]}
      alt=""
      aria-hidden
      draggable={false}
      className={cn("size-5 shrink-0 object-contain select-none", className)}
    />
  );
}
