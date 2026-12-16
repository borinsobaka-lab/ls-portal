import type { PortalSection, PortalSubsection } from "@/lib/access/portal-sections";

/** Разделы портала, открытые человеку, и подразделы внутри каждого. */
export function PortalSectionsList({ sections }: { sections: PortalSection[] }) {
  return (
    <div className="mt-4 space-y-2 border-t pt-4">
      <h3 className="text-sm font-medium">Разделы портала</h3>
      {sections.length === 0 ? (
        <p className="text-sm text-muted-foreground">Нет открытых разделов</p>
      ) : (
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {sections.map((s) => (
            <li key={s.key} className="rounded-md border p-2.5">
              <div className="text-sm font-medium">{s.title}</div>
              {s.note && <div className="text-xs text-muted-foreground">{s.note}</div>}
              {s.items === null ? (
                <div className="mt-1 text-xs text-muted-foreground">Все подразделы</div>
              ) : (
                <SubsectionList items={s.items} />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SubsectionList({ items }: { items: PortalSubsection[] }) {
  const groups: { group: string | undefined; items: PortalSubsection[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && last.group === item.group) last.items.push(item);
    else groups.push({ group: item.group, items: [item] });
  }
  return (
    <div className="mt-1 space-y-1">
      {groups.map((g, i) => (
        <div key={`${g.group ?? ""}-${i}`} className="text-xs">
          {g.group && <span className="text-muted-foreground">{g.group}: </span>}
          {g.items.map((it) => (it.note ? `${it.title} (${it.note})` : it.title)).join(", ")}
        </div>
      ))}
    </div>
  );
}
