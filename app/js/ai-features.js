// What the local AI (Qwen) does for the sofer, besides making rules from his words (ai-local.js):
//   explain a marked place, and how serious it looks · answer a question about a place · suggest an unsure letter
//   · a short summary for the customer · a reminder for WhatsApp · find rules that disagree
//   · understand which customer the sofer asks about · help with the app.
// Every question carries the picture it is about (Qwen 3.5 sees pictures). Qwen only helps: the sofer decides.
import { ask } from './ai-local.js';
import { LETTERS } from './reference.js';
import { HELP_GUIDE } from './help-guide.js';

const SOFER = 'אתה עוזר לסופר סת״ם שבודק מזוזות. ענה תמיד בעברית פשוטה וקצרה. אל תחליט אם המזוזה כשרה או פסולה – רק עזור לסופר להסתכל. ' +
  'בקיצורים כתוב ״ ולא ".';
// The app and Qwen work as one: the APP knows from the text of the mezuzah which letter must be in each place,
// and tells Qwen. Qwen never guesses which letter it is – it only judges the shape, by the sofer's rules, and explains.
const KNOWN = 'את האות במקום הזה קובעת האפליקציה לפי נוסח המזוזה – אל תנחש איזו אות זו ואל תאמר שזו אות אחרת. ' +
  'תפקידך: לשפוט רק את הצורה של האות הזאת לפי הכללים של הסופר, ולהסביר.';
