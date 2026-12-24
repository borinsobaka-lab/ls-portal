import { useState } from "react";
import {
  BarChart3,
  BookOpen,
  HelpCircle,
  History,
  MessageCircle,
  Network,
  ShieldCheck,
  Users,
} from "lucide-react";

import { Block, Demo, Facts, Faq, Steps, Tip, Variants } from "@/components/help/parts";
import type { HelpTopic } from "@/components/help/types";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { AdminAccess } from "@/lib/admin-access";
import { canOpenPath } from "@/lib/nav-sections";

/** Тема видна тем, кому открыта её страница. */
const opens = (path: string) => (a: AdminAccess) => canOpenPath(a, null, path);

type Who = "person" | "unit" | "position";
type Where = "all" | "brands" | "studios";
const WHO: Record<Who, string> = {
  person: "Анна Белова",
  unit: "каждый сотрудник «Отдела развития», и новые тоже,",
  position: "каждый, у кого должность «Управляющая клубом»,",
};
const WHERE: Record<Where, string> = {
  all: "во всех клубах сети и в будущих",
  brands: "во всех клубах бренда Lady Stretch и в будущих",
  studios: "только в отмеченных клубах",
};

/** Назначение роли: кому и где — одной фразой. */
function AssignDemo() {
  const [who, setWho] = useState<Who>("unit");
  const [where, setWhere] = useState<Where>("brands");
  return (
    <Demo title="что получится, если выдать роль «Куратор клубов»">
      <div className="space-y-4 rounded-lg border bg-background p-4 text-sm">
        <div className="space-y-2">
          <p className="font-medium">Кому</p>
          <SegmentedControl
            aria-label="Кому"
            value={who}
            onChange={setWho}
            options={[
              { value: "person", label: "Человеку" },
              { value: "unit", label: "Подразделению" },
              { value: "position", label: "Должности" },
            ]}
          />
        </div>
        <div className="space-y-2">
          <p className="font-medium">Где действует</p>
          <SegmentedControl
            aria-label="Где действует"
            value={where}
            onChange={setWhere}
            options={[
              { value: "all", label: "Все клубы" },
              { value: "brands", label: "Бренды" },
              { value: "studios", label: "Выбранные" },
            ]}
          />
        </div>
        <p className="border-t pt-3 leading-relaxed" aria-live="polite">
          Права куратора получит {WHO[who]} {WHERE[where]}.
        </p>
      </div>
    </Demo>
  );
}

function People() {
  return (
    <>
      <Block title="Добавить человека">
        <Steps
          items={[
            "На странице «Пользователи» нажмите кнопку добавления внизу справа.",
            "Заполните имя и почту: на неё придёт код для входа. Можно задать логин и пароль Platrum.",
            "Укажите тип, должность и подразделение — по ним человек может получить роли сам.",
            "Нужны ещё права — добавьте роль здесь же.",
          ]}
        />
      </Block>
      <Block title="Человек уходит">
        <Variants
          label="Что сделать"
          options={[
            {
              value: "block",
              label: "Заблокировать",
              content: (
                <p>
                  Войти больше нельзя, но карточка, роли и история сохраняются. Можно вернуть
                  доступ. Обычно нужно именно это.
                </p>
              ),
            },
            {
              value: "until",
              label: "Доступ до",
              content: (
                <p>Дата, после которой доступ закроется сам, — для демо, подрядчика или стажёра.</p>
              ),
            },
            {
              value: "remove",
              label: "Убрать из портала",
              content: <p>Снимает все роли и убирает человека из списка пользователей.</p>,
            },
          ]}
        />
      </Block>
      <Tip>
        Перед блокировкой передайте его задачи: «Задачи» → «Подчинённые» → «Передать задачи».
      </Tip>
      <Block title="Что откуда взялось">
        <p className="text-sm leading-relaxed">
          В списке роли с пунктирной рамкой получены через подразделение или должность. Чтобы их
          убрать, меняйте не карточку, а подразделение или должность человека.
        </p>
      </Block>
    </>
  );
}

function Roles() {
  return (
    <>
      <Block title="Как это работает">
        <p className="text-sm leading-relaxed">
          Роль — набор прав: что человек видит и что может делать. Права всех его ролей{" "}
          <b>складываются</b>. Запретов нет: чтобы что-то закрыть, уберите роль, которая это
          открывает.
        </p>
      </Block>
      <AssignDemo />
      <Block title="Выдать роль">
        <Steps
          items={[
            "Откройте роль и нажмите «Назначить».",
            "Выберите, кому: человеку, подразделению или должности.",
            "Если роль даёт права в клубах — выберите, в каких.",
            "Для временного доступа поставьте «Действует до».",
          ]}
        />
      </Block>
      <Tip>
        Выдать можно только те права, которые есть у вас, и только в клубах, где вы управляете
        людьми.
      </Tip>
      <Block title="Личные права">
        <p className="text-sm leading-relaxed">
          Если одному человеку нужно что-то сверх роли, не заводите новую — откройте его карточку и
          добавьте «Личные права».
        </p>
      </Block>
    </>
  );
}

function Structure() {
  return (
    <>
      <Block title="Что здесь есть">
        <Facts
          items={[
            [
              "Подразделения",
              "Дерево отделов: руководители, заместители, сотрудники. По нему работают «Подчинённые», чаты и общие календари",
            ],
            ["Должности", "Роль, выданная должности, действует на всех, у кого она указана"],
            ["Сеть клубов", "Бренды и клубы: город, свой или франшиза, собственники"],
          ]}
        />
      </Block>
      <Tip>
        Перевели человека в другой отдел — его роли, проекты и чаты этого отдела изменятся сами.
        Проверьте, какие роли выданы подразделению, до перевода.
      </Tip>
    </>
  );
}

