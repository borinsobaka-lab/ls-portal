/**
 * Меню раздела «Календарь». Две разные сущности — и выглядят по-разному:
 * - «Разделы» — переходы, обычные пункты меню (иконка, подсветка выбранного):
 *   «Все события», «Ждут ответа»;
 * - «Показывать на сетке» — фильтры: строки с флажком (мельче, без иконок
 *   разделов): мои и общие календари (флажок цвета календаря, «⋯» —
 *   настройки), «Новый календарь» — тихой ссылкой, календари Google
 *   (подключён и включена загрузка) и слои (сроки задач, дни рождения,
 *   отсутствия).
 * - «Интеграции» — последним блоком: «Интеграция» (Google Календарь).
 * Что показано — у человека в браузере (`useCalendarPrefs`). Окна открывает
 * страница по адресу: `?settings=<id|new>`, `?invites=1`.
 */
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Check, MoreHorizontal, Plus } from "lucide-react";

import { Calendar as CalendarIcon, Refresh } from "@/components/nav-icons";
import { Letter } from "@/components/nav-icons-more";
import {
  SidebarNavButton,
  SidebarNavContent,
  SidebarNavGroup,
  SIDEBAR_NAV_LINK_CLASS,
} from "@/components/sidebar-nav";
import { SidebarContent, SidebarMenuAction, SidebarMenuItem } from "@/components/ui/sidebar";
import {
  calendarsQuery,
  googleAccountQuery,
  useCalCounters,
  useCalendarPrefs,
} from "@/lib/calendar/data";
import { googleColor, googlePrefKey } from "@/lib/calendar/google";
import { calColor } from "@/lib/calendar/logic";
import type { CalLayer, Calendar } from "@/lib/calendar/types";
import { CALENDAR_URL } from "@/lib/nav-sections";
import { cn } from "@/lib/utils";

const LAYERS: { key: CalLayer; title: string }[] = [
  { key: "tasks", title: "Сроки моих задач" },
  { key: "birthdays", title: "Дни рождения" },
  { key: "absences", title: "Отсутствия коллег" },
];

const FILTER_ROW_CLASS =
  "flex h-7 max-md:h-11 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 text-left text-[0.8125rem] max-md:text-sm text-white/80 outline-none transition-colors hover:bg-white/5 hover:text-white focus-visible:ring-2 focus-visible:ring-sidebar-ring";

/** Флажок фильтра: залит цветом календаря (или белым) с галочкой, пустой — рамка. */
function FilterCheck({ on, color }: { on: boolean; color?: string }) {
  const c = color ?? "rgba(255,255,255,0.85)";
  return (
    <span
      aria-hidden
      className="flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border-[1.5px]"
      style={{ borderColor: on ? c : "rgba(255,255,255,0.35)", background: on ? c : "transparent" }}
    >
      {on && (
        <Check
          className="size-2.5"
          strokeWidth={3.5}
          style={{ color: color ? "#fff" : "rgb(24,24,27)" }}
        />
      )}
    </span>
  );
}

/** Строка-фильтр: флажок и название; приглушена, когда выключена. */
function FilterRow({
  on,
  color,
  title,
  onToggle,
  withAction,
}: {
  on: boolean;
  color?: string;
  title: string;
  onToggle: () => void;
  withAction?: boolean;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      className={cn(FILTER_ROW_CLASS, withAction && "pr-8")}
      onClick={onToggle}
    >
      <FilterCheck on={on} color={color} />
      <span className={cn("min-w-0 flex-1 truncate", !on && "text-white/45")} title={title}>
        {title}
      </span>
    </button>
  );
}