/** "By the text, here must be the letter ע, in the word «…», on line 4." (+ what the letter AI sees, when it differs) */
export function placeText({ letter, word, line, seen }) {
  if (!letter) return '';
  let t = `לפי נוסח המזוזה, כאן אמורה להיות האות ${letter}${word ? ` במילה «${String(word).replace(/"/g, '״')}»` : ''}${line ? `, בשורה ${line}` : ''}.\n${KNOWN}\n`;
  if (seen && seen !== letter) t += `הבינה של האפליקציה (שמזהה אותיות) רואה כאן צורה שדומה ל־${seen}. הסבר מה בצורה גורם לה להיראות כמו ${seen} ולא כמו ${letter} (למשל איזה קו חסר, ארוך או קצר מדי).\n`;
  return t;
}
const q = (t) => String(t || '').replace(/([א-ת])["“”]([א-ת])/g, '$1״$2').replace(/"/g, '״');
const rulesText = (rules, max = 12) => (rules || []).slice(-max).map((r, i) => `${i + 1}. ${r.letters && r.letters.length ? `(אות ${r.letters.join(', ')}) ` : ''}${q(r.rule)} [${r.verdict === 'kosher' ? 'כשר' : r.verdict === 'mehudar' ? 'הידור' : r.verdict === 'style' ? 'כתב' : 'פסול'}]`).join('\n');

/**
 * Item 6 + 11: what may be wrong in this place (short), and how serious it looks: 1 light, 2 medium, 3 serious.
 * The question is short and has no example sentences: a small model copies an example instead of looking at the picture.
 */
export async function explainSpot({ image, letter, word, line, seen, note, kindHe, rules, base = 2 }) {
  const r = await ask({
    system: `${SOFER}\n${KNOWN}`, images: [image], max: 60,
    schema: { type: 'object', properties: { why: { type: 'string' }, level: { type: 'integer', enum: [1, 2, 3] } }, required: ['why', 'level'] },
    text: `בתמונה, במרכז (בין ארבע הפינות האדומות): ${letter ? `האות ${letter}` : 'מקום במזוזה'}${word ? ` מהמילה «${q(word)}»` : ''}${line ? `, שורה ${line}` : ''}.\n` +
      (seen && seen !== letter ? `הבינה של האפליקציה רואה כאן צורה שדומה ל־${seen}.\n` : '') +
      `החשד של האפליקציה: ${q(kindHe || '')}${note ? ` – «${q(note)}»` : ''}.\n` +
      (rules && rules.length ? `כללים של הסופר למקום כזה:\n${rulesText(rules, 3)}\n` : '') +
      'why = משפט אחד קצר (עד 10 מילים) במילים שלך: מה רואים בתמונה במקום החשוד עצמו – באיזה חלק של האות, ומה קורה שם. ' +
      `level = 3 אם זה עלול לפסול, 2 אם לא ברור, 1 אם קל או עניין של יופי (בדרך כלל לחשד כזה: ${base}).`,
  });
  return { why: String(r.why || '').trim().slice(0, 160), level: [1, 2, 3].includes(r.level) ? r.level : 2 };
}

/** Item 8: the sofer's own question about a place, answered with his rules. */
export function askSpot({ image, question, letter, word, line, seen, note, rules, onText }) {
  return ask({
    system: SOFER, images: [image], max: 160, now: true, onText,
    text: `בתמונה: מקום במזוזה (במרכז). האפליקציה כתבה: «${q(note || '')}».\n` + placeText({ letter, word, line, seen }) +
      (rules && rules.length ? `הכללים שהסופר לימד (השתמש בהם בתשובה, וציין איזה כלל):\n${rulesText(rules)}\n` : 'לסופר עוד אין כללים.\n') +
      `השאלה של הסופר: «${q(question)}»\nענה ב־1 עד 3 משפטים קצרים, לפי מה שרואים בתמונה ולפי הכללים. אם לא רואים בבירור – אמור זאת.`,
  });
}

/**
 * An unsure letter: the app knows from the text which letter it must be (`expect`). Qwen does not guess the letter –
 * it only says whether the shape fits that letter by the sofer's rules. Without a letter of the text (an extra mark),
 * Qwen only says whether it is a letter at all or an ink spot.
 */
export async function checkShape({ image, expect, rules }) {
  if (!expect) {
    const r = await ask({
      system: SOFER, images: [image], max: 40,
      schema: { type: 'object', properties: { letter: { type: 'boolean' }, why: { type: 'string' } }, required: ['letter', 'why'] },
      text: 'בתמונה: סימן על הקלף שלא מתאים לשום אות בנוסח המזוזה. אל תנחש איזו אות זו. אמור רק: האם זו אות כתובה (letter=true) או כתם, נקודה או שריטה (letter=false), ו־why במשפט קצר.',
    });
    return { fits: null, letter: !!r.letter, why: String(r.why || '').trim().slice(0, 120) };
  }
  const r = await ask({
    system: SOFER, images: [image], max: 60,
    schema: { type: 'object', properties: { fits: { type: 'boolean' }, why: { type: 'string' } }, required: ['fits', 'why'] },
    text: placeText({ letter: expect }) + (rules && rules.length ? `הכללים של הסופר לאות הזאת:\n${rulesText(rules, 6)}\n` : '') +
      `האם הצורה בתמונה היא ${expect} תקינה (fits=true), או שמשהו בצורה לא מתאים ל־${expect} (fits=false)? ב־why משפט אחד קצר: מה רואים.`,
  });
  return { fits: !!r.fits, letter: true, why: String(r.why || '').trim().slice(0, 120) };
}

/** Item 9 (old, not used any more – Qwen does not guess letters): which letter is this? One of the 27 shapes, or 'none' (not a letter / a bad cut). */
export async function guessLetter({ image }) {
  const r = await ask({
    system: 'אתה מזהה אותיות בכתב סת״ם (כתב אשורי) על קלף. ענה רק במבנה שביקשו.', images: [image], max: 20,
    schema: { type: 'object', properties: { letter: { type: 'string', enum: [...LETTERS, 'none'] } }, required: ['letter'] },
    text: 'איזו אות עברית רואים בתמונה (אות אחת במרכז)? אם זו לא אות, או שהיא חתוכה כך שאי אפשר לדעת – ענה none. שים לב לאותיות סופיות (ך ם ן ף ץ).',
  });
  return LETTERS.includes(r.letter) ? r.letter : 'none';
}

/** Item 7: a short summary of the check for the customer. */
export function customerSummary({ customer, item, date, verdict, notes, answers, business, nextDate, onText }) {
  return ask({
    system: SOFER, max: 180, now: true, onText,
    text: 'כתוב הודעה קצרה ומנומסת ללקוח על בדיקת המזוזה שלו (2 עד 4 משפטים), שאפשר להדפיס או לשלוח בוואטסאפ. ' +
      'אל תמציא דברים שלא כתובים כאן, ואל תכתוב על דברים שאין עליהם מידע. בלי כותרות ובלי סימני עיצוב.\n' +
      (customer ? `שם הלקוח: ${q(customer)}\n` : '') + (item ? `המזוזה: ${q(item)}\n` : '') + `תאריך הבדיקה: ${date}\n` +
      (verdict ? `תוצאה שהסופר בחר: ${q(verdict)}\n` : '') + (notes ? `הערות / תיקונים של הסופר: ${q(notes)}\n` : '') +
      (answers ? `מה הסופר ענה על המקומות שנבדקו: ${q(answers)}\n` : '') + (nextDate ? `הבדיקה הבאה: ${nextDate}\n` : '') +
      (business ? `בסוף חתום בשם: ${q(business)}\n` : ''),
  });
}

/** Item 14: a polite reminder that the mezuzot are due, ready for WhatsApp. */
export function reminderText({ customer, items, business, now = false }) {
  return ask({
    system: SOFER, max: 140, now,
    text: 'כתוב הודעת וואטסאפ קצרה ומנומסת (2 עד 3 משפטים) ללקוח, שהגיע הזמן לבדוק את המזוזות שלו (מזוזות נבדקות פעמיים בשבע שנים). ' +
      'הצע לקבוע מועד. בלי כותרות ובלי סימני עיצוב.\n' +
      `שם הלקוח: ${q(customer)}\nהמזוזות: ${items.map((x) => `${q(x.name)} (נבדקה לאחרונה ${x.last || 'לא ידוע'})`).join(', ')}\n` + (business ? `חתום בשם: ${q(business)}\n` : ''),
  });
}

/** Item 10: pairs of rules that say opposite things. rules: [{ id, rule, verdict, letters }] */
export async function findConflicts(rules, onlyId = null) {
  const list = rules.filter((r) => r.verdict !== 'style').slice(-60);
  if (list.length < 2) return [];
  const r = await ask({
    system: SOFER, max: 260,
    schema: { type: 'object', properties: { pairs: { type: 'array', items: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' }, why: { type: 'string' } }, required: ['a', 'b', 'why'] } } }, required: ['pairs'] },
    text: 'אלה הכללים שהסופר לימד (מספר, ואחר כך הכלל ומה הוא אומר: כשר / פסול / הידור):\n' +
      list.map((x, i) => `${i + 1}. ${x.letters && x.letters.length ? `(אות ${x.letters.join(', ')}) ` : ''}${q(x.rule)} [${x.verdict === 'kosher' ? 'כשר' : x.verdict === 'mehudar' ? 'הידור' : 'פסול'}]`).join('\n') +
      `\nמצא זוגות של כללים שסותרים זה את זה: אותו מצב (אותה אות ואותה בעיה) אבל תשובה אחרת. ${onlyId ? `בדוק רק זוגות שכלל ${list.findIndex((x) => x.id === onlyId) + 1} נמצא בהם. ` : ''}` +
      'לכל זוג כתוב a ו־b (המספרים) ו־why: משפט קצר למה הם סותרים. אם אין סתירות – pairs ריק. אל תמציא סתירות.',
  });
  const out = [];
  for (const p of r.pairs || []) {
    const A = list[p.a - 1], B = list[p.b - 1];
    if (!A || !B || A === B) continue;
    if (onlyId && A.id !== onlyId && B.id !== onlyId) continue;
    if (out.some((o) => (o.a === A.id && o.b === B.id) || (o.a === B.id && o.b === A.id))) continue;
    out.push({ a: A.id, b: B.id, why: String(p.why || '').slice(0, 200) });
  }
  return out;
}

/** Item 13: which customer is the sofer asking about? names: [string]. Returns the index or -1. */
export async function whichCustomer(question, names) {
  if (!names.length) return -1;
  const r = await ask({
    system: 'אתה מוצא לקוח ברשימה. ענה רק במבנה שביקשו.', max: 20, now: true,
    schema: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] },
    text: `רשימת הלקוחות:\n${names.slice(0, 400).map((n, i) => `${i + 1}. ${q(n)}`).join('\n')}\n\nהסופר שאל: «${q(question)}»\n` +
      'על איזה לקוח הוא שואל? ענה n = המספר ברשימה (שים לב לכינויים כמו "מר", "הרב", "משפחת", ולשגיאות כתיב), או 0 אם אין לקוח מתאים.',
  });
  const n = Number(r.n) || 0;
  return n >= 1 && n <= names.length ? n - 1 : -1;
}

// The guide in parts (a title line, then its lines). Only the parts that fit the question are given to Qwen,
// so a PC without a graphics card answers in about a minute instead of several.
const SECTIONS = HELP_GUIDE.split(/\n\s*\n/).map((t) => t.trim()).filter((t) => t && !t.startsWith('מדריך'));
const stem = (w) => w.replace(/[^\u05d0-\u05eaa-z0-9]/gi, '').replace(/^(וה|שה|וב|ול|ומ|וש|ה|ו|ב|ל|מ|ש|כ)(?=[\u05d0-\u05ea]{3,})/, '');
const STOP = new Set('איך מה את של על אם זה זו זאת לא כן או גם כל עם יש אני אתה הוא היא מי למה מתי איפה עושים לעשות אפשר רוצה צריך אותו אותה שלי לי הם כמו רק עוד יותר כך'.split(' '));
const words = (t) => String(t).toLowerCase().split(/[\s,.;:!?()"״׳'\-–←]+/).filter((w) => !STOP.has(w)).map(stem).filter((w) => w.length > 1 && !STOP.has(w));
/** The parts of the guide that speak about the question (always with the general part). */
export function helpSections(question, n = 3) {
  const qw = new Set(words(question));
  const scored = SECTIONS.map((sec, i) => {
    const sw = words(sec); const title = words(sec.split('\n')[0]);
    let sc = 0;
    for (const w of sw) if (qw.has(w)) sc += 1;
    for (const w of title) if (qw.has(w)) sc += 4;
    for (const w of qw) if (w.length > 2 && sec.includes(w)) sc += 0.5; // part of a longer word
    return { i, sc: sc / Math.sqrt(sw.length + 20) };
  }).sort((a, b) => b.sc - a.sc);
  const pick = new Set([0, ...scored.filter((x) => x.sc > 0).slice(0, n).map((x) => x.i)]);
  return [...pick].sort((a, b) => a - b).map((i) => SECTIONS[i]).join('\n\n');
}
/** Item 15: how to do something in the app – answered from the parts of the app's guide that fit the question. */
export function helpAnswer(question, onText) {
  return ask({
    onText,
    system: `אתה העזרה של אפליקציית "בודק מזוזות". המשתמש הוא סופר שלא מכיר מחשבים. ענה בעברית פשוטה, בצעדים קצרים וממוספרים (עד 5), ` +
      `ורק לפי המדריך הזה. אם משהו לא כתוב במדריך – אמור שאינך בטוח. כתוב את שמות הכפתורים בדיוק כמו במדריך.\n\n${helpSections(question)}`,
    text: q(question), max: 180, now: true,
  });
}

// ---------------------------------------------------------------------------------------------------------
// Version 1.0.4
// ---------------------------------------------------------------------------------------------------------

/** Item 2: a part of the photo looked blurry or dark: does it really, and what to do (one short sentence). */
export async function partProblem({ image, from, to, why }) {
  const r = await ask({
    system: SOFER, images: [image], max: 70,
    schema: { type: 'object', properties: { bad: { type: 'boolean' }, say: { type: 'string' } }, required: ['bad', 'say'] },
    text: `בתמונה: שורות ${from === to ? from : `${from}–${to}`} של מזוזה (שורה 1 היא העליונה). המדידה של האפליקציה: החלק הזה ${why === 'dark' ? 'חשוך יותר' : 'פחות חד'} משאר הקלף.\n` +
      'הסתכל: האם האותיות כאן מטושטשות או חשוכות כך שקשה לראות סדקים ונגיעות? bad = true אם כן. ' +
      `say = משפט אחד קצר לסופר, למשל "שורות ${from}–${to} מטושטשות – צלם את החלק הזה שוב" או "החלק נראה ברור מספיק".`,
  });
  return { bad: !!r.bad, say: String(r.say || '').trim().slice(0, 160) };
}

/** Item 3: the letter before the fix (left) and after it (right): does it look good now? */
export async function fixLooksGood({ image, letter, problem, facts }) {
  const r = await ask({
    system: SOFER, images: [image], max: 110, now: true,
    schema: { type: 'object', properties: { good: { type: 'string', enum: ['yes', 'no', 'unsure'] }, say: { type: 'string' } }, required: ['good', 'say'] },
    text: `בתמונה שני חלקים: משמאל – ${letter ? `האות ${letter}` : 'האות'} לפני התיקון, מימין – אותו מקום אחרי שהסופר תיקן.\n` +
      (problem ? `הבעיה שהייתה: ${q(problem)}.\n` : '') + (facts ? `מה האפליקציה מדדה: ${q(facts)}.\n` : '') +
      'האם האות נראית טובה עכשיו (שלמה, לא נוגעת, צורה נכונה)? good = yes / no / unsure. say = 1–2 משפטים קצרים: מה השתנה ומה עוד כדאי לבדוק.',
  });
  return { good: r.good || 'unsure', say: String(r.say || '').trim().slice(0, 240) };
}

/** Item 6: the same letter at the last check (left) and now (right): what changed? */
export async function whatChanged({ image, letter, then, note }) {
  const r = await ask({
    system: SOFER, images: [image], max: 70,
    schema: { type: 'object', properties: { change: { type: 'string' }, worse: { type: 'boolean' } }, required: ['change', 'worse'] },
    text: `בתמונה: ${letter ? `האות ${letter}` : 'אות'} מאותה מזוזה – משמאל בבדיקה הקודמת (${then}), מימין עכשיו.${note ? ` האפליקציה מדדה: ${q(note)}.` : ''}\n` +
      'change = משפט קצר אחד: מה השתנה (למשל "סדק חדש ברגל", "הדיו דהה בגג", "אין שינוי ברור"). worse = true אם המצב עכשיו גרוע יותר.',
  });
  return { change: String(r.change || '').trim().slice(0, 140), worse: !!r.worse };
}

/** Item 13: pairs of the same letters from two mezuzot: written by the same hand? */
export async function sameHand({ image, scribe }) {
  const r = await ask({
    system: 'אתה בוחן כתבי יד של סופרי סת״ם. ענה בעברית קצרה, במבנה שביקשו.', images: [image], max: 80,
    schema: { type: 'object', properties: { same: { type: 'string', enum: ['yes', 'no', 'unsure'] }, why: { type: 'string' } }, required: ['same', 'why'] },
    text: `בתמונה זוגות של אותן אותיות: בכל זוג, משמאל – מזוזה שכתב ${q(scribe)}, מימין – המזוזה שנבדקת עכשיו.\n` +
      'האם נראה שאותו סופר כתב את שתיהן (אותו סגנון של עוקצים, עובי קווים, גגות ורגליים)? same = yes / no / unsure. why = משפט קצר אחד.',
  });
  return { same: r.same || 'unsure', why: String(r.why || '').trim().slice(0, 160) };
}

/** Item 14: explain to a student why the sofer answered what he answered about this place. */
export function teachStudent({ image, letter, answer, note, rules, onText }) {
  return ask({
    system: SOFER, images: [image], max: 170, now: true, onText,
    text: `תלמיד שלומד לבדוק מזוזות מסתכל בתמונה${letter ? ` של האות ${letter}` : ''}. המקום המסומן בעיגול הוא המקום שנבדק.\n` +
      (answer ? `הסופר ענה על המקום הזה: ${answer}${note ? ` – «${q(note)}»` : ''}.\n` : 'הסופר עוד לא ענה על המקום הזה.\n') +
      (rules && rules.length ? `הכללים שהסופר לימד:\n${rulesText(rules, 8)}\n` : '') +
      'הסבר לתלמיד ב־2 עד 4 משפטים פשוטים: על מה להסתכל במקום הזה, ולמה התשובה היא מה שהסופר ענה (לפי הכללים, אם יש כלל מתאים – אמור איזה). אם הסופר עוד לא ענה – אמור על מה צריך להסתכל כדי להחליט.',
  });
}

/** Photograph in parts: one join of the picture made from several photos (the red dashed line). Is a line doubled or missing? */
export async function joinCheck({ image, n }) {
  const r = await ask({
    system: SOFER, images: [image], max: 90,
    schema: { type: 'object', properties: { bad: { type: 'boolean' }, say: { type: 'string' } }, required: ['bad', 'say'] },
    text: `בתמונה: חלק ממזוזה שצולמה בכמה תמונות והאפליקציה חיברה אותן. הקו האדום המקווקו הוא החיבור בין תמונה ${n} לתמונה ${n + 1}. האפליקציה שמה את הקו ברווח שבין שתי שורות – זה תקין, הקו עצמו אינו בעיה.\n` +
      'אל תקרא ואל תנחש את האותיות. הסתכל רק על החיבור: האם שורת כתב מופיעה פעמיים (מעל ומתחת לקו), האם נראה שחסרה שורה (רווח גדול מדי או שורות שלא ממשיכות), ' +
      'או שהשורות זזות או נחתכות בקו? אם השורות ממשיכות ברצף רגיל מעל ומתחת לקו – bad = false. bad = true רק אם ממש רואים שורה כפולה, חסרה או חתוכה. say = משפט קצר אחד: מה רואים.',
  });
  return { bad: !!r.bad, say: String(r.say || '').trim().slice(0, 160) };
}