function Log() {
  return (
    <>
      <p className="text-sm leading-relaxed">
        Здесь видно, кто, когда и кому выдал или снял права, изменил роль или структуру. Записи
        нельзя удалить.
      </p>
      <Facts
        items={[
          ["Люди", "Добавлены, заблокированы, изменены"],
          ["Роли", "Что изменилось в самих ролях"],
          ["Назначения и личные права", "Кому что выдали и сняли"],
          ["Структура и сеть", "Подразделения, должности, клубы"],
        ]}
      />
    </>
  );
}

function Bases() {
  return (
    <>
      <Block title="Новая база знаний">
        <Steps
          items={[
            "Нажмите «Новая база», дайте название, иконку и цвет.",
            <>
              Откройте к ней доступ: «Роли» → право <b>«База знаний»</b> → «Просмотр» или «Правка».
              Можно выдать все базы сразу, вместе с будущими.
            </>,
            "Создайте разделы и статьи в самой базе.",
          ]}
        />
      </Block>
      <Block title="Порядок и место">
        <p className="text-sm leading-relaxed">
          Порядок баз меняется перетаскиванием — в нём же они стоят вкладками у сотрудников. Блок
          «Место» показывает, сколько занимают файлы.
        </p>
      </Block>
      <Tip>
        Отдельный раздел или статью можно открыть только части людей — это делается в самой базе:
        «⋯» → «Кто видит…».
      </Tip>
    </>
  );
}

function Speed() {
  return (
    <>
      <Facts
        items={[
          ["Страницы", "Как быстро они открываются у людей — отдельно на телефоне и компьютере"],
          ["Запросы", "Какие обращения к базе самые медленные"],
          ["Ошибки", "Что сломалось, на какой странице и в какой версии портала"],
        ]}
      />
      <Tip>
        Смотрите сюда после обновления портала: новая ошибка у многих людей — повод сообщить
        разработчику.
      </Tip>
    </>
  );
}

function Messengers() {
  return (
    <>
      <Block title="Подключить бота">
        <Steps
          items={[
            "Создайте бота в Telegram или MAX и скопируйте его токен.",
            "Вставьте токен, включите бота и нажмите «Проверить».",
            "Сотрудники подключатся сами: «Уведомления» → «Настройки» → «Мессенджеры».",
          ]}
        />
      </Block>
      <Facts
        items={[
          ["Шлюз Telegram", "Необязательный адрес-посредник, если Telegram с сервера недоступен"],
          ["Кто вошёл в ботов", "Список сотрудников; ненужное подключение можно отключить"],
        ]}
      />
      <Tip>Токен бота — как пароль: не отправляйте его в чатах.</Tip>
    </>
  );
}

function Questions() {
  return (
    <Faq
      items={[
        [
          "Сотрудник не видит раздел",
          "Откройте его карточку: там итоговые права и роли, из которых они получены. Нужного права нет — добавьте роль или личное право.",
        ],
        [
          "Человек не может войти",
          "Проверьте почту в карточке, статус и «Доступ до». После 10 неверных паролей подряд вход по логину закрывается на 15 минут — код на почту продолжает работать.",
        ],
        [
          "Когда начинают действовать новые права?",
          "Сразу. Если меню у человека не изменилось, пусть обновит страницу.",
        ],
        [
          "Почему я не могу выдать роль?",
          "В ней есть права, которых нет у вас, или клубы, где вы не управляете людьми. Попросите суперадминистратора.",
        ],
      ]}
    />
  );
}

export const topics: HelpTopic[] = [
  {
    id: "people",
    title: "Пользователи",
    lead: "Кто может войти в портал и что ему открыто.",
    icon: Users,
    pages: ["/access", "/access/users"],
    visible: opens("/access"),
    Body: People,
  },
  {
    id: "roles",
    title: "Роли и права",
    lead: "Один раз собрали набор прав — выдаёте его людям, отделам и должностям.",
    icon: ShieldCheck,
    pages: ["/access/roles"],
    visible: opens("/access/roles"),
    Body: Roles,
  },
  {
    id: "structure",
    title: "Оргструктура",
    lead: "Отделы, должности и клубы сети.",
    icon: Network,
    pages: ["/access/structure"],
    visible: opens("/access/structure"),
    Body: Structure,
  },
  {
    id: "log",
    title: "Журнал",
    lead: "История всех изменений доступа.",
    icon: History,
    pages: ["/access/log"],
    visible: opens("/access/log"),
    Body: Log,
  },
  {
    id: "bases",
    title: "Базы знаний",
    lead: "Завести базу и открыть её людям.",
    icon: BookOpen,
    pages: ["/kb-bases"],
    visible: opens("/kb-bases"),
    Body: Bases,
  },
  {
    id: "speed",
    title: "Скорость и ошибки",
    lead: "Как портал работает у людей на самом деле.",
    icon: BarChart3,
    pages: ["/portal-speed"],
    visible: opens("/portal-speed"),
    Body: Speed,
  },
  {
    id: "messengers",
    title: "Мессенджеры",
    lead: "Боты, которые присылают копии уведомлений в Telegram и MAX.",
    icon: MessageCircle,
    pages: ["/messengers"],
    visible: opens("/messengers"),
    Body: Messengers,
  },
  {
    id: "faq",
    title: "Вопросы и ответы",
    lead: "О чём спрашивают чаще всего.",
    icon: HelpCircle,
    Body: Questions,
  },
];