export function CalendarMenu({ onNavigate }: { onNavigate?: () => void }) {
  const navigate = useNavigate();
  const { data: calendars = [] } = useQuery(calendarsQuery);
  const { data: google } = useQuery(googleAccountQuery);
  const { invites } = useCalCounters();
  const prefs = useCalendarPrefs();
  const location = useRouterState({ select: (s) => s.location });
  const search = (location.search ?? {}) as { invites?: boolean };
  const onPage = location.pathname === CALENDAR_URL || location.pathname === `${CALENDAR_URL}/`;
  const integrationUrl = `${CALENDAR_URL}/integration`;
  const onIntegration = location.pathname.startsWith(integrationUrl);
  const googleCals = google?.import_enabled
    ? google.google_calendars.filter((c) => google.import_calendar_ids.includes(c.id))
    : [];
  const mine = calendars.filter((c) => c.kind === "personal");
  const shared = calendars.filter((c) => c.kind === "shared");

  const openSettings = (id: string) => {
    onNavigate?.();
    void navigate({
      to: CALENDAR_URL,
      search: (s: Record<string, unknown>) => ({ ...s, settings: id }),
    });
  };

  const item = (c: Calendar) => {
    const shown = !prefs.hidden.includes(c.id);
    return (
      <SidebarMenuItem key={c.id}>
        <FilterRow
          on={shown}
          color={calColor(c.color)}
          title={c.name}
          onToggle={() => prefs.toggleCalendar(c.id)}
          withAction
        />
        <SidebarMenuAction
          showOnHover
          className="top-1 text-white/60 hover:bg-white/10 hover:text-white"
          aria-label={`Настройки: ${c.name}`}
          onClick={() => openSettings(c.id)}
        >
          <MoreHorizontal />
        </SidebarMenuAction>
      </SidebarMenuItem>
    );
  };

  return (
    <SidebarContent className="sidebar-scroll gap-1">
      <SidebarNavGroup id="cal-main" label="Разделы">
        <SidebarMenuItem>
          <SidebarNavButton active={onPage && !search.invites}>
            <Link to={CALENDAR_URL} onClick={onNavigate} className={SIDEBAR_NAV_LINK_CLASS}>
              <SidebarNavContent
                icon={CalendarIcon}
                active={onPage && !search.invites}
                title="Все события"
              />
            </Link>
          </SidebarNavButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarNavButton active={onPage && !!search.invites}>
            <Link
              to={CALENDAR_URL}
              search={{ invites: true }}
              onClick={onNavigate}
              className={SIDEBAR_NAV_LINK_CLASS}
            >
              <SidebarNavContent
                icon={Letter}
                active={onPage && !!search.invites}
                title="Ждут ответа"
                badge={invites}
              />
            </Link>
          </SidebarNavButton>
        </SidebarMenuItem>
      </SidebarNavGroup>

      <SidebarNavGroup id="cal-mine" label="Мои календари">
        {mine.map(item)}
      </SidebarNavGroup>

      {googleCals.length > 0 && (
        <SidebarNavGroup id="cal-google" label="Google Календарь">
          {googleCals.map((c) => (
            <SidebarMenuItem key={c.id}>
              <FilterRow
                on={!prefs.hidden.includes(googlePrefKey(c.id))}
                color={googleColor(c.color)}
                title={c.name}
                onToggle={() => prefs.toggleCalendar(googlePrefKey(c.id))}
              />
            </SidebarMenuItem>
          ))}
        </SidebarNavGroup>
      )}

      <SidebarNavGroup id="cal-shared" label="Общие календари">
        {shared.map(item)}
        <SidebarMenuItem>
          <button
            type="button"
            className={cn(FILTER_ROW_CLASS, "text-white/50")}
            onClick={() => openSettings("new")}
          >
            <Plus className="size-3.5 shrink-0" />
            <span>Новый календарь</span>
          </button>
        </SidebarMenuItem>
      </SidebarNavGroup>

      <SidebarNavGroup id="cal-layers" label="Также показывать">
        {LAYERS.map((l) => (
          <SidebarMenuItem key={l.key}>
            <FilterRow
              on={prefs.layers[l.key]}
              title={l.title}
              onToggle={() => prefs.toggleLayer(l.key)}
            />
          </SidebarMenuItem>
        ))}
      </SidebarNavGroup>

      <SidebarNavGroup id="cal-integrations" label="Интеграции">
        <SidebarMenuItem>
          <SidebarNavButton active={onIntegration}>
            <Link to={integrationUrl} onClick={onNavigate} className={SIDEBAR_NAV_LINK_CLASS}>
              <SidebarNavContent icon={Refresh} active={onIntegration} title="Интеграция" />
            </Link>
          </SidebarNavButton>
        </SidebarMenuItem>
      </SidebarNavGroup>
    </SidebarContent>
  );
}
