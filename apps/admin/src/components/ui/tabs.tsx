import * as React from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";

import { ActiveIndicator } from "@/components/ui/active-indicator";
import { tabsListClass, tabsTriggerClass } from "@/components/ui/tabs-styles";
import { useActiveIndicator } from "@/hooks/use-active-indicator";
import { cn } from "@/lib/utils";

const Tabs = TabsPrimitive.Root;

/**
 * Активный таб подсвечивает не сам триггер, а общая плашка под ним, которая
 * переезжает к новому табу (useActiveIndicator). Табы переключают
 * содержимое под собой (TabsContent); выбор значения без своего содержимого
 * (язык, период, вид графика) — SegmentedControl, он выглядит так же.
 */
const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List> & {
    /** Табы, заводимые заново на каждой странице: плашка переезжает с прежнего места (useActiveIndicator). */
    indicatorMemoryKey?: string;
  }
>(({ className, children, indicatorMemoryKey, ...props }, ref) => {
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      listRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  const indicator = useActiveIndicator(
    listRef,
    '[role="tab"]',
    '[role="tab"][data-state="active"]',
    "data-state",
    indicatorMemoryKey,
  );

  return (
    <TabsPrimitive.List ref={setRefs} className={cn(tabsListClass, className)} {...props}>
      <ActiveIndicator indicator={indicator} />
      {children}
    </TabsPrimitive.List>
  );
});
TabsList.displayName = TabsPrimitive.List.displayName;

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger ref={ref} className={cn(tabsTriggerClass, className)} {...props} />
));
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn(
      "mt-2 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
      className,
    )}
    {...props}
  />
));
TabsContent.displayName = TabsPrimitive.Content.displayName;

export { Tabs, TabsList, TabsTrigger, TabsContent };
