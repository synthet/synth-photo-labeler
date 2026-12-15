/** The phone's queries, run on better-sqlite3 because expo-sqlite only runs inside the app. */
import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { migrateDatabase } from '../../src/db/migrations.js';
import {
  markOutboxFailed,
  markOutboxSynced,
  saveAnnotation,
  takeOutboxPage,
  undoLastAnnotation,
} from '../../src/db/repository.js';

type Phone = Parameters<typeof saveAnnotation>[0];
type Event = Parameters<typeof saveAnnotation>[1];

async function phone() {
  const sql = new Database(':memory:');
  const db = {
    execAsync: async (q: string) => sql.exec(q),
    runAsync: async (q: string, params: unknown[] = []) => sql.prepare(q).run(...params),
    getFirstAsync: async (q: string, params: unknown[] = []) => sql.prepare(q).get(...params) ?? null,
    getAllAsync: async (q: string, params: unknown[] = []) => sql.prepare(q).all(...params),
    withTransactionAsync: async (work: () => Promise<void>) => {
      sql.exec('BEGIN');
      try {
        await work();
        sql.exec('COMMIT');
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as Phone;
  await migrateDatabase(db);
  sql.exec(`INSERT INTO batches VALUES ('b','x','binary','?',1,'{}',NULL,NULL,2,0,'0','0');
    INSERT INTO tasks VALUES ('t','b','{"id":"t"}','pending',0), ('u','b','{"id":"u"}','pending',1);`);
  const value = (q: string) => sql.prepare(q).pluck().get();
  return { sql, db, value };
}

function answer(id: string, taskId = 't'): Event {
  return {
    annotationId: id,
    taskId,
    experimentId: 'x',
    schemaVersion: 1,
    answer: { choice: 'A' },
    client: { deviceId: 'd', appVersion: '1' },
    interaction: { durationMs: 1 },
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

const take = async (db: Phone, limit?: number) =>
  (await takeOutboxPage(db, limit)).map((row) => JSON.parse(row.payloadJson) as Event);

test('an answer, its upload and the task status are saved together or not at all', async () => {
  const { sql, db, value } = await phone();
  sql.exec("CREATE TRIGGER broken BEFORE UPDATE ON batches BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  await assert.rejects(saveAnnotation(db, answer('a'), 'b'), /disk full/);
  assert.equal(value('SELECT count(*) FROM annotations'), 0);
  assert.equal(value('SELECT count(*) FROM sync_outbox'), 0);
  assert.equal(value("SELECT status FROM tasks WHERE id = 't'"), 'pending');

  sql.exec('DROP TRIGGER broken');
  await saveAnnotation(db, answer('a'), 'b');
  assert.equal(value("SELECT status FROM tasks WHERE id = 't'"), 'completed');
  assert.equal(value('SELECT completed_tasks FROM batches'), 1);
});

test('overlapping saves, uploads and undos wait for each other', async () => {
  const { db, value } = await phone();
  await Promise.all([
    saveAnnotation(db, answer('a'), 'b'),
    takeOutboxPage(db),
    saveAnnotation(db, answer('c', 'u'), 'b'),
    undoLastAnnotation(db, 'b', 'undo-c'),
  ]);
  assert.equal(value('SELECT group_concat(id) FROM annotations'), 'a');
  assert.equal(value('SELECT group_concat(id) FROM sync_outbox'), 'a');
});

test('long offline periods never stop an upload, and old failures do not hold back new answers', async () => {
  const { sql, db } = await phone();
  const insert = sql.prepare("INSERT INTO sync_outbox VALUES (?, 'annotation', ?, 'failed', 8, 'offline', '0')");
  for (let i = 0; i < 50; i += 1) insert.run(`old-${i}`, JSON.stringify(answer(`old-${i}`)));
  await saveAnnotation(db, answer('new'), 'b');
  const page = await take(db);
  assert.equal(page.length, 50);
  assert.equal(page[0].annotationId, 'new');
  assert.equal(page[1].annotationId, 'old-0');
});

test('undoing an answer that was never sent leaves nothing to send', async () => {
  const { db, value } = await phone();
  await saveAnnotation(db, answer('a'), 'b');
  assert.deepEqual(await undoLastAnnotation(db, 'b', 'undo-a'), { id: 't' });
  assert.deepEqual(await take(db), []);
  assert.equal(value('SELECT completed_tasks FROM batches'), 0);
});

for (const [name, upload] of [
  ['confirmed', (db: Phone) => markOutboxSynced(db, 'a')],
  ['in flight', async () => {}],
  ['failed, which may have reached the hub', (db: Phone) => markOutboxFailed(db, 'a', 'timeout')],
] as const) {
  test(`undoing an answer whose upload is ${name} withdraws it`, async () => {
    const { db, value } = await phone();
    await saveAnnotation(db, answer('a'), 'b');
    await takeOutboxPage(db);
    await upload(db);
    await undoLastAnnotation(db, 'b', 'undo-a');
    const withdrawal = (await take(db)).find((e) => e.annotationId === 'undo-a');
    assert.equal(withdrawal?.supersedesAnnotationId, 'a');
    assert.deepEqual(withdrawal?.answer, { retracted: true });
    assert.equal(value("SELECT status FROM tasks WHERE id = 't'"), 'pending');
  });
}

test('undoing an answer synced by an earlier app version withdraws it', async () => {
  const { sql, db } = await phone();
  await saveAnnotation(db, answer('a'), 'b');
  // Earlier versions counted only failed attempts.
  sql.exec("UPDATE sync_outbox SET sync_state = 'synced', attempts = 0");
  await undoLastAnnotation(db, 'b', 'undo-a');
  assert.deepEqual((await take(db)).map((e) => e.annotationId), ['undo-a']);
});

test('a new answer after an undo replaces the withdrawal', async () => {
  const { db } = await phone();
  await saveAnnotation(db, answer('a'), 'b');
  await takeOutboxPage(db);
  await undoLastAnnotation(db, 'b', 'undo-a');
  await saveAnnotation(db, answer('b2'), 'b');
  await saveAnnotation(db, answer('c', 'u'), 'b');
  const sent = await take(db);
  assert.equal(sent.find((e) => e.annotationId === 'b2')?.supersedesAnnotationId, 'undo-a');
  assert.equal(sent.find((e) => e.annotationId === 'c')?.supersedesAnnotationId, undefined);
});

test('a late failure does not undo a confirmed upload', async () => {
  const { db, value } = await phone();
  await saveAnnotation(db, answer('a'), 'b');
  await takeOutboxPage(db);
  await markOutboxSynced(db, 'a');
  await markOutboxFailed(db, 'a', 'second worker timed out');
  assert.equal(value('SELECT sync_state FROM sync_outbox'), 'synced');
});
