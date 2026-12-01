import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesView, filterTasks, localDateTime, taskId } from '../js/task-model.mjs';
import { TaskStore } from '../js/task-store.mjs';
import { GuestStore } from '../js/guest-store.mjs';

test('guest tasks persist across reloads without any cloud access or account migration', async () => {
  const storage = memory();
  const noCloud = { from() { throw new Error('Guest must not access cloud'); } };
  const guest = new TaskStore('local-guest', noCloud, storage, true);
  await guest.load();
  await guest.save(task());
  const reloaded = new TaskStore('local-guest', noCloud, storage, true);
  await reloaded.load();
  assert.equal(reloaded.items.length, 1);
  const account = new TaskStore('account', client([{ data: [] }]), storage);
  await account.load();
  assert.equal(account.items.length, 0);
  assert.equal(JSON.parse(storage.getItem(guest.key)).length, 1);
  await reloaded.remove(reloaded.items[0]);
  assert.equal(reloaded.items.length, 0);
});
test('guest notes and categories persist independently of legacy account data', () => {
  const storage = memory(); storage.setItem('cs_notebook_notes', '[{"id":"legacy"}]');
  const guest = new GuestStore(storage);
  guest.saveNote({ id: 'a', content: 'guest note' });
  guest.write('categories', [{ id: 'custom', name: '课程' }]);
  const reloaded = new GuestStore(storage);
  assert.equal(reloaded.read('notes')[0].content, 'guest note');
  assert.equal(reloaded.read('categories')[0].name, '课程');
  guest.deleteNote('a');
  assert.equal(guest.read('notes').length, 0);
  assert.equal(JSON.parse(storage.getItem('cs_notebook_notes'))[0].id, 'legacy');
});

const task = (fields = {}) => ({ id: 'a', title: '实验', description: '', category: '科研', status: 'todo', priority: 'normal', due_at: null, logs: [], created_at: '2026-10-18T00:00:00Z', version: 1, ...fields });
const memory = () => { const map = new Map(); return { getItem: k => map.get(k) || null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) }; };
test('task IDs do not require secure-context randomUUID', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: array => { for (let i = 0; i < array.length; i++) array[i] = i; return array; } } });
  try { assert.match(taskId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); }
  finally { Object.defineProperty(globalThis, 'crypto', original); }
});
const client = results => ({ from() {
  const q = { then(resolve, reject) { return Promise.resolve(results.shift()).then(resolve, reject); } };
  for (const method of ['select', 'order', 'upsert', 'update', 'insert', 'delete', 'eq', 'single', 'maybeSingle']) q[method] = () => q;
  return q;
} });

test('DDL filters handle local day boundaries, overdue and completed tasks', () => {
  const now = new Date(2026, 9, 18, 12);
  const earlier = task({ due_at: new Date(2026, 9, 18, 10).toISOString() });
  assert.ok(matchesView(earlier, 'today', now));
  assert.ok(matchesView(earlier, 'overdue', now));
  assert.ok(!matchesView({ ...earlier, status: 'done' }, 'overdue', now));
  assert.ok(!matchesView(task(), 'today', now));
  assert.ok(matchesView(task({ due_at: new Date(2026, 9, 19, 12).toISOString() }), 'soon', now));
  assert.equal(localDateTime(earlier.due_at), '2026-10-18T10:00');
});
test('search includes journals; sorting puts dated tasks first and done tasks last', () => {
  const items = [task({ id: 'none' }), task({ id: 'due', due_at: '2026-10-20T12:00:00Z', logs: [{ content: '环境配置完成' }] }), task({ id: 'done', status: 'done', due_at: '2026-10-01T00:00:00Z' })];
  assert.deepEqual(filterTasks(items, { view: 'all' }).map(t => t.id), ['due', 'none', 'done']);
  assert.deepEqual(filterTasks(items, { query: '环境', category: '科研' }).map(t => t.id), ['due']);
});
test('missing table enables per-account local storage and detects stale writes', async () => {
  const storage = memory();
  const store = new TaskStore('user-a', client([{ error: { code: 'PGRST205' } }]), storage);
  await store.load();
  assert.ok(store.local);
  await store.save(task());
  const old = store.items[0];
  await store.save({ ...old, title: '更新' }, old);
  await assert.rejects(store.save({ ...old, title: '过期修改' }, old), /另一窗口/);
  assert.equal(store.items[0].title, '更新');
  const other = new TaskStore('user-b', client([{ error: { code: 'PGRST205' } }]), storage);
  await other.load();
  assert.equal(other.items.length, 0);
});
test('network errors do not silently enable local mode', async () => {
  const store = new TaskStore('u', client([{ error: new Error('network') }]), memory());
  await assert.rejects(store.load(), /network/);
  assert.equal(store.local, false);
});
test('cloud conflicts and failed saves preserve the in-memory record', async () => {
  const store = new TaskStore('u', client([{ data: null }, { error: new Error('offline') }]), memory());
  const old = task(); store.items = [old];
  await assert.rejects(store.save({ ...old, title: 'new' }, old), /另一设备/);
  assert.equal(store.items[0], old);
  await assert.rejects(store.save({ ...old, title: 'new' }, old), /offline/);
  assert.equal(store.items[0], old);
});
test('migration keeps local data on failure and clears only after cloud read succeeds', async () => {
  const storage = memory(); storage.setItem('workspace_tasks_v1:u', JSON.stringify([task()]));
  const store = new TaskStore('u', client([{ data: [] }, { error: new Error('upload failed') }]), storage);
  await assert.rejects(store.load(), /upload failed/);
  assert.ok(storage.getItem(store.key));
  store.client = client([{ data: [] }, {}, { data: [task()] }]);
  await store.load();
  assert.equal(storage.getItem(store.key), null);
  assert.equal(store.items.length, 1);
  assert.equal(store.local, false);
});
test('storage quota failure does not mark a task saved', async () => {
  const storage = memory(); storage.setItem = () => { throw new Error('quota'); };
  const store = new TaskStore('u', client([]), storage); store.local = true;
  await assert.rejects(store.save(task()), /quota/);
  assert.equal(store.items.length, 0);
});

test('calendar starts on Monday and includes all December dates', () => {
  const cells = monthCells(new Date(2026, 11, 15));
  assert.equal(dateKey(cells[0]), '2026-11-30');
  assert.equal(dateKey(cells.at(-1)), '2027-01-03');
  assert.equal(cells.filter(day => day.getMonth() === 11).length, 31);
});

test('48-hour deadlines override the in-progress color; completed tasks remain completed', () => {
  const now = new Date('2026-12-01T08:00:00Z');
  const task = { status: 'doing', due_at: '2026-12-03T08:00:00Z' };
  assert.equal(calendarStatus(task, now), 'soon');
  assert.equal(calendarStatus({ ...task, due_at: '2026-12-03T08:00:01Z' }, now), 'doing');
  assert.equal(calendarStatus({ ...task, due_at: '2026-11-30T08:00:00Z' }, now), 'overdue');
  assert.equal(calendarStatus({ ...task, status: 'done' }, now), 'done');
});
import { calendarStatus, dateKey, monthCells } from '../js/task-calendar.mjs';
