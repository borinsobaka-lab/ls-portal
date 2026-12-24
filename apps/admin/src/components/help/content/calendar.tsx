import { useState } from "react";
import {
  Bell,
  CalendarDays,
  CalendarClock,
  HelpCircle,
  Link2,
  ListChecks,
  Users,
} from "lucide-react";

import { Block, Demo, Facts, Faq, Steps, Tip, Variants } from "@/components/help/parts";
import type { HelpTopic } from "@/components/help/types";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";

type View = "day" | "three" | "week";
const DAYS: Record<View, string[]> = {
  day: ["Ср 14"],
  three: ["Ср 14", "Чт 15", "Пт 16"],
  week: ["Пн 12", "Вт 13", "Ср 14", "Чт 15", "Пт 16", "Сб 17", "Вс 18"],
};
const EVENTS: Record<string, { time: string; title: string; tone: string }[]> = {
  "Пн 12": [{ time: "10:00", title: "Планёрка", tone: "bg-emerald-600 text-white" }],
  "Ср 14": [
    { time: "12:00", title: "Созвон с партнёром", tone: "bg-emerald-600 text-white" },
    { time: "18:00", title: "Срок: отчёт", tone: "bg-amber-100 text-amber-900" },
  ],
  "Пт 16": [
    {
      time: "15:00",
      title: "Обучение",
      tone: "border border-dashed border-violet-500 bg-background text-violet-700",
    },
  ],
};

