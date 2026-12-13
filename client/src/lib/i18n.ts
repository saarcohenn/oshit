import { useSyncExternalStore } from 'react'

export type Lang = 'he' | 'en'

const STORAGE_KEY = 'oshit.lang'

/** עברית היא ברירת המחדל: זו השפה שהאפליקציה נכתבה בה ושבה מגיעים קבצי הבנק */
const DEFAULT_LANG: Lang = 'he'

export const LANGS: Array<{ id: Lang; label: string; dir: 'rtl' | 'ltr' }> = [
  { id: 'he', label: 'עברית', dir: 'rtl' },
  { id: 'en', label: 'English', dir: 'ltr' },
]

const dirOf = (lang: Lang) => (lang === 'he' ? 'rtl' : 'ltr')

/**
 * המילונים נטענים לפי דרישה, וכל אחד נארז בחבילה נפרדת.
 *
 * לעברית אין מילון — המפתח הוא הטקסט העברי עצמו — ולכן דובר עברית אינו מוריד
 * אף מילון, והחבילה הראשית אינה גדלה עם כל שפה שתיווסף כאן.
 */
const DICTS: Record<Exclude<Lang, 'he'>, () => Promise<Record<string, string>>> = {
  en: () => import('./translations').then((m) => m.EN),
}

/** המילון של השפה הפעילה; null בעברית, וגם כשטעינת המילון נכשלה */
let dict: Record<string, string> | null = null

function load(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === 'he' || saved === 'en') return saved
  } catch {
    // דפדפן שחוסם אחסון מקומי — ברירת המחדל עדיין תקפה
  }
  return DEFAULT_LANG
}

let current: Lang = load()
/** השפה שנבחרה אחרונה, גם אם המילון שלה עוד בדרך */
let pending: Lang = current
const listeners = new Set<() => void>()

const notify = () => {
  for (const listener of listeners) listener()
}

export const getLang = (): Lang => current

/**
 * מביא את המילון של שפה. שגיאת רשת אינה מפילה את ההחלפה: בלי מילון המסך מציג
 * עברית, וזה אותו מצב מוכר של תרגום חלקי.
 */
async function dictFor(lang: Lang): Promise<Record<string, string> | null> {
  if (lang === 'he') return null
  try {
    return await DICTS[lang]()
  } catch {
    return null
  }
}

/**
 * מחיל את השפה על מסמך ה-HTML.
 *
 * הכיווניות אינה עניין של עיצוב בלבד: היא משנה את משמעותן של תכונות
 * ה-CSS הלוגיות שכל הפריסה בנויה עליהן, ולכן די בהחלפת dir כדי שהמסך
 * כולו יתהפך בלי גיליון סגנונות שני.
 */
function applyLang(lang: Lang) {
  current = lang
  const root = document.documentElement
  root.lang = lang
  root.dir = dirOf(lang)
  try {
    localStorage.setItem(STORAGE_KEY, lang)
  } catch {
    // אחסון חסום — הבחירה תקפה עד לרענון
  }
  notify()
}

/**
 * מחיל את הכיווניות מיד, ומחזיר הבטחה שנפתרת כשהמילון בידיים.
 *
 * מסך ההזדהות מוצג עוד לפני שהאפליקציה נטענת, ולכן הכיוון נקבע כאן בלי
 * להמתין; הרינדור הראשון הוא שממתין למילון, אחרת דובר אנגלית רואה הבהוב
 * של עברית.
 */
export function initLang(): Promise<void> {
  applyLang(current)
  return dictFor(current).then((loaded) => {
    if (pending === current) dict = loaded
  })
}

/**
 * מחליף שפה. המילון נטען לפני שהשפה מוחלת, כדי שהטקסט והכיווניות יתהפכו
 * יחד ולא ייראה רגע של עברית בפריסה שמאל-לימין.
 */
export async function setLang(lang: Lang): Promise<void> {
  if (lang === pending) return
  pending = lang
  const loaded = await dictFor(lang)
  // בחירה חדשה שעקפה אותנו בזמן הטעינה גוברת
  if (pending !== lang) return
  dict = loaded
  applyLang(lang)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** קורא את השפה הפעילה ומרנדר מחדש כשהיא מתחלפת */
export function useLang(): Lang {
  return useSyncExternalStore(subscribe, getLang, () => DEFAULT_LANG)
}

/**
 * מתרגם מחרוזת.
 *
 * המפתח הוא הטקסט העברי עצמו ולא מזהה מומצא. זה מוותר על שכבת שמות שאיש
 * אינו זוכר, ומשאיר את הקוד קריא בשפה שהוא נכתב בה. מחרוזת שאין לה תרגום
 * חוזרת כמות שהיא, ולכן תרגום חלקי מציג עברית במקום מפתח שבור.
 */
export function tr(hebrew: string): string {
  if (current === 'he') return hebrew
  return dict?.[hebrew] ?? hebrew
}

/**
 * שם שמישהו כתב, בתוך משפט בשפה אחרת.
 *
 * מספר שבא מיד אחרי שם בעברית נדבק אליו, ובאנגלית "קפה: 2 purchases" מוצג הפוך.
 * התווים האלה אינם נראים, והם אומרים לדפדפן לסדר את השם לבדו.
 */
export const isolate = (name: string) => `\u2068${name}\u2069`

/** גרסת תבנית: trf('נמצאו {n} עסקאות', { n: 12 }) */
export function trf(hebrew: string, vars: Record<string, string | number>): string {
  return tr(hebrew).replace(/\{(\w+)\}/g, (whole, key) =>
    key in vars ? String(vars[key]) : whole,
  )
}
