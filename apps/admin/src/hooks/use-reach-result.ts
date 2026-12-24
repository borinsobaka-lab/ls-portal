import { createContext, useContext, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { accessUsersQuery, orgUnitsQuery } from "@/lib/access/data";
import { reachResult, realEmail, type ReachPerson } from "@/lib/access/logic";
import type { PortalUserRow } from "@/lib/access/types";
import type { ReachTarget } from "@/lib/people-reach";

export type ReachResultRow = ReachPerson & { name: string; avatar: string | null };

/** Человек с подразделениями и действующими ролями — по нему считается итог. */
export type ReachSourcePerson = Pick<
  PortalUserRow,
  "user_id" | "full_name" | "avatar_url" | "portal" | "units" | "roles"
> &
  Partial<Pick<PortalUserRow, "email" | "phone">>;

/**
 * Люди для выбора и итога: по умолчанию — «Пользователи портала»
 * (`access_users`: кто какие права видит — столько и людей). Тому, кто ведёт
 * шаблоны задач, список пользователей не открыт — форма шаблона даёт свой
 * (`task_template_people`). undefined в `users` — ещё грузится.
 */
export const ReachPeopleContext = createContext<{ users: ReachSourcePerson[] | undefined } | null>(
  null,
);

export function useReachUsers(): ReachSourcePerson[] | undefined {
  const own = useContext(ReachPeopleContext);
  const { data } = useQuery({ ...accessUsersQuery, enabled: !own });
  return own ? own.users : data;
}

/** Люди итога по порядку выбранных целей, внутри — по алфавиту; null — ещё грузится. */
export function useReachResult(
  targets: ReachTarget[],
  excludeUser?: string,
): ReachResultRow[] | null {
  const users = useReachUsers();
  const { data: units } = useQuery(orgUnitsQuery);
  return useMemo(() => {
    if (!users || !units) return null;
    const byId = new Map(users.map((u) => [u.user_id, u]));
    const order = new Map(targets.map((t, i) => [t, i]));
    const rank = (r: ReachPerson) => order.get(r.sources[0].target) ?? 0;
    return reachResult(targets, users, units)
      .filter((r) => r.user_id !== excludeUser)
      .map((r) => {
        const u = byId.get(r.user_id);
        return {
          ...r,
          name: u?.full_name || realEmail(u?.email) || "Без имени",
          avatar: u?.avatar_url ?? null,
        };
      })
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "ru"));
  }, [targets, users, units, excludeUser]);
}
