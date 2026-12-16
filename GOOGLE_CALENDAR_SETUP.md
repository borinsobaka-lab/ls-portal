# Подключение Google Календаря к порталу

Инструкция для браузерного агента (решение владельца 2026-12-16). Цель —
чтобы в портале работала кнопка «Календарь» → «Интеграция» → «Подключить»
(Google Календарь). Код уже на сервере (портал 2.19). Не хватает
OAuth-клиента Google и двух переменных в Coolify. Кратко то же самое —
DEPLOY.md, шаг 21.

| Что                       | Где                                                        |
| ------------------------- | ---------------------------------------------------------- |
| Портал                    | `https://portal.ladyfitpro.ru`                             |
| Coolify                   | `https://coolify.ladyfitpro.ru`                            |
| Google Cloud              | `https://console.cloud.google.com` (Google-аккаунт владельца) |
| Адрес возврата (redirect) | `https://portal.ladyfitpro.ru/api/calendar/google/callback` |
| Доступ (scope)            | `https://www.googleapis.com/auth/calendar`                 |

**Правила**

- Секрет клиента (Client secret) вставлять только в Coolify и в менеджер
  паролей владельца. В отчёт, чат и файлы — только имена переменных.
- Другие переменные в Coolify не трогать. Особенно `ANALYTICS_SECRETS_KEY`:
  им зашифрованы ключи «Аналитики» и доступ сотрудников к Google, новый
  сделал бы их нечитаемыми.
- Кнопку «Publish app» (публикация приложения в Google) **не нажимать** без
  отдельного разрешения владельца: после неё Google требует проверку
  (политика конфиденциальности, видео, до нескольких недель).
- Перед каждым шагом проверить, не сделан ли он уже. Если шаг не получается,
  экран выглядит иначе, чем описано, или Google просит оплату или привязку
  карты — остановиться и написать владельцу, что видно на экране.
- Названия пунктов в Google Cloud меняются: «OAuth consent screen» может
  называться «Google Auth Platform» → «Branding / Audience / Data access /
  Clients». Ищите по смыслу.

---

## Перед началом — спросить у владельца

1. В какой Google-аккаунт входить в Google Cloud (лучше общий рабочий
   аккаунт компании, а не личный).
2. Список почт сотрудников, которые будут подключать Google Календарь
   (пока приложение не опубликовано, подключиться могут только они, до 100
   почт). Как минимум — почта самого владельца для проверки.

## Шаг 1. Проект и Calendar API

1. Открыть `https://console.cloud.google.com`, войти в аккаунт из списка выше.
2. Вверху — выбор проекта. Если есть проект «LadyFitPro» (или проект
   «Аналитики» портала) — выбрать его. Иначе «New project» → название
   `LadyFitPro` → Create → выбрать созданный проект.
3. Меню ☰ → «APIs & Services» → «Library» → найти **Google Calendar API** →
   «Enable». Если кнопка «Manage» — уже включено.

## Шаг 2. Экран согласия (OAuth consent screen)

1. Меню ☰ → «APIs & Services» → «OAuth consent screen» (или «Google Auth
   Platform»). Если просит «Get started» — пройти мастер:
   - App name: `LadyFitPro`
   - User support email: почта владельца из выбора
   - Audience / User type: **External**
   - Contact information: та же почта
   - Согласиться с условиями → Create.
2. «Branding» (если есть): Authorized domains → добавить `ladyfitpro.ru`;
   Application home page — `https://portal.ladyfitpro.ru/about`; Application
   privacy policy link — `https://portal.ladyfitpro.ru/privacy` (обе
   страницы открыты без входа) → Save.
3. «Data access» (или «Scopes») → «Add or remove scopes» → в поле ручного
   ввода вставить `https://www.googleapis.com/auth/calendar` → «Add to
   table» → отметить → Update → Save.
4. «Audience» (или «Test users») → Publishing status должен быть
   **Testing** → «Add users» → вписать все почты из списка владельца →
   Save.

## Шаг 3. OAuth-клиент

1. «Clients» (или «APIs & Services» → «Credentials» → «Create credentials» →
   «OAuth client ID»).
