import { useState } from "react";
import { Cake, HelpCircle, Network, Plane, Users } from "lucide-react";

import { Block, Demo, Facts, Faq, Steps, Tip, Variants } from "@/components/help/parts";
import type { HelpTopic } from "@/components/help/types";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";

const PEOPLE = [
  { name: "Анна Белова", job: "Маркетолог", place: "Отдел контента", city: "Москва" },
  { name: "Ирина Котова", job: "Управляющая клубом", place: "Lady Stretch", city: "Казань" },
  { name: "Олег Титов", job: "Бухгалтер", place: "Финансы", city: "Москва" },
];

function SearchDemo() {
  const [q, setQ] = useState("казань");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = PEOPLE.filter((p) =>
    words.every((w) => `${p.name} ${p.job} ${p.place} ${p.city}`.toLowerCase().includes(w)),
  );
  return (
    <Demo title="попробуйте «москва», «бухгалтер» или «анна контент»">
      <div className="space-y-3">
        <Input
          aria-label="Поиск в примере"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Имя, должность, отдел, город"
        />
        <ul className="divide-y rounded-lg border bg-background" aria-live="polite">
          {found.map((p) => (
            <li key={p.name} className="px-4 py-3 text-sm">
              <p className="font-medium">{p.name}</p>
              <p className="text-muted-foreground">
                {p.job} · {p.place} · {p.city}
              </p>
            </li>
          ))}
          {!found.length && (
            <li className="px-4 py-3 text-sm text-muted-foreground">Никого не нашлось</li>
          )}
        </ul>
      </div>
    </Demo>
  );
}

function People() {
  return (
    <>
      <SearchDemo />
      <Block title="Карточка сотрудника">
        <p className="text-sm leading-relaxed">
          Нажмите на строку — откроется карточка: должность, подразделения, клубы, почта и телефон,
          а ещё отпуск и день рождения. Та же карточка открывается по нажатию на имя в задачах,
          статьях и чатах.
        </p>
        <p className="text-sm leading-relaxed">
          Если вместо карточки только имя и аватарка, остальные сведения об этом человеке вам не
          открыты.
        </p>
      </Block>
      <Block title="Фильтры">
        <Facts
          items={[
            ["Должность", "Например, все управляющие"],
            ["Подразделение", "Вместе с подразделениями ниже"],
            ["Тип", "Сотрудники УК, партнёры, сотрудники клубов"],
            ["В сети", "Кто сейчас на портале"],
          ]}
        />
      </Block>
    </>
  );
}

function Structure() {
  return (
    <>
      <Block title="Как читать">
        <Facts
          items={[
            ["Дерево", "Подразделения вложены друг в друга, как в жизни. Раскрывайте нужное"],
            [
              "Руководитель и заместитель",
              "Видят задачи своих людей и могут отметить их отсутствия",
            ],
            ["Один человек — несколько мест", "Так бывает, если он работает в двух отделах"],
          ]}
        />
      </Block>
      <Tip>
        Здесь структура только для просмотра. Меняют её в «Управлении» → «Оргструктура» те, у кого
        есть право.
      </Tip>
    </>
  );
}

function Birthdays() {
  return (
    <>
      <Steps
        items={[
          "Укажите свой день рождения вверху страницы. Год можно скрыть: «Показывать год и возраст».",
          "Ниже — у кого праздник в ближайшие 30 дней.",
          <>
            <b>«Поздравить»</b> откроет личный чат с именинником.
          </>,
        ]}
      />
      <Tip>В день рождения портал сам напомнит коллегам из тех же подразделений.</Tip>
    </>
  );
}

function Absences() {
  return (
    <>
      <Block title="Отметить отсутствие">
        <Steps
          items={[
            <>
              Нажмите <b>«Добавить отсутствие»</b>.
            </>,
            "Выберите причину и даты.",
            "Заметку (например, «на связи в Telegram») увидят только те, кто может править запись.",
          ]}
        />
        <div className="flex flex-wrap gap-2">
          <StatusChip tone="positive">Отпуск</StatusChip>
          <StatusChip tone="negative">Больничный</StatusChip>
          <StatusChip tone="info">Командировка</StatusChip>
          <StatusChip tone="warning">Отгул</StatusChip>
          <StatusChip>Нет на месте</StatusChip>
        </div>
      </Block>
      <Block title="Кто за кого отмечает">
        <Variants
          label="Кто отмечает"
          options={[
            { value: "me", label: "Я", content: <p>Себе — всегда.</p> },
            {
              value: "boss",
              label: "Руководитель",
              content: <p>Себе и людям своих подразделений.</p>,
            },
            {
              value: "admin",
              label: "Управляющий людьми",
              content: <p>Любому сотруднику — с правом «Управляет пользователями».</p>,
            },
          ]}
        />
      </Block>
      <Tip>
        Отметка работает сама: коллеги увидят её в вашей карточке, при постановке задачи, при
        приглашении на встречу и в «Календаре».
      </Tip>
    </>
  );
}

function Questions() {
  return (
    <Faq
      items={[
        [
          "У меня неверная должность или телефон",
          "Фото меняется в «Моём аккаунте» — нажмите на свою аватарку. Должность и контакты правит тот, кто управляет пользователями.",
        ],
        ["Кто видит этот раздел?", "Все, у кого есть доступ к порталу, включая партнёров сети."],
        [
          "Коллега уволился, но есть в списке",
          "Его карточку должны заблокировать в «Управлении» → «Пользователи». Напишите администратору портала.",
        ],
      ]}
    />
  );
}

export const topics: HelpTopic[] = [
  {
    id: "people",
    title: "Найти сотрудника",
    lead: "Все люди сети: кто чем занимается и как связаться.",
    icon: Users,
    pages: ["/company"],
    Body: People,
  },
  {
    id: "structure",
    title: "Структура",
    lead: "Кто в каком отделе и кто им руководит.",
    icon: Network,
    pages: ["/company/structure"],
    Body: Structure,
  },
  {
    id: "birthdays",
    title: "Дни рождения",
    lead: "Чтобы никого не забыть поздравить.",
    icon: Cake,
    pages: ["/company/birthdays"],
    Body: Birthdays,
  },
  {
    id: "absences",
    title: "Отсутствия",
    lead: "Отпуска, больничные и командировки — чтобы коллеги знали заранее.",
    icon: Plane,
    pages: ["/company/absences"],
    Body: Absences,
  },
  {
    id: "faq",
    title: "Вопросы и ответы",
    lead: "О чём спрашивают чаще всего.",
    icon: HelpCircle,
    Body: Questions,
  },
];
