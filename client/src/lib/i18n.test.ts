import { describe, expect, it } from 'vitest'
import { tr, trf } from './i18n'
import { EN } from './translations'

/** שמות המשתנים שבתבנית, ממוינים, כדי להשוות מפתח לתרגום שלו */
const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe('tr', () => {
  it('מחזיר את העברית כברירת מחדל, בלי מילון טעון', () => {
    // בסביבת הבדיקות אין localStorage, ולכן השפה הפעילה היא עברית
    expect(tr('קטגוריות')).toBe('קטגוריות')
  })

  it('מחזיר מחרוזת שאינה במילון כמות שהיא', () => {
    expect(tr('מחרוזת שאיש לא תרגם')).toBe('מחרוזת שאיש לא תרגם')
  })
})

describe('trf', () => {
  it('ממלא את המשתנים בתבנית', () => {
    expect(trf('נמצאו {n} עסקאות', { n: 12 })).toBe('נמצאו 12 עסקאות')
  })

  it('ממלא כמה משתנים, וכל מופע של אותו משתנה', () => {
    expect(trf('{name} ו{name}: {n}', { name: 'דנה', n: 2 })).toBe('דנה ודנה: 2')
  })

  it('משאיר משתנה שלא קיבל ערך כמות שהוא, ולא מוחק אותו', () => {
    expect(trf('{a} ו{b}', { a: 'כן' })).toBe('כן ו{b}')
  })
})

describe('מילון האנגלית', () => {
  /**
   * מפתח ותרגום חייבים להשתמש באותם משתנים: תרגום שהחסיר {n} או שכתב אותו
   * בשם אחר מציג למשתמש סוגריים מסולסלים במקום מספר.
   */
  it('כל משתנה במפתח מופיע גם בתרגום', () => {
    const mismatched = Object.entries(EN)
      .filter(([key, value]) => placeholders(key).join() !== placeholders(value).join())
      .map(([key, value]) => `${key} → ${value}`)
    expect(mismatched).toEqual([])
  })

  it('אין תרגום ריק', () => {
    const empty = Object.entries(EN)
      .filter(([, value]) => !value.trim())
      .map(([key]) => key)
    expect(empty).toEqual([])
  })

  /**
   * המפתח הוא הטקסט העברי עצמו, ולכן מחרוזת שאין לה ערך במילון פשוט נשארת
   * עברית — באנגלית זה נראה כמו טקסט מעורב, ואין שגיאה שתתפוס את זה. הבדיקה
   * הזו קוראת את קוד הלקוח ומוודאת שכל מפתח שמועבר ל-tr/trf אכן קיים במילון.
   */
  it('כל מפתח שעובר ב-tr/trf בקוד קיים במילון', () => {
    const sources = import.meta.glob<string>(
      ['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'],
      { query: '?raw', import: 'default', eager: true },
    )

    const missing = new Set<string>()
    for (const code of Object.values(sources)) {
      // רק מפתחות שנכתבו כמחרוזת בגרשים בודדים; תבנית או משתנה אינם נבדקים כאן
      for (const match of code.matchAll(/\btrf?\(\s*'((?:[^'\\]|\\.)*)'/g)) {
        if (!(match[1] in EN)) missing.add(match[1])
      }
    }

    // שלא ייעלם בשקט אם התבנית תפסיק להתאים לקוד
    expect(Object.keys(sources).length).toBeGreaterThan(10)
    expect([...missing]).toEqual([])
  })
})