2. Application type: **Web application**, Name: `LadyFitPro portal`.
3. Authorized JavaScript origins — не нужно (оставить пустым).
4. Authorized redirect URIs → «Add URI» → ровно
   `https://portal.ladyfitpro.ru/api/calendar/google/callback`
   (без пробелов и слэша в конце).
5. Create. Откроется окно с **Client ID** и **Client secret** — скопировать
   оба (Client secret потом может быть не виден; если потерян — в клиенте
   «Add secret» и взять новый). Сохранить в менеджер паролей владельца.

## Шаг 4. Переменные в Coolify

1. Открыть `https://coolify.ladyfitpro.ru` → проект портала → ресурс портала
   (Dockerfile `apps/admin/Dockerfile`, домен `portal.ladyfitpro.ru`) →
   «Environment Variables».
2. Добавить (обычные runtime-переменные, **не** «Build Variable»):
   - `GOOGLE_CALENDAR_CLIENT_ID` = Client ID из шага 3
   - `GOOGLE_CALENDAR_CLIENT_SECRET` = Client secret из шага 3
3. Если в том же проекте есть второй ресурс из того же репозитория —
   контейнер фоновых задач (у портала тогда стоит `PUSH_WORKER=off`, DEPLOY.md
   шаг 19), — добавить эти же две переменные и ему.
4. Проверить, что у портала есть переменная `ANALYTICS_SECRETS_KEY`
   (значение не смотреть и не менять). Если её нет — остановиться и
   написать владельцу.
5. Save → «Redeploy» (или «Restart») портала, и фонового контейнера, если
   он есть. Дождаться статуса «Running / Healthy».

## Шаг 5. Проверка

1. Войти в портал `https://portal.ladyfitpro.ru` учётной записью владельца
   (вход — по логину и паролю или по коду из почты; код просить у владельца).
2. Раздел «Календарь» → в меню слева «Интеграция». Надписи «Интеграция с
   Google ещё не настроена на сервере портала» быть не должно, кнопка
   «Подключить» — активная. Если раздела «Календарь» нет — у пользователя
   нет права тестового раздела; написать владельцу.
3. «Подключить» → вход в Google той почтой, что добавлена в Test users.
   Google может показать «Google hasn’t verified this app» → «Continue»
   (или «Дополнительно» → «Перейти на сайт») → разрешить доступ к календарю.
4. Вернуться на портал с сообщением «Google Календарь подключён».
5. Через 1–2 минуты:
   - в меню календаря появилась группа «Google Календарь» с календарями
     Google, на сетке видны их события;
   - создать на портале тестовое событие на завтра «Проверка Google» →
     в Google Календаре (`https://calendar.google.com`) появился календарь
     «LadyFitPro» и в нём это событие (подождать до минуты, обновить);
   - удалить тестовое событие на портале — через минуту оно пропало и в
     Google.

Возможные ошибки:

| Что видно                                            | Что сделать                                                                  |
| ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| Google: «Error 400: redirect_uri_mismatch»           | Сверить адрес в шаге 3.4 буква в букву, сохранить, подождать 5 минут.         |
| Google: «Access blocked … has not completed the Google verification» | Почты нет в Test users (шаг 2.4) — добавить.                       |
| Портал: «Google не выдал постоянный доступ»          | myaccount.google.com → «Безопасность» → «Сторонние приложения» → убрать LadyFitPro → «Подключить» снова. |
| Портал: «Не удалось подключить Google Календарь»     | Проверить переменные шага 4 (нет пробелов), Redeploy, попробовать снова; в логах Coolify портала — строки `[google]`. |

## Отчёт владельцу

Коротко: какой проект Google Cloud использован, что Calendar API включён,
какие почты добавлены в Test users, что переменные
`GOOGLE_CALENDAR_CLIENT_ID` и `GOOGLE_CALENDAR_CLIENT_SECRET` заданы (в
каком ресурсе или двух), результат проверки шага 5. Значения ключей в отчёт
не писать.

Напомнить владельцу: пока приложение в режиме «Testing», подключиться могут
только почты из Test users (до 100); нового сотрудника нужно добавлять туда
же. Чтобы подключались все без списка — публикация приложения и проверка
Google (отдельное решение). Страницы, которые для неё нужны, уже есть:
«О портале» `https://portal.ladyfitpro.ru/about` и «Политика
конфиденциальности» `https://portal.ladyfitpro.ru/privacy`.
