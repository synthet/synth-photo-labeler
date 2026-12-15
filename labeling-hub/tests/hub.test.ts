import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { listAnnotationsAfter, listAnnotationsSince, openDb, storeAnnotations, upsertBatch } from '../src/db.js';
import type { AnnotationEvent } from '../src/types.js';

function event(id: string, createdAt: string, extra: Partial<AnnotationEvent> = {}): AnnotationEvent {
  return {
    annotationId: id,
    taskId: 't',
    experimentId: 'x',
    schemaVersion: 1,
    answer: { choice: 'A' },
    client: { deviceId: 'd', appVersion: '1' },
    interaction: { durationMs: 1 },
    createdAt,
    ...extra,
  };
}

function retraction(id: string, createdAt: string, of: string) {
  return event(id, createdAt, { answer: { retracted: true }, supersedesAnnotationId: of });
}

const ids = (page: { annotations: AnnotationEvent[] }) => page.annotations.map((a) => a.annotationId);

function hubWithTask() {
  const db = openDb(':memory:');
  upsertBatch({
    id: 'b',
    experimentId: 'x',
    mode: 'binary',
    question: '?',
    schemaVersion: 1,
    config: { choices: ['A', 'B'] },
    tasks: [{ id: 't' }],
  } as unknown as Parameters<typeof upsertBatch>[0]);
  const state = () => (db.prepare("SELECT state FROM tasks WHERE id = 't'").get() as { state: string }).state;
  return { db, state };
}

test('late and equal-time uploads are pulled once, in order of arrival', () => {
  const db = openDb(':memory:');
  storeAnnotations([event('a', '12')]);
  const first = listAnnotationsAfter(0, 500);
  assert.deepEqual(ids(first), ['a']);

  assert.deepEqual(storeAnnotations([event('b', '11'), event('c', '12'), event('c', '12')]), {
    inserted: 2,
    duplicate: 1,
  });
  const second = listAnnotationsAfter(first.next_seq, 500);
  assert.deepEqual(ids(second), ['b', 'c']);
  assert.ok(second.annotations[0].receivedAt);
  // The timestamp pull misses both of them.
  assert.deepEqual(listAnnotationsSince('12'), []);

  const done = listAnnotationsAfter(second.next_seq, 500);
  assert.deepEqual(done, { annotations: [], next_seq: second.next_seq });
  db.close();
});

test('the hub stamps its own order over anything the phone sends', () => {
  const db = openDb(':memory:');
  storeAnnotations([{ ...event('a', '12'), seq: 999, receivedAt: 'never' } as AnnotationEvent]);
  const [stored] = listAnnotationsAfter(0, 500).annotations;
  assert.equal(stored.seq, 1);
  assert.notEqual(stored.receivedAt, 'never');
  db.close();
});

test('a withdrawal reopens the task and a new answer closes it', () => {
  const { db, state } = hubWithTask();
  storeAnnotations([event('a', '1')]);
  assert.equal(state(), 'COMPLETED');
  storeAnnotations([retraction('r', '2', 'a')]);
  assert.equal(state(), 'LEASED');
  storeAnnotations([event('b', '3', { supersedesAnnotationId: 'r' })]);
  assert.equal(state(), 'COMPLETED');
  assert.deepEqual(ids(listAnnotationsAfter(0, 500)), ['a', 'r', 'b']);
  db.close();
});

test('withdrawing one of two answers leaves the task done, whatever arrives first', () => {
  const { db, state } = hubWithTask();
  storeAnnotations([event('a', '1'), event('b', '1')]);
  storeAnnotations([retraction('r', '2', 'a')]);
  assert.equal(state(), 'COMPLETED');
  storeAnnotations([retraction('s', '2', 'b')]);
  assert.equal(state(), 'LEASED');
  // The answer withdrawn by "u" arrives after the withdrawal.
  storeAnnotations([retraction('u', '3', 'late'), event('late', '2')]);
  assert.equal(state(), 'LEASED');
  db.close();
});

test('a withdrawal of an answer the hub lost does not block the events sent with it', () => {
  const { db, state } = hubWithTask();
  assert.deepEqual(storeAnnotations([retraction('r', '2', 'lost'), event('a', '3')]), {
    inserted: 2,
    duplicate: 0,
  });
  assert.equal(state(), 'COMPLETED');
  db.close();
});

test('an older database gets its arrival order once, and paging survives a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'labeling-hub-'));
  const path = join(dir, 'hub.db');
  let db = openDb(path);
  try {
    db.exec('DROP TABLE arrivals');
    const insert = db.prepare("INSERT INTO annotations VALUES (?, 't', 'b', ?, ?)");
    for (const old of [event('old', '9'), retraction('old-undo', '8', 'old')]) {
      insert.run(old.annotationId, JSON.stringify(old), old.createdAt);
    }
    db.close();

    db = openDb(path);
    storeAnnotations(Array.from({ length: 3 }, (_, i) => event(`new-${i}`, '1')));
    const first = listAnnotationsAfter(0, 3);
    assert.deepEqual(ids(first), ['old', 'old-undo', 'new-0']);
    assert.equal(first.annotations[0].receivedAt, undefined);
    assert.equal(first.annotations[1].supersedesAnnotationId, 'old');
    db.close();

    db = openDb(path);
    assert.deepEqual(ids(listAnnotationsAfter(first.next_seq, 3)), ['new-1', 'new-2']);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
