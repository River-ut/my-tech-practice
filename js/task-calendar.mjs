import { localDateTime } from './task-model.mjs';

export const dateKey = (value) => localDateTime(value).slice(0, 10);

export function monthCells(month) {
  const year = month.getFullYear();
  const index = month.getMonth();
  const first = new Date(year, index, 1);
  const offset = (first.getDay() + 6) % 7;
  const days = new Date(year, index + 1, 0).getDate();
  const length = Math.ceil((offset + days) / 7) * 7;
  return Array.from({ length }, (_, i) => new Date(year, index, i - offset + 1));
}

export function calendarStatus(task, now = new Date()) {
  if (task.status === 'done') return 'done';
  if (task.due_at) {
    const remaining = Date.parse(task.due_at) - now.getTime();
    if (remaining < 0) return 'overdue';
    if (remaining <= 48 * 60 * 60 * 1000) return 'soon';
  }
  return task.status === 'doing' ? 'doing' : 'todo';
}
