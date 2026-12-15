/**
 * Люди для чатов — справочник «Компании» (RPC company_people: имя, аватарка,
 * должность, «в сети»), один запрос на весь портал. Ушедших с портала в
 * справочнике нет — их имя «Бывший сотрудник».
 */
import { useQuery } from "@tanstack/react-query";

import { companyPeopleQuery, type CompanyPerson } from "@/lib/company";

type PeopleIndex = {
  byId: Map<string, CompanyPerson>;
  name: (id: string | null | undefined) => string;
  person: (id: string | null | undefined) => CompanyPerson | undefined;
};

const EMPTY: CompanyPerson[] = [];
// Индекс один на ответ справочника, а не свой у каждой строки таблицы:
// usePeople зовут строки задач, карточки досок и чаты списка — сотни раз.
const indexes = new WeakMap<CompanyPerson[], PeopleIndex>();

function peopleIndex(data: CompanyPerson[]): PeopleIndex {
  let index = indexes.get(data);
  if (!index) {
    const byId = new Map(data.map((p) => [p.user_id, p]));
    index = {
      byId,
      name: (id) => (id && byId.get(id)?.full_name) || (id ? "Бывший сотрудник" : "Портал"),
      person: (id) => (id ? byId.get(id) : undefined),
    };
    indexes.set(data, index);
  }
  return index;
}

export function usePeople() {
  const { data = EMPTY, isPending } = useQuery(companyPeopleQuery);
  const { byId, name, person } = peopleIndex(data);
  return { people: data, byId, name, person, loading: isPending };
}

/** Короткое имя для превью группы: «Анна», а не «Иванова Анна». */
export function shortName(full: string): string {
  const parts = full.trim().split(/\s+/);
  return parts.length >= 2 ? parts[1] : full;
}
