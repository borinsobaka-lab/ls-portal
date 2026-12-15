/**
 * Тесты миниатюр картинок в чатах и задачах
 * (db/migrations/2026-12-15_zzz_image_thumbs.sql): вложение с миниатюрой и
 * размерами принимается, чужой путь миниатюры отбрасывается (файл принят);
 * миниатюру читают те же, кто читает файл, — и там, куда сообщение
 * переслали; уборка не трогает миниатюру, пока есть сообщение, отложенное
 * сообщение или файл задачи, и стирает её вместе с файлом.
 *
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;
class Rollback extends Error {}

describe.skipIf(!url)("миниатюры картинок (база)", () => {
  let db: SQL;

  beforeAll(() => {
    db = new SQL(url!);
  });
  afterAll(async () => {
    await db.close();
  });

  async function scenario(fn: (tx: Tx) => Promise<void>) {
    try {
      await db.begin(async (tx) => {
        await fn(tx as unknown as Tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  }

  let studio: string | null = null;
  async function staff(tx: Tx, name: string): Promise<string> {
    if (!studio) {
      const [{ id }] =
        await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
      studio = id;
    }
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    await tx`insert into user_roles (user_id, studio_id, role) values (${id}, ${studio}, 'admin'::app_role)`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studio}, ${name}, 'x@example.com')
             on conflict (id) do update set full_name = excluded.full_name`;
    return id as string;
  }

  async function as(tx: Tx, userId: string) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', ${userId}::text, true)`;
    await tx`set local role authenticated`;
  }
  async function asServer(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
  }

  async function three(tx: Tx) {
    studio = null;
    await asServer(tx);
    await tx`delete from storage_purge_queue`;
    const a = await staff(tx, "Анна");
    const b = await staff(tx, "Борис");
    const c = await staff(tx, "Вера");
    return { a, b, c };
  }

  /** Файл в бакете (как его оставил бы Storage), по умолчанию — вчерашний. */
  async function object(tx: Tx, bucket: string, name: string, daysAgo = 1) {
    await asServer(tx);
    await tx`insert into storage.objects (bucket_id, name, created_at)
             values (${bucket}, ${name}, now() - make_interval(days => ${daysAgo}))`;
  }

  /** Что сервер стёр бы сейчас (очередь разбирается; стёртое уходит из бакета, как у Storage). */
  async function purge(tx: Tx): Promise<string[]> {
    await asServer(tx);
    const rows = (await tx`select bucket_id, name from storage_purge_due(1000)`) as {
      bucket_id: string;
      name: string;
    }[];
    for (const r of rows) {
      await tx`delete from storage.objects where bucket_id = ${r.bucket_id} and name = ${r.name}`;
    }
    return rows.map((r) => `${r.bucket_id}:${r.name}`).sort();
  }

  type Att = {
    path: string;
    name: string;
    mime: string;
    size?: number;
    width?: number;
    height?: number;
    thumb?: string;
    voice?: boolean;
  };
  /** Фото с миниатюрой рядом: `<папка>/<uuid>.webp` и `<папка>/<uuid>.thumb.webp`. */
  const photo = (folder: string, extra: Record<string, unknown> = {}) => {
    const id = crypto.randomUUID();
    return {
      path: `${folder}/${id}.webp`,
      name: "снимок.webp",
      mime: "image/webp",
      size: 350_000,
      width: 2000,
      height: 1500,
      thumb: `${folder}/${id}.thumb.webp`,
      ...extra,
    };
  };
  const send = async (tx: Tx, chat: string, files: unknown[]) => {
    const [{ m }] = await tx`select chat_send(${chat}, null, '', null, ${files}::jsonb) as m`;
    return m as { id: string; attachments: Att[] };
  };
  const gc = async (tx: Tx) => {
    await asServer(tx);
    const rows = (await tx`select bucket_id, name from storage_gc_candidates(5000)`) as {
      bucket_id: string;
      name: string;
    }[];
    return rows.map((r) => `${r.bucket_id}:${r.name}`);
  };
  const allowed = async (tx: Tx, fn: "chat_file_allowed" | "task_file_allowed", name: string) => {
    const [{ ok }] =
      fn === "chat_file_allowed"
        ? await tx`select chat_file_allowed(${name}) as ok`
        : await tx`select task_file_allowed(${name}) as ok`;
    return ok as boolean;
  };

  test("чат: миниатюра и размеры принимаются", async () => {
    await scenario(async (tx) => {
      const { a, b } = await three(tx);
      await as(tx, a);
      const [{ id: ab }] = await tx`select chat_open_direct(${b}) as id`;
      const file = photo(ab);
      const m = await send(tx, ab, [file]);
      expect(m.attachments[0]).toEqual(file);
      // Дробные размеры округляются.
      const m2 = await send(tx, ab, [photo(ab, { width: 1999.6, height: 1500.2 })]);
      expect(m2.attachments[0].width).toBe(2000);
      expect(m2.attachments[0].height).toBe(1500);
    });
  });

  test("чат: чужой и неверный путь миниатюры отбрасывается, файл принят", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      await as(tx, a);
      const [{ id: ab }] = await tx`select chat_open_direct(${b}) as id`;
      const [{ id: ac }] = await tx`select chat_open_direct(${c}) as id`;
      const base = photo(ab);
      const bad: unknown[] = [
        `${ac}/${crypto.randomUUID()}.thumb.webp`, // папка другого чата
        `${ab}/sub/x.thumb.webp`, // глубже папки файла
        `${ab}/../${ac}/x.thumb.webp`,
        base.path, // сам файл
        `${ab}/`,
        "",
        42,
        null,
        `${ab}/${"x".repeat(600)}.webp`,
      ];
      for (const thumb of bad) {
        const m = await send(tx, ab, [{ ...base, thumb }]);
        expect(m.attachments[0].path).toBe(base.path);
        expect(m.attachments[0].thumb).toBeUndefined();
      }
      // Миниатюра — только у картинки.
      const pdf = await send(tx, ab, [{ ...base, name: "договор.pdf", mime: "application/pdf" }]);
      expect(pdf.attachments[0].thumb).toBeUndefined();
      // Размеры вне разумного — без них.
      const huge = await send(tx, ab, [photo(ab, { width: 0, height: 5_000_000 })]);
      expect(huge.attachments[0].width).toBeUndefined();
      expect(huge.attachments[0].height).toBeUndefined();
      expect(huge.attachments[0].thumb).toBeDefined();
      const text = await send(tx, ab, [photo(ab, { width: "2000", height: "x" })]);
      expect(text.attachments[0].width).toBeUndefined();
    });
  });

  test("чат: голосовое и прежние вложения — как раньше", async () => {
    await scenario(async (tx) => {
      const { a, b } = await three(tx);
      await as(tx, a);
      const [{ id: ab }] = await tx`select chat_open_direct(${b}) as id`;
      const voice = {
        path: `${ab}/${crypto.randomUUID()}.webm`,
        name: "Голосовое.webm",
        mime: "audio/webm",
        size: 9000,
        voice: true,
        duration: 12.34,
        waveform: [0, 50, 100],
        thumb: `${ab}/x.thumb.webp`,
      };
      const m = await send(tx, ab, [voice]);
      expect(m.attachments[0]).toEqual({
        path: voice.path,
        name: voice.name,
        mime: voice.mime,
        size: 9000,
        voice: true,
        duration: 12.3,
        waveform: [0, 50, 100],
      } as unknown as Att);
      // Старое сообщение: картинка без миниатюры.
      const old = { path: `${ab}/old.jpg`, name: "old.jpg", mime: "image/jpeg", size: 4_000_000 };
      expect((await send(tx, ab, [old])).attachments[0]).toEqual(old);
      // Отложенное проходит те же проверки.
      const file = photo(ab);
      const at = new Date(Date.now() + 3600_000).toISOString();
      const [{ s }] =
        await tx`select chat_schedule(${ab}, null, '', ${at}::timestamptz, null, ${[{ ...file }, { ...photo(ab), thumb: "чужое/x.webp" }]}::jsonb) as s`;
      expect(s.attachments[0].thumb).toBe(file.thumb);
      expect(s.attachments[1].thumb).toBeUndefined();
    });
  });

  test("чат: миниатюру читают те же, кто читает файл, — и после пересылки", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      await as(tx, a);
      const [{ id: ab }] = await tx`select chat_open_direct(${b}) as id`;
      const [{ id: ac }] = await tx`select chat_open_direct(${c}) as id`;
      const file = photo(ab);
      const m = await send(tx, ab, [file]);
      await as(tx, b);
      expect(await allowed(tx, "chat_file_allowed", file.thumb)).toBe(true);
      await as(tx, c);
      expect(await allowed(tx, "chat_file_allowed", file.path)).toBe(false);
      expect(await allowed(tx, "chat_file_allowed", file.thumb)).toBe(false);
      await as(tx, a);
      await tx`select chat_forward(${[m.id]}::uuid[], ${[ac]}::uuid[])`;
      await asServer(tx);
      const [fwd] = await tx`select id, attachments from chat_messages where chat_id = ${ac}`;
      expect(fwd.attachments[0].thumb).toBe(file.thumb);
      await as(tx, c);
      expect(await allowed(tx, "chat_file_allowed", file.path)).toBe(true);
      expect(await allowed(tx, "chat_file_allowed", file.thumb)).toBe(true);
      // Писать в чужую папку пересылка не даёт.
      const [{ w }] = await tx`select chat_file_allowed(${file.thumb}, true) as w`;
      expect(w).toBe(false);
      // Пересланное удалили — снова закрыто.
      await as(tx, a);
      await tx`select chat_delete_message(${fwd.id})`;
      await as(tx, c);
      expect(await allowed(tx, "chat_file_allowed", file.thumb)).toBe(false);
    });
  });

  test("чат: миниатюра уходит с сообщением, пересылка держит и файл, и миниатюру", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      await as(tx, a);
      const [{ id: ab }] = await tx`select chat_open_direct(${b}) as id`;
      const [{ id: ac }] = await tx`select chat_open_direct(${c}) as id`;
      const own = photo(ab);
      const shared = photo(ab);
      for (const f of [own, shared]) {
        await object(tx, "chat-files", f.path, 30);
        await object(tx, "chat-files", f.thumb, 30);
      }
      await as(tx, a);
      const m1 = await send(tx, ab, [own]);
      const m2 = await send(tx, ab, [shared]);
      await tx`select chat_forward(${[m2.id]}::uuid[], ${[ac]}::uuid[])`;

      // Пока сообщения есть — суточная уборка не трогает ни файл, ни миниатюру.
      const before = await gc(tx);
      for (const f of [own, shared]) {
        expect(before).not.toContain(`chat-files:${f.path}`);
        expect(before).not.toContain(`chat-files:${f.thumb}`);
      }

      await as(tx, a);
      await tx`select chat_delete_message(${m1.id})`;
      await tx`select chat_delete_message(${m2.id})`;
      expect(await purge(tx)).toEqual([`chat-files:${own.path}`, `chat-files:${own.thumb}`].sort());
      // Пересланную копию удалили — уходят и они.
      await asServer(tx);
      const [fwd] = await tx`select id from chat_messages where chat_id = ${ac}`;
      await as(tx, a);
      await tx`select chat_delete_message(${fwd.id})`;
      expect(await purge(tx)).toEqual(
        [`chat-files:${shared.path}`, `chat-files:${shared.thumb}`].sort(),
      );
    });
  });

  test("чат: миниатюра без сообщения — мусор для суточной уборки; отложенное её держит", async () => {
    await scenario(async (tx) => {
      const { a, b } = await three(tx);
      await as(tx, a);
      const [{ id: ab }] = await tx`select chat_open_direct(${b}) as id`;
      const lost = photo(ab);
      const later = photo(ab);
      for (const f of [lost, later]) {
        await object(tx, "chat-files", f.path, 30);
        await object(tx, "chat-files", f.thumb, 30);
      }
      await as(tx, a);
      const at = new Date(Date.now() + 3600_000).toISOString();
      const [{ s }] =
        await tx`select chat_schedule(${ab}, null, '', ${at}::timestamptz, null, ${[later]}::jsonb) as s`;
      const names = await gc(tx);
      expect(names).toContain(`chat-files:${lost.path}`);
      expect(names).toContain(`chat-files:${lost.thumb}`);
      expect(names).not.toContain(`chat-files:${later.path}`);
      expect(names).not.toContain(`chat-files:${later.thumb}`);
      // Отложенное отменили — файл и миниатюра уходят.
      await as(tx, a);
      await tx`select chat_scheduled_delete(${s.id})`;
      expect(await purge(tx)).toEqual(
        [`chat-files:${later.path}`, `chat-files:${later.thumb}`].sort(),
      );
    });
  });

  test("задача: миниатюра файла — в карточке, читают участники, чужой путь отброшен", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      const common = photo(`new/${a}`);
      await as(tx, a);
      const [{ r }] = await tx`select task_create(${{
        title: "Макет вывески",
        assignees: [b],
        files: [common],
      }}::jsonb) as r`;
      const task = r.tasks[0] as { id: string; number: number };
      const card = async () => {
        const [{ t }] = await tx`select task_get(${task.number}) as t`;
        return t as { files: (Att & { id: string })[] };
      };
      expect((await card()).files[0].thumb).toBe(common.thumb);
      expect((await card()).files[0].width).toBe(2000);

      // Исполнитель читает и файл постановки, и его миниатюру; посторонний — нет.
      await as(tx, b);
      expect(await allowed(tx, "task_file_allowed", common.path)).toBe(true);
      expect(await allowed(tx, "task_file_allowed", common.thumb)).toBe(true);
      await as(tx, c);
      expect(await allowed(tx, "task_file_allowed", common.thumb)).toBe(false);

      // В папке задачи: верная миниатюра, чужая, у не картинки.
      await as(tx, b);
      const good = photo(task.id);
      const foreign = photo(task.id, { thumb: `new/${a}/x.thumb.webp` });
      const nested = photo(task.id, { thumb: `${task.id}/sub/x.thumb.webp` });
      const pdf = photo(task.id, { name: "смета.pdf", mime: "application/pdf" });
      await tx`select task_file_add(${task.id}, ${[good, foreign, nested, pdf]}::jsonb)`;
      const files = (await card()).files;
      const thumbOf = (path: string) => files.find((f) => f.path === path)?.thumb ?? null;
      expect(files).toHaveLength(5);
      expect(thumbOf(good.path)).toBe(good.thumb);
      expect(thumbOf(foreign.path)).toBeNull();
      expect(thumbOf(nested.path)).toBeNull();
      expect(thumbOf(pdf.path)).toBeNull();
      // Старый файл без миниатюры — как раньше.
      await tx`select task_file_add(${task.id}, ${[{ path: `${task.id}/old.jpg`, name: "old.jpg", mime: "image/jpeg", size: 5 }]}::jsonb)`;
      expect((await card()).files.find((f) => f.name === "old.jpg")?.thumb ?? null).toBeNull();
    });
  });

  test("задача: миниатюра уходит с файлом, файл постановки держат другие задачи", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      const common = photo(`new/${a}`);
      await object(tx, "task-files", common.path, 30);
      await object(tx, "task-files", common.thumb, 30);
      await as(tx, a);
      const [{ r }] = await tx`select task_create(${{
        title: "Брендбук",
        assignees: [b, c],
        mode: "separate",
        files: [common],
      }}::jsonb) as r`;
      const t1 = r.tasks[0].id as string;
      const t2 = r.tasks[1].id as string;
      const own = photo(t1);
      await object(tx, "task-files", own.path, 30);
      await object(tx, "task-files", own.thumb, 30);
      await as(tx, a);
      await tx`select task_file_add(${t1}, ${[own]}::jsonb)`;

      const before = await gc(tx);
      for (const f of [common, own]) {
        expect(before).not.toContain(`task-files:${f.path}`);
        expect(before).not.toContain(`task-files:${f.thumb}`);
      }

      const drop = async (task: string) => {
        await asServer(tx);
        const files = (await tx`select id from task_files where task_id = ${task}`) as {
          id: string;
        }[];
        await as(tx, a);
        for (const f of files) await tx`select task_file_delete(${f.id})`;
      };
      await drop(t1);
      // Общий файл постановки и его миниатюру держит вторая задача.
      expect(await purge(tx)).toEqual([`task-files:${own.path}`, `task-files:${own.thumb}`].sort());
      await drop(t2);
      expect(await purge(tx)).toEqual(
        [`task-files:${common.path}`, `task-files:${common.thumb}`].sort(),
      );
    });
  });

  test("служебные функции закрыты браузеру", async () => {
    await scenario(async (tx) => {
      const { a } = await three(tx);
      await as(tx, a);
      for (const call of [
        () => tx`select storage_thumb_ok('a/b.jpg', 'a/b.thumb.webp')`,
        () => tx`select chat_attachment_paths('[]'::jsonb)`,
      ]) {
        let message = "";
        try {
          await tx`savepoint s`;
          await call();
        } catch (e) {
          message = (e as Error).message;
          await tx`rollback to savepoint s`;
        }
        expect(message).toContain("permission denied");
      }
    });
  });
});
