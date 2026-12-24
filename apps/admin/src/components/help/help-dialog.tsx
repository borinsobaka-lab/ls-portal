/**
 * Окно «Справки»: темы раздела — списком слева (на телефоне — полосой
 * сверху), справа — сама тема; внизу — предыдущая и следующая. Темы, к
 * которым у человека нет доступа, не показываются. Содержание разделов —
 * components/help/content/, общие части — parts.tsx.
 */
import { lazy, Suspense, useState, type ComponentType } from "react";
import { ArrowLeft, ArrowRight, HelpCircle } from "lucide-react";

import type { HelpTopic } from "@/components/help/types";
import { Button } from "@/components/ui/button";
import { ListItemButton } from "@/components/ui/list-item-button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip } from "@/components/ui/status-chip";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { helpTitle, helpTopicFor, type HelpSectionKey } from "@/lib/help";

type ViewProps = { section: HelpSectionKey; pathname: string; onClose: () => void };

const withTopics = (load: () => Promise<{ topics: HelpTopic[] }>) =>
  lazy(() =>
    load().then(({ topics }) => ({
      default: (p: ViewProps) => <HelpView {...p} topics={topics} />,
    })),
  );

const CONTENT: Record<HelpSectionKey, ComponentType<ViewProps>> = {
  tasks: withTopics(() => import("@/components/help/content/tasks")),
  calendar: withTopics(() => import("@/components/help/content/calendar")),
  kb: withTopics(() => import("@/components/help/content/kb")),
  academy: withTopics(() => import("@/components/help/content/academy")),
  company: withTopics(() => import("@/components/help/content/company")),
  notifications: withTopics(() => import("@/components/help/content/notifications")),
  manage: withTopics(() => import("@/components/help/content/manage")),
};

export function HelpDialogBody(props: ViewProps) {
  const Content = CONTENT[props.section];
  return (
    <>
      <div className="flex shrink-0 items-center gap-2.5 border-b px-4 py-3 pr-14 sm:px-6">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-700 dark:bg-blue-400/15 dark:text-blue-300">
          <HelpCircle className="size-5" />
        </span>
        <p className="min-w-0 truncate text-lg font-semibold">
          {helpTitle(props.section)}
          <span className="font-normal text-muted-foreground"> — как пользоваться</span>
        </p>
      </div>
      <Suspense
        fallback={
          <div className="space-y-4 p-6">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        }
      >
        <Content {...props} />
      </Suspense>
    </>
  );
}

function HelpView({ topics: all, pathname, onClose }: ViewProps & { topics: HelpTopic[] }) {
  const access = useAdminAccess();
  const topics = all.filter((t) => !t.visible || (!!access && t.visible(access)));
  const [picked, setPicked] = useState<string | null>(null);
  const topic = topics.find((t) => t.id === picked) ?? helpTopicFor(topics, pathname);
  if (!topic) return null;
  const index = topics.indexOf(topic);
  const prev = topics[index - 1];
  const next = topics[index + 1];
  const Body = topic.Body;

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      {topics.length > 1 && (
        <>
          <div className="shrink-0 border-b px-3 py-2 md:hidden">
            <SegmentedControl
              aria-label="Темы справки"
              value={topic.id}
              onChange={setPicked}
              options={topics.map((t) => ({ value: t.id, label: t.title }))}
            />
          </div>
          <nav
            aria-label="Темы справки"
            className="w-60 shrink-0 space-y-0.5 overflow-y-auto border-r bg-muted/40 p-3 max-md:hidden"
          >
            {topics.map((t) => (
              <ListItemButton key={t.id} active={t.id === topic.id} onClick={() => setPicked(t.id)}>
                <t.icon className="text-muted-foreground" />
                <span className="min-w-0">{t.title}</span>
              </ListItemButton>
            ))}
          </nav>
        </>
      )}
      {/* key — новая тема открывается с начала, а не с прежнего места. */}
      <div key={topic.id} className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <article className="mx-auto max-w-3xl space-y-8 px-4 py-6 sm:px-8">
          <header className="space-y-2">
            {topic.audience && <StatusChip tone="info">{topic.audience}</StatusChip>}
            <h2 className="text-2xl leading-tight font-semibold">{topic.title}</h2>
            <p className="text-base text-muted-foreground">{topic.lead}</p>
          </header>
          <Body />
          <footer className="flex items-center justify-between gap-2 border-t pt-4">
            {prev ? (
              <Button variant="ghost" className="min-w-0" onClick={() => setPicked(prev.id)}>
                <ArrowLeft /> <span className="truncate">{prev.title}</span>
              </Button>
            ) : (
              <span />
            )}
            {next ? (
              <Button variant="outline" className="min-w-0" onClick={() => setPicked(next.id)}>
                <span className="truncate">{next.title}</span> <ArrowRight />
              </Button>
            ) : (
              <Button variant="outline" onClick={onClose}>
                Понятно
              </Button>
            )}
          </footer>
        </article>
      </div>
    </div>
  );
}
