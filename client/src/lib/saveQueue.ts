import { ConflictError, ForbiddenError } from './api'
import { tr } from './i18n'
import type { LocalWork } from './sync'

/** כמה מחכים אחרי עריכה לפני ששולחים: הקלדה רציפה לא תייצר בקשה לכל הקשה */
export const SAVE_DELAY_MS = 600

const FIRST_RETRY_MS = 2_000
const MAX_RETRY_MS = 60_000
const FIRST_LIMIT_MS = 30_000
const MAX_LIMIT_MS = 300_000

/**
 * כמה מחכים אחרי כישלון לפני שמנסים שוב. ההמתנה מוכפלת מכישלון לכישלון: נפילה
 * של כמה שניות נפתרת כמעט מיד, ושרת שכבוי כל הלילה לא מקבל בקשה בכל שתי שניות.
 */
export function retryDelay(failures: number): number {
  return Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** (failures - 1))
}

/**
 * כמה מחכים לתשובה על שמירה לפני שקוטעים אותה ושולחים שוב. ל-fetch אין גבול
 * משלו, ובקשה שנתקעה (טלפון שעבר בין רשתות, למשל) מחזיקה אחריה את כל מה שנערך מאז.
 *
 * הגבול מוכפל מקטיעה לקטיעה, כי אולי הבקשה לא נתקעה אלא איטית: כל שמירה שולחת את
 * המצב כולו, ובקליטה חלשה גבול קבוע היה קוטע אותה שוב ושוב, בלי סוף.
 */
export function saveLimit(cutOff: number): number {
  return Math.min(MAX_LIMIT_MS, FIRST_LIMIT_MS * 2 ** cutOff)
}

/** למה שמירה נכשלה, ובאיזה משק בית */
export interface SaveFailure {
  householdId: string
  message: string
}

export interface SaveEvents {
  /** ייתכן שהשתנה מה שמחוון הסנכרון צריך להראות */
  changed(): void
  /** השרת אישר שמירה */
  saved(householdId: string): void
  /** השרת סירב לשמירה, והעריכה כבר לא בתור */
  rejected(householdId: string, error: ConflictError | ForbiddenError): void
}

/** עותק העבודה של משק בית אחד */
interface Copy<S> {
  /** הגרסה שעליה הוא נשען. מתקדמת עם כל שמירה שהצליחה */
  version: number
  /** המצב אחרי העריכה האחרונה; ריק עד העריכה הראשונה */
  state: S | null
  /** כמה עריכות נעשו, וכמה מהן כלולות בשמירה שהשרת אישר. יש הפרש — יש מה לאבד */
  edits: number
  saved: number
  /** שמירה שנשלחה ועוד לא חזרה */
  saving: boolean
  /** ההשהיה שאחרי עריכה, או ההמתנה שאחרי כישלון */
  timer: ReturnType<typeof setTimeout> | null
  /** כמה ניסיונות נכשלו ברצף */
  failures: number
  /** כמה שמירות נקטעו בלי תשובה מאז האחרונה שהצליחה */
  cutOff: number
  failure: SaveFailure | null
}

const isUnsaved = (copy: Copy<unknown>) => copy.saved !== copy.edits

/** השרת קיבל את השמירה ואמר לא. אותה שמירה, אם תישלח שוב, תידחה שוב */
const isRejection = (error: unknown): error is ConflictError | ForbiddenError =>
  error instanceof ConflictError || error instanceof ForbiddenError

/**
 * מה שנערך במכשיר הזה ועוד לא אושר בשרת, לפי משק בית, והשליחה שלו.
 *
 * עריכה היא "לא שמורה" מהרגע שנעשתה ועד שהשרת אישר שמירה שכוללת אותה. לא די
 * לשאול אם רץ טיימר או אם יש בקשה בדרך: אחרי שמירה שנכשלה אין לא זה ולא זה,
 * והעריכה קיימת רק כאן.
 *
 * המעקב הוא לפי משק בית ולא רק למה שעל המסך: מי שעובר לבית אחר משאיר כאן את
 * מה שעוד לא נשמר, עם הגרסה שלו, והוא ממשיך להישלח אל הבית שבו נערך.
 *
 * רק עריכה של המשתמש נכנסת לתור. מצב שהגיע מהשרת לא חוזר אליו ככתיבה: פעם כל
 * טעינה הפעילה שמירה, וכתיבה שנדחתה סגרה לולאה הדוקה — 409 ← טעינה ← שמירה ← 409.
 */
export class SaveQueue<S> {
  events: SaveEvents | null = null
  private readonly copies = new Map<string, Copy<S>>()

  /** ‏send שולח מצב שלם על הגרסה שהוא נשען עליה, ומחזיר את הגרסה שנוצרה. ‏signal קוטע אותו */
  constructor(
    private readonly send: (id: string, state: S, version: number, signal: AbortSignal) => Promise<number>,
  ) {}

  /** מצב שהגיע מהשרת. מכאן עריכות נשענות על הגרסה שלו */
  track(id: string, version: number): void {
    this.drop(id)
    this.copies.set(id, {
      version,
      state: null,
      edits: 0,
      saved: 0,
      saving: false,
      timer: null,
      failures: 0,
      cutOff: 0,
      failure: null,
    })
  }

  /** עריכה של המשתמש: המצב השלם אחריה */
  edit(id: string, state: S): void {
    const copy = this.copies.get(id)
    if (!copy) return
    copy.state = state
    copy.edits++
    this.schedule(id, copy, SAVE_DELAY_MS)
    this.events?.changed()
  }

