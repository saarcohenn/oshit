import { describe, expect, it } from 'vitest'
import { canApplyLoaded, remoteVersionAction, type LocalWork } from './sync'

/** מסך שכל מה שעליו כבר בשרת */
const idle = (version: number): LocalWork => ({ version, pending: false, saving: false })

describe('גרסה שהשרת מודיע עליה', () => {
  it('גרסה חדשה נטענת כשאין עבודה מקומית', () => {
    expect(remoteVersionAction(8, idle(7))).toBe('now')
  })

  it('גרסה שכבר על המסך, או ישנה ממנה, אינה סיבה לטעון', () => {
    // השרת שולח את הגרסה הנוכחית עם כל חיבור לזרם
    expect(remoteVersionAction(7, idle(7))).toBe('ignore')
    expect(remoteVersionAction(3, idle(7))).toBe('ignore')
  })

  it('עריכה שממתינה לשמירה לא נדרסת, וההחלטה נדחית', () => {
    expect(remoteVersionAction(8, { ...idle(7), pending: true })).toBe('later')
  })

  it('גם שמירה שכבר בדרך לשרת לא נדרסת', () => {
    expect(remoteVersionAction(8, { ...idle(7), saving: true })).toBe('later')
    expect(remoteVersionAction(8, { version: 7, pending: true, saving: true })).toBe('later')
  })

  it('הודעה על השמירה שלנו שמקדימה את התשובה עליה אינה גורמת לטעינה', () => {
    // השמירה יצאה על גרסה 7, והשרת הודיע על 8 לפני שהתשובה הגיעה
    expect(remoteVersionAction(8, { ...idle(7), saving: true })).toBe('later')
    // התשובה הגיעה עם 8 — זו הייתה הכתיבה שלנו
    expect(remoteVersionAction(8, idle(8))).toBe('ignore')
  })

  it('כתיבה של מכשיר אחר שהגיעה באמצע שמירה נטענת כשהשמירה חוזרת', () => {
    expect(remoteVersionAction(9, { ...idle(7), saving: true })).toBe('later')
    expect(remoteVersionAction(9, idle(8))).toBe('now')
  })

  it('גם כשעריכה חדשה מחכה לצאת אחרי השמירה, היא קודמת לטעינה', () => {
    // השמירה חזרה עם 8, השרת כבר ב-9, ועריכה נוספת עוד ממתינה: היא תישלח
    // על 8, והשרת יכריע בהתנגשות (409) — טעינה ברקע לא תמחק אותה לפניו
    expect(remoteVersionAction(9, { version: 8, pending: true, saving: false })).toBe('later')
  })
})

describe('מצב שנטען ברקע', () => {
  it('מוחל כשאין עבודה מקומית והוא חדש או זהה', () => {
    expect(canApplyLoaded(8, idle(7))).toBe(true)
    // אותה גרסה — אותו תוכן
    expect(canApplyLoaded(7, idle(7))).toBe(true)
  })

  it('לא דורס עריכה שהתחילה בזמן שהבקשה הייתה בדרך', () => {
    expect(canApplyLoaded(8, { ...idle(7), pending: true })).toBe(false)
    expect(canApplyLoaded(8, { ...idle(7), saving: true })).toBe(false)
  })

  it('מצב שנקרא לפני שהשמירה שלנו נכתבה ישן ממנה, ואינו מוחל', () => {
    // הבקשה יצאה כשהמסך היה על 7, ובזמן שהייתה בדרך עריכה שלנו נשמרה כ-8
    expect(canApplyLoaded(7, idle(8))).toBe(false)
  })
})