function GridDemo() {
  const [view, setView] = useState<View>("three");
  return (
    <Demo title="один и тот же календарь в разных видах">
      <div className="space-y-3">
        <SegmentedControl
          aria-label="Вид примера"
          value={view}
          onChange={setView}
          options={[
            { value: "day", label: "День" },
            { value: "three", label: "3 дня" },
            { value: "week", label: "Неделя" },
          ]}
        />
        <div className="overflow-x-auto rounded-lg border bg-background">
          <div
            className="grid divide-x"
            style={{
              gridTemplateColumns: `repeat(${DAYS[view].length}, minmax(6.5rem, 1fr))`,
            }}
          >
            {DAYS[view].map((d) => (
              <div key={d} className="min-h-36 space-y-1.5 p-2">
                <p className="text-center text-sm font-medium">{d}</p>
                {(EVENTS[d] ?? []).map((e) => (
                  <div key={e.title} className={cn("rounded-md px-2 py-1 text-xs", e.tone)}>
                    <span className="font-semibold">{e.time}</span> {e.title}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          Пунктирная рамка — приглашение, на которое вы ещё не ответили.
        </p>
      </div>
    </Demo>
  );
}

function Start() {
  return (
    <>
      <GridDemo />
      <Block title="Что показывает календарь">
        <Facts
          items={[
            ["Мои календари", "Ваши события. Личный календарь видите только вы"],
            ["Общие календари", "Акции, обучение, мероприятия — те, что вам открыли"],
            [
              "Также показывать",
              "Сроки ваших задач, дни рождения и отсутствия коллег. Включаются в меню слева",
            ],
            ["Ждут ответа", "Приглашения, на которые вы не ответили. Их число — на значке раздела"],
          ]}
        />
      </Block>
      <Block title="Что можно делать на сетке">
        <Facts
          items={[
            ["Создать событие", "Выделите мышью свободное время"],
            ["Перенести событие", "Перетащите своё событие на другое время"],
            ["Поставить срок задаче", "Перетащите задачу из списка справа на нужный час"],
          ]}
        />
      </Block>
      <Block title="Часовой пояс">
        <p className="text-sm leading-relaxed">
          Время на сетке — по вашему часовому поясу. Сменить его можно в <b>«Уведомлениях»</b> →{" "}
          <b>«Настройки»</b> → <b>«Часовой пояс»</b>.
        </p>
      </Block>
      <Tip>
        Нажмите на название календаря в меню слева, чтобы скрыть или показать его на сетке. Это
        меняется только у вас.
      </Tip>
    </>
  );
}

function Create() {
  return (
    <>
      <Block title="Новое событие">
        <Steps
          items={[
            <>
              Выделите время прямо на сетке или нажмите <b>«Новое событие»</b> внизу справа.
            </>,
            "Напишите название, выберите календарь, дату и длительность.",
            "Добавьте участников. Портал подскажет, если кто-то в эти дни в отпуске или на больничном.",
            <>
              Нужна видеовстреча — включите <b>«Звонок»</b>: в карточке события появится
              «Подключиться».
            </>,
            "Сохраните — участники получат приглашение.",
          ]}
        />
      </Block>
      <Block title="Повтор">
        <Variants
          label="Как часто повторять"
          options={[
            { value: "day", label: "День", content: <p>Каждый день или каждые N дней.</p> },
            {
              value: "week",
              label: "Неделя",
              content: <p>По выбранным дням недели: например, вторник и четверг.</p>,
            },
            {
              value: "month",
              label: "Месяц",
              content: (
                <p>
                  По выбранным числам. Нет такого числа в месяце — событие встанет на последний
                  день.
                </p>
              ),
            },
            { value: "year", label: "Год", content: <p>Раз в год в тот же день.</p> },
          ]}
        />
        <p className="text-sm leading-relaxed">
          Когда меняете повторяющееся событие, портал спросит: <b>«Только это событие»</b> или{" "}
          <b>«Все события серии»</b>.
        </p>
      </Block>
      <Block title="Перенести">
        <p className="text-sm leading-relaxed">
          Событие без повтора можно перетащить на другое время мышью. Если в нём есть участники,
          портал попросит подтвердить: им придёт уведомление о переносе.
        </p>
      </Block>
    </>
  );
}

function Invites() {
  return (
    <>
      <Block title="Вас пригласили">
        <Steps
          items={[
            "Придёт уведомление, а событие появится на сетке пунктирной рамкой.",
            "Откройте его или «Ждут ответа» в меню слева и ответьте, придёте ли вы.",
            "Ответ можно поменять в любой момент — организатор увидит.",
          ]}
        />
      </Block>
      <Block title="Видеовстреча">
        <p className="text-sm leading-relaxed">
          Если у события есть звонок, откройте карточку и нажмите <b>«Подключиться»</b>. Человеку
          без портала отправьте ссылку кнопкой «Скопировать ссылку».
        </p>
      </Block>
      <Block title="Напоминания">
        <Facts
          items={[
            ["Общие", "Их ставит организатор: например, за 15 минут до начала"],
            ["Мои", "Свои напоминания выберите в карточке события — другим они не придут"],
          ]}
        />
      </Block>
    </>
  );
}

function Shared() {
  return (
    <>
      <Block title="Общий календарь">
        <p className="text-sm leading-relaxed">
          Нужен, когда события важны многим: акции, обучение, отпуска отдела. Создаётся кнопкой{" "}
          <b>«Новый календарь»</b> в меню слева.
        </p>
      </Block>
      <Block title="Кому открыть">
        <Variants
          label="Кому открыть календарь"
          options={[
            {
              value: "unit",
              label: "Подразделению",
              content: (
                <p>
                  Всем или только руководителям, с подразделениями ниже или без них. Новые
                  сотрудники увидят календарь сами. Доступно руководителю этого подразделения.
                </p>
              ),
            },
            {
              value: "project",
              label: "Проекту",
              content: <p>Всем участникам проекта из «Задач».</p>,
            },
            { value: "person", label: "Сотруднику", content: <p>Отдельным людям по имени.</p> },
            {
              value: "company",
              label: "Компании",
              content: <p>Всем на портале. Нужно право «Календари компании».</p>,
            },
          ]}
        />
      </Block>
      <Tip>
        Каждому можно дать своё право: только смотреть, менять события или управлять самим
        календарём.
      </Tip>
    </>
  );
}

function Tasks() {
  return (
    <>
      <Block title="Разложить задачи по времени">
        <Steps
          items={[
            "На компьютере справа от сетки есть список задач: «Без срока» и «Просрочены».",
            "Возьмите задачу мышью и перетащите на нужный час — это станет её сроком.",
            "Перетащили на день целиком — срок встанет на конец рабочего дня.",
          ]}
        />
      </Block>
      <Facts
        items={[
          ["Прошедшее время", "Поставить срок в прошлом нельзя"],
          ["Задачу поставил другой", "Первый срок — сразу, при переносе портал спросит причину"],
          ["Телефон", "Списка задач рядом с сеткой нет — срок меняется в самой задаче"],
        ]}
      />
    </>
  );
}

function Google() {
  return (
    <>
      <Block title="Подключить Google Календарь">
        <Steps
          items={[
            <>
              Откройте <b>«Интеграция»</b> в меню слева и нажмите подключение.
            </>,
            "Войдите в свой аккаунт Google и разрешите доступ к календарю.",
            "Выберите, что переносить, — направления включаются отдельно.",
          ]}
        />
      </Block>
      <Variants
        label="Направление"
        options={[
          {
            value: "in",
            label: "Из Google в портал",
            content: (
              <p>
                События выбранных календарей Google появятся на сетке портала. Видите их только вы,
                менять их нужно в Google.
              </p>
            ),
          },
          {
            value: "out",
            label: "Из портала в Google",
            content: (
              <p>
                Ваши события, встречи с приглашением и выбранные общие календари уйдут в Google — в
                отдельный календарь «LadyFitPro» или в основной.
              </p>
            ),
          },
        ]}
      />
      <Tip>Из Google события приходят раз в несколько минут, не мгновенно.</Tip>
    </>
  );
}

function Questions() {
  return (
    <Faq
      items={[
        [
          "Время события не совпадает с моим",
          "Сетка показывает часовой пояс из «Уведомления» → «Настройки» → «Часовой пояс». Выберите там свой пояс — время на сетке пересчитается.",
        ],
        [
          "Я не вижу событие коллеги",
          "Личные календари видят только их владельцы. Попросите пригласить вас участником или завести общий календарь.",
        ],
        [
          "Как удалить одну встречу из серии?",
          "Откройте нужный день, нажмите удаление и выберите «Только это событие».",
        ],
        [
          "Где чат встречи?",
          "Отдельного чата у встречи нет. Обсудить можно в чате с участниками, а ссылки и план — записать в описание события.",
        ],
      ]}
    />
  );
}

export const topics: HelpTopic[] = [
  {
    id: "start",
    title: "Главное за минуту",
    lead: "Встречи, общие события и сроки задач — на одной сетке.",
    icon: CalendarDays,
    pages: ["/calendar"],
    Body: Start,
  },
  {
    id: "create",
    title: "Создать событие",
    lead: "Встреча, звонок или напоминание себе.",
    icon: CalendarClock,
    Body: Create,
  },
  {
    id: "invites",
    title: "Приглашения и звонки",
    lead: "Как ответить, подключиться и не забыть.",
    icon: Bell,
    Body: Invites,
  },
  {
    id: "shared",
    title: "Общие календари",
    lead: "События, которые видит отдел, проект или вся компания.",
    icon: Users,
    Body: Shared,
  },
  {
    id: "tasks",
    title: "Задачи на сетке",
    lead: "Поставьте задаче срок, перетащив её на свободное время.",
    icon: ListChecks,
    Body: Tasks,
  },
  {
    id: "google",
    title: "Google Календарь",
    lead: "Видеть рабочие и личные события вместе.",
    icon: Link2,
    pages: ["/calendar/integration"],
    Body: Google,
  },
  {
    id: "faq",
    title: "Вопросы и ответы",
    lead: "О чём спрашивают чаще всего.",
    icon: HelpCircle,
    Body: Questions,
  },
];
