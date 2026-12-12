import { describe, expect, it } from 'vitest'
import { canApplyLoaded, focusAction, remoteVersionAction, syncStatus, type LocalWork } from './sync'

/** מסך שכל מה שעליו כבר בשרת */
const clean = (version: number): LocalWork => ({ version, unsaved: false })
/** יש עליו עריכה שהשרת עוד לא אישר: ממתינה, בדרך, או שהשליחה שלה נכשלה */
const unsaved = (version: number): LocalWork => ({ version, unsaved: true })

describe('גרסה שהשרת מודיע עליה', () => {
  it('גרסה חדשה נטענת כשאין עבודה מקומית', () => {
    expect(remoteVersionAction(8, clean(7))).toBe('now')
  })

  it('גרסה שכבר על המסך, או ישנה ממנה, אינה סיבה לטעון', () => {
    // השרת שולח את הגרסה הנוכחית עם כל חיבור לזרם
    expect(remoteVersionAction(7, clean(7))).toBe('ignore')
    expect(remoteVersionAction(3, clean(7))).toBe('ignore')
    expect(remoteVersionAction(7, unsaved(7))).toBe('ignore')
  })

  it('עריכה שלא נשמרה לא נדרסת, וההחלטה נדחית', () => {
    expect(remoteVersionAction(8, unsaved(7))).toBe('later')
  })

  it('הודעה על השמירה שלנו שמקדימה את התשובה עליה אינה גורמת לטעינה', () => {
    // השמירה יצאה על גרסה 7, והשרת הודיע על 8 לפני שהתשובה הגיעה
    expect(remoteVersionAction(8, unsaved(7))).toBe('later')
    // התשובה הגיעה עם 8 — זו הייתה הכתיבה שלנו
    expect(remoteVersionAction(8, clean(8))).toBe('ignore')
  })

  it('כתיבה של מכשיר אחר שהגיעה באמצע שמירה נטענת כשהשמירה חוזרת', () => {
    expect(remoteVersionAction(9, unsaved(7))).toBe('later')
    expect(remoteVersionAction(9, clean(8))).toBe('now')
  })

  it('גם כשעריכה חדשה מחכה לצאת אחרי השמירה, היא קודמת לטעינה', () => {
    // השמירה חזרה עם 8, השרת כבר ב-9, ועריכה נוספת עוד ממתינה: היא תישלח
    // על 8, והשרת יכריע בהתנגשות (409) — טעינה ברקע לא תמחק אותה לפניו
    expect(remoteVersionAction(9, unsaved(8))).toBe('later')
  })
})

describe('מצב שנטען ברקע', () => {
  it('מוחל כשאין עבודה מקומית והוא חדש או זהה', () => {
    expect(canApplyLoaded(8, clean(7))).toBe(true)
    // אותה גרסה — אותו תוכן
    expect(canApplyLoaded(7, clean(7))).toBe(true)
  })

  it('לא דורס עריכה שלא נשמרה, גם כשהגרסה בשרת זהה לזו שעל המסך', () => {
    expect(canApplyLoaded(8, unsaved(7))).toBe(false)
    // זה מה שקרה אחרי שמירה שנכשלה: אף אחד אחר לא כתב, הגרסה לא זזה, והרענון
    // בפוקוס החזיר את המצב שלפני העריכה
    expect(canApplyLoaded(7, unsaved(7))).toBe(false)
  })

  it('מצב שנקרא לפני שהשמירה שלנו נכתבה ישן ממנה, ואינו מוחל', () => {
    // הבקשה יצאה כשהמסך היה על 7, ובזמן שהייתה בדרך עריכה שלנו נשמרה כ-8
    expect(canApplyLoaded(7, clean(8))).toBe(false)
  })
})

describe('חזרה למסך או לרשת', () => {
  it('מביאה את מה שהוחמץ כשאין עבודה מקומית', () => {
    expect(focusAction(clean(7))).toBe('refresh')
  })

  it('שולחת את מה שלא נשמר, ולא טוענת מעליו', () => {
    expect(focusAction(unsaved(7))).toBe('save')
  })
})

describe('מה שהמחוון מציג', () => {
  it('בלי עבודה מקומית — מצב הטעינה', () => {
    expect(syncStatus('ready', false, false)).toBe('ready')
    expect(syncStatus('loading', false, false)).toBe('loading')
    expect(syncStatus('offline', false, false)).toBe('offline')
  })

  it('עריכה שהשרת עוד לא אישר לעולם לא מוצגת כ"נשמר"', () => {
    for (const load of ['ready', 'loading', 'offline'] as const) {
      expect(syncStatus(load, true, false)).toBe('saving')
      expect(syncStatus(load, true, true)).toBe('error')
    }
  })
})
