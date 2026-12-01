// Bad cuts and unclear pictures. When the sofer says a piece in "letters to check" is "not a letter / bad cut",
// it is kept here as an example (its shape, the same 32×32 shape the letters are compared by) instead of thrown away.
// In later checks an unsure piece that looks much more like these examples than like the clear letters of the same
// mezuzah is not sent to the review list; when there are many of them, the report asks to take the photo again.
import * as db from './db.js';

const KEY = 'badCuts', MAX = 600, MIN_EXAMPLES = 3;
const newUid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export async function badCuts() { return (await db.get(KEY)) || []; }
export async function badCutCount() { return (await badCuts()).length; }
/** Keep a piece the sofer said is not a letter. Returns its uid (for undo). */
export async function addBadCut(item) {
  if (!item || !item.x) return null;
  const list = await badCuts();
  const rec = { uid: newUid(), x: item.x, view: item.view || null, guess: item.guess || null, why: item.why || null, scanUid: item.scanUid || null, date: Date.now() };
  list.push(rec);
  await db.set(KEY, list.slice(-MAX));
  return rec.uid;
}
export async function removeBadCut(uid) { if (!uid) return; await db.set(KEY, (await badCuts()).filter((r) => r.uid !== uid)); }
export async function clearBadCuts() { await db.set(KEY, []); }

function dist(a, b, best) { // squared distance, stops early when it is already worse than `best`
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; if (s > best) return s; }
  return s;
}
function nearest(x, list, cap = Infinity) {
  let best = cap;
  for (const y of list) if (y && y.length === x.length) { const d = dist(x, y, best); if (d < best) best = d; }
  return best;
}

/**
 * Split the samples of one check: unsure pieces that look like the sofer's bad-cut examples are taken out.
 * Returns { samples (the rest), bad (how many were taken out) }.
 */
export async function splitBadCuts(samples) {
  const ex = (await badCuts()).map((r) => r.x).filter(Boolean);
  if (ex.length < MIN_EXAMPLES || !samples || !samples.length) return { samples, bad: 0 };
  // the clear letters of this same mezuzah are the "good" examples (same hand, same light, same photo)
  const good = samples.filter((s) => s.sure && s.x).map((s) => s.x);
  if (good.length < 20) return { samples, bad: 0 };
  const keep = []; let bad = 0;
  for (const s of samples) {
    if (s.sure || !s.x) { keep.push(s); continue; }
    const dBad = nearest(s.x, ex);
    const dGood = nearest(s.x, good, dBad / 0.64 + 1);
    // clearly closer to a bad cut than to any good letter (distance at least 20% smaller)
    if (dBad < dGood * 0.64) bad++; else keep.push(s);
  }
  return { samples: keep, bad };
}
