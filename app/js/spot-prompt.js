// The words of Qwen's question about one marked place (no browser parts, so a test in Node asks exactly the same).
// Two ways:
//   without halachot – as before: what is seen at the place, and how serious it looks;
//   with halachot from the סת"ם library – Qwen asks the sofer a short question about the place, based on one of the
//   halachot, and says which one (by its number; the app shows its book and siman – never taken from Qwen's words).
export const SOFER = 'אתה עוזר לסופר סת״ם שבודק מזוזות. ענה תמיד בעברית פשוטה וקצרה. אל תחליט אם המזוזה כשרה או פסולה – רק עזור לסופר להסתכל. ' +
  'בקיצורים כתוב ״ ולא ".';
export const KNOWN = 'את האות במקום הזה קובעת האפליקציה לפי נוסח המזוזה – אל תנחש איזו אות זו ואל תאמר שזו אות אחרת. ' +
  'תפקידך: לשפוט רק את הצורה של האות הזאת לפי הכללים של הסופר, ולהסביר.';
/** In a mezuzah there are only the 27 Hebrew letter shapes – never digits or Latin letters. */
export const ONLY_HEBREW = 'במזוזה יש רק אותיות עבריות בכתב סת״ם (27 צורות: א עד ת והסופיות ך ם ן ף ץ). אין בה ספרות ואין אותיות לועזיות – ' +
  'לעולם אל תשווה צורה לספרה (כמו 4 או 7) או לאות לועזית, ואל תכתוב שהצורה היא ספרה.';
/** Did Qwen compare a shape to a digit or a Latin letter ("הצורה היא 4", "דומה ל־7", "looks like a b")? */
export const notHebrewShape = (t) => /(היא|הוא|דומה|דומות|כמו|נראית?|נראה|כצורת|צורת|ל[־-]?)\s*["״'׳«]?\s*([0-9]|[A-Za-z])(?![A-Za-z]{2})/.test(String(t || '')) || /\b(digit|number|letter [A-Za-z])\b/i.test(String(t || ''));
export const q = (t) => String(t || '').replace(/([א-ת])["“”]([א-ת])/g, '$1״$2').replace(/"/g, '״');
export const rulesText = (rules, max = 12) => (rules || []).slice(-max).map((r, i) => `${i + 1}. ${r.letters && r.letters.length ? `(אות ${r.letters.join(', ')}) ` : ''}${q(r.rule)} [${r.verdict === 'kosher' ? 'כשר' : r.verdict === 'mehudar' ? 'הידור' : r.verdict === 'style' ? 'כתב' : 'פסול'}]`).join('\n');
const src = (h) => `${h.title}, ${String(h.label || '').replace(/ · /g, ', ')}`;

/** { system, text, schema, max } for one place. halachot: [{ text, title, label }] from the library (may be empty). */
export function spotQuestion({ letter, word, line, seen, note, kindHe, rules, base = 2, halachot = [], like = [] }) {
  const where = `בתמונה, במרכז (בין ארבע הפינות האדומות): ${letter ? `האות ${letter}` : 'מקום במזוזה'}${word ? ` מהמילה «${q(word)}»` : ''}${line ? `, שורה ${line}` : ''}.\n` +
    (seen && seen !== letter ? `הבינה של האפליקציה רואה כאן צורה שדומה ל־${seen}.\n` : '') +
    `החשד של האפליקציה: ${q(kindHe || '')}${note ? ` – «${q(note)}»` : ''}.\n`;
  const own = rules && rules.length ? `כללים של הסופר למקום כזה:\n${rulesText(rules, 3)}\n` : '';
  const lv = `level = 3 אם זה עלול לפסול, 2 אם לא ברור, 1 אם קל או עניין של יופי (בדרך כלל לחשד כזה: ${base}).`;
  if (!halachot || !halachot.length) {
    return {
      system: `${SOFER}\n${KNOWN}\n${ONLY_HEBREW}`, max: 60,
      schema: { type: 'object', properties: { why: { type: 'string' }, level: { type: 'integer', enum: [1, 2, 3] } }, required: ['why', 'level'] },
      text: where + own + 'why = משפט אחד קצר (עד 10 מילים) במילים שלך: מה רואים בתמונה במקום החשוד עצמו – באיזה חלק של האות, ומה קורה שם. ' + lv,
    };
  }
  const list = halachot.map((h, i) => `[${i + 1}] «${q(h.text)}» (${q(src(h))})`).join('\n');
  // Qwen writes only what it sees and which halacha fits; the app writes the question itself (a small model, given
  // the halachot, tends to write only "is it a problem?" and forget to say what it sees)
  return {
    system: `${SOFER}\n${KNOWN}\n${ONLY_HEBREW}`, max: 80,
    schema: { type: 'object', properties: { seen: { type: 'string' }, src: { type: 'integer' }, level: { type: 'integer', enum: [1, 2, 3] } }, required: ['seen', 'src', 'level'] },
    text: where + (like && like.length ? `לפי הספרים, ${letter} עלולה להידמות ל: ${like.join(', ')}.\n` : '') +
      `הלכות מהספרים על אות כזאת ועל חשד כזה:\n${list}\n` + own +
      'seen = משפט אחד קצר (עד 12 מילים) במילים שלך: מה רואים בתמונה במקום החשוד עצמו – באיזה חלק של האות, ומה קורה שם. אם המקום נראה תקין – אמור זאת. ' +
      'src = מספר ההלכה שמדברת על מה שרואים, או 0 אם אף אחת לא מתאימה. ' + lv,
  };
}

/** The first words of a halacha, for the question ("… ואם נגעה ממש בגגה …"). */
export function shortHalacha(text, n = 14) {
  const w = String(text || '').replace(/^…\s*/, '').replace(/\s*…$/, '').split(/\s+/);
  return w.length <= n ? w.join(' ').replace(/[.:]$/, '') : `${w.slice(0, n).join(' ')} …`;
}

/** Qwen's answer → { why, level, halacha }. With a halacha, the app writes the question: what is seen, what the book says, is it a problem? */
export function readSpotAnswer(r, halachot = []) {
  const n = Number(r && r.src) || 0;
  const halacha = n >= 1 && n <= halachot.length ? halachot[n - 1] : null;
  let seen = String((r && (r.seen ?? r.why)) || '').trim().replace(/[.。]+$/, '').slice(0, 160);
  if (notHebrewShape(seen)) seen = ''; // compared to a digit or a Latin letter: not said (a mezuzah has only Hebrew letters)
  return {
    // level 1 = Qwen thinks the place is fine: then it asks the sofer to confirm, instead of raising a problem
    why: halacha ? `${seen}. ${halacha.title} כותב: «${shortHalacha(halacha.text)}» – ${r && r.level === 1 ? 'נראה שאין כאן בעיה. תאשר?' : 'האם זו בעיה כאן?'}` : seen,
    seen,
    level: [1, 2, 3].includes(r && r.level) ? r.level : 2,
    halacha,
  };
}
