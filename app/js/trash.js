// The recycle bin: everything the sofer deletes (checks, customers, mezuzot, letters, rules…) is kept here first,
// so it can be brought back. It empties itself after a month (the sofer can change how long in Settings).
import * as db from './db.js';

export const DEFAULT_DAYS = 30;
export async function trashDays() { return (await db.get('trashDays')) ?? DEFAULT_DAYS; }
export async function setTrashDays(d) { await db.set('trashDays', Number(d) || DEFAULT_DAYS); await purgeTrash(); }
/** Put something in the bin. kind: 'scan' | 'customer' | 'item' | 'rule' | 'samples' | 'review' | 'badcuts' | 'model' | 'marks' */
export async function toTrash(kind, label, data) {
  try { await db.add('trash', { kind, label: String(label || '').slice(0, 200), data, date: Date.now() }); } catch { /* the deletion still happens */ }
}
export async function trashList() { return (await db.all('trash')).sort((a, b) => b.date - a.date); }
export async function forget(id) { await db.del('trash', id); }
export async function emptyTrash() { await db.clear('trash'); }
/** Things older than the keep time are deleted forever. */
export async function purgeTrash() {
  const until = Date.now() - (await trashDays()) * 864e5;
  for (const t of await db.all('trash')) if (t.date < until) await db.del('trash', t.id);
}