  /**
   * שולח עכשיו את כל מה שלא נשמר, בלי לחכות לסוף ההשהיה או לניסיון הבא.
   *
   * מי שקורא לזה יודע שמשהו השתנה (הרשת חזרה, המשתמש חזר), ולכן גם ההמתנות
   * מתחילות מחדש: הניסיון הראשון אחרי שהקליטה חוזרת עוד נופל לא פעם.
   */
  flush(): void {
    for (const [id, copy] of this.copies) {
      this.cancelTimer(copy)
      copy.failures = 0
      void this.save(id, copy)
    }
  }

  /** מוותר על מה שלא נשמר במשק הבית הזה, כולל תוצאה של שמירה שעוד בדרך */
  drop(id: string): void {
    const copy = this.copies.get(id)
    if (!copy) return
    this.cancelTimer(copy)
    this.copies.delete(id)
    this.events?.changed()
  }

  /** משאיר רק את משקי הבית האלה. במי שנמחק, או שהוסרנו ממנו, אין לאן לשמור */
  keepOnly(ids: string[]): void {
    for (const id of [...this.copies.keys()]) if (!ids.includes(id)) this.drop(id)
  }

  work(id: string): LocalWork {
    const copy = this.copies.get(id)
    return { version: copy?.version ?? 0, unsaved: !!copy && isUnsaved(copy) }
  }

  /** המצב המקומי של משק בית שיש בו עריכה שלא נשמרה; null כשהכול בשרת */
  unsavedState(id: string): S | null {
    const copy = this.copies.get(id)
    return copy && isUnsaved(copy) ? copy.state : null
  }

  /** יש עריכה שלא נשמרה, במשק בית כלשהו */
  get unsaved(): boolean {
    return [...this.copies.values()].some(isUnsaved)
  }

  /** שמירות שנכשלו ועוד לא הצליחו מאז, אחת לכל משק בית */
  get failures(): SaveFailure[] {
    return [...this.copies.values()].flatMap((copy) => copy.failure ?? [])
  }

  private schedule(id: string, copy: Copy<S>, delay: number): void {
    this.cancelTimer(copy)
    copy.timer = setTimeout(() => {
      copy.timer = null
      void this.save(id, copy)
    }, delay)
  }

  private cancelTimer(copy: Copy<S>): void {
    if (copy.timer) clearTimeout(copy.timer)
    copy.timer = null
  }

  private async save(id: string, copy: Copy<S>): Promise<void> {
    /*
     * שמירה אחת בכל רגע לכל משק בית. שנייה שהייתה יוצאת לפני שהראשונה חזרה
     * הייתה נשענת על הגרסה הישנה, נדחית ב-409, ומוחקת את העריכה. בטלפון עם
     * קליטה חלשה מספיקות לזה שתי עריכות בהפרש של שנייה. מה שנערך בינתיים
     * יוצא כשהנוכחית חוזרת, על הגרסה שהיא קיבלה.
     */
    if (copy.saving || !isUnsaved(copy)) return
    copy.saving = true
    const sending = copy.edits
    /*
     * קטיעה לא מסכנת כלום גם אם הבקשה דווקא הגיעה לשרת. אם היא נכתבה, הניסיון
     * הבא ימשיך מהגרסה שהיא יצרה (own, למטה); ואם היא תגיע אחריו, השרת ידחה
     * אותה, כי היא נשענת על גרסה ישנה.
     */
    const request = new AbortController()
    const limit = setTimeout(() => {
      copy.cutOff++
      request.abort()
    }, saveLimit(copy.cutOff))
    const result = await this.send(id, copy.state as S, copy.version, request.signal).then(
      (version) => ({ version }),
      (error: unknown) => ({ error: request.signal.aborted ? new Error(tr('השרת לא ענה בזמן')) : error }),
    )
    clearTimeout(limit)
    copy.saving = false
    // ויתרנו על העותק בזמן שהשמירה הייתה בדרך, והתוצאה שלה כבר לא משנה
    if (this.copies.get(id) !== copy) return

    if ('version' in result) {
      copy.version = result.version
      copy.saved = sending
      copy.failures = 0
      copy.cutOff = 0
      copy.failure = null
      // מה שנערך בזמן שהשמירה הייתה בדרך; אם ההשהיה שלו עוד רצה, היא תשלח אותו
      if (!copy.timer) void this.save(id, copy)
      this.events?.changed()
      this.events?.saved(id)
      return
    }
    /*
     * התנגשות עם עצמנו: שמירה קודמת נכתבה, ורק התשובה עליה אבדה. אין מכשיר אחר
     * שצריך להכריע מולו, ולכן ממשיכים מהגרסה שהיא יצרה. בלי זה כל ניסיון חוזר
     * אחרי תשובה אבודה היה מוחק את מה שנערך מאז, ומאשים מכשיר אחר.
     */
    if (result.error instanceof ConflictError && result.error.own && result.error.currentVersion > copy.version) {
      copy.version = result.error.currentVersion
      if (!copy.timer) void this.save(id, copy)
      return
    }
    if (isRejection(result.error)) {
      this.drop(id)
      this.events?.rejected(id, result.error)
      return
    }
    copy.failures++
    copy.failure = { householdId: id, message: (result.error as Error).message }
    // עריכה חדשה שכבר מחכה לצאת תשלח את הכול, מוקדם יותר מהניסיון החוזר
    if (!copy.timer) this.schedule(id, copy, retryDelay(copy.failures))
    this.events?.changed()
  }
}
