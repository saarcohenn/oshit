import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConflictError, ForbiddenError } from './api'
import { retryDelay, SAVE_DELAY_MS, saveLimit, SaveQueue } from './saveQueue'
import { canApplyLoaded, remoteVersionAction } from './sync'

/*
 * התור מול שרת מזויף, עם אותו כלל גרסאות כמו בשרת האמיתי: כתיבה מתקבלת רק על
 * הגרסה הנוכחית. המצב כאן הוא מחרוזת — לתור לא אכפת מה יש בו.
 */
function setup() {
  const houses = new Map([
    ['home', { version: 7, state: 'home@7' }],
    ['work', { version: 3, state: 'work@3' }],
  ])
  const sent: Array<{ id: string; state: string; version: number }> = []
  /** מחליף את התשובה של השרת: null — השרת עונה כרגיל */
  const server = { houses, sent, answer: null as null | ((signal: AbortSignal) => Promise<number>) }

  const queue = new SaveQueue<string>(async (id, state, version, signal) => {
    sent.push({ id, state, version })
    if (server.answer) return server.answer(signal)
    const house = houses.get(id)!
    if (house.version !== version) throw new ConflictError(house.version)
    house.version++
    house.state = state
    return house.version
  })
  const events = { changed: vi.fn(), saved: vi.fn(), rejected: vi.fn() }
  queue.events = events
  queue.track('home', 7)
  queue.track('work', 3)
  return { queue, server, events }
}

const noNetwork = () => Promise.reject(new TypeError('Failed to fetch'))

/** תשובה שהבדיקה מחליטה מתי תגיע */
function pendingAnswer() {
  let resolve!: (version: number) => void
  let reject!: (error: Error) => void
  const promise = new Promise<number>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { answer: () => promise, resolve, reject }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

describe('שמירה של עריכה', () => {
  it('הקלדה רציפה נשלחת פעם אחת, עם המצב האחרון', async () => {
    const { queue, server } = setup()
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS - 100)
    queue.edit('home', 'ab')
    await pass(SAVE_DELAY_MS - 100)
    expect(server.sent).toEqual([])
    await pass(100)
    expect(server.sent).toEqual([{ id: 'home', state: 'ab', version: 7 }])
    expect(queue.work('home')).toEqual({ version: 8, unsaved: false })
  })

  it('מצב שהגיע מהשרת לא נשלח אליו בחזרה', async () => {
    const { queue, server } = setup()
    queue.track('home', 9)
    queue.flush()
    await pass(60_000)
    expect(server.sent).toEqual([])
    expect(queue.work('home')).toEqual({ version: 9, unsaved: false })
  })

  it('עריכה בזמן ששמירה בדרך יוצאת אחריה, על הגרסה שהיא קיבלה', async () => {
    const { queue, server, events } = setup()
    const slow = pendingAnswer()
    server.answer = slow.answer
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    queue.edit('home', 'ab')
    // ההשהיה של השנייה נגמרה, אבל הראשונה עוד בדרך: שתיים במקביל היו מתנגשות
    await pass(SAVE_DELAY_MS * 3)
    expect(server.sent).toHaveLength(1)

    server.answer = null
    server.houses.set('home', { version: 8, state: 'a' })
    slow.resolve(8)
    await pass(0)
    expect(server.sent[1]).toEqual({ id: 'home', state: 'ab', version: 8 })
    expect(queue.work('home')).toEqual({ version: 9, unsaved: false })
    expect(events.rejected).not.toHaveBeenCalled()
  })
})

describe('שמירה שנכשלה', () => {
  it('העריכה נשארת "לא שמורה" עד שהשרת מאשר: בהשהיה, בדרך ואחרי כישלון', async () => {
    const { queue, server } = setup()
    const slow = pendingAnswer()
    server.answer = slow.answer
    queue.edit('home', 'a')
    expect(queue.work('home').unsaved).toBe(true) // ממתינה להשהיה
    await pass(SAVE_DELAY_MS)
    expect(queue.work('home').unsaved).toBe(true) // בדרך
    slow.reject(new TypeError('Failed to fetch'))
    await pass(0)
    expect(queue.work('home')).toEqual({ version: 7, unsaved: true }) // נכשלה

    server.answer = null
    queue.flush()
    await pass(0)
    expect(queue.work('home')).toEqual({ version: 8, unsaved: false })
  })

  it('רענון בפוקוס לא דורס אותה, וגרסה של מכשיר אחר מחכה', async () => {
    const { queue, server } = setup()
    server.answer = noNetwork
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    // אין טיימר של השהיה ואין בקשה בדרך. קודם המסך נראה כאן נקי, והטעינה הוחלה
    expect(canApplyLoaded(7, queue.work('home'))).toBe(false)
    expect(remoteVersionAction(8, queue.work('home'))).toBe('later')
  })

  it('נשלחת שוב לבד, על אותה גרסה, במרווחים שגדלים', async () => {
    const { queue, server } = setup()
    server.answer = noNetwork
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    expect(server.sent).toHaveLength(1)
    await pass(1_999)
    expect(server.sent).toHaveLength(1)
    await pass(1)
    expect(server.sent).toHaveLength(2)
    await pass(4_000)
    expect(server.sent).toHaveLength(3)

    server.answer = null
    await pass(8_000)
    expect(server.sent).toHaveLength(4)
    expect(new Set(server.sent.map((s) => `${s.state}@${s.version}`))).toEqual(new Set(['a@7']))
    expect(server.houses.get('home')).toEqual({ version: 8, state: 'a' })
    // ומרגע שהצליחה אין עוד ניסיונות
    await pass(600_000)
    expect(server.sent).toHaveLength(4)
  })

  it('מי שממשיך לערוך בלי רשת לא מאבד כלום: הניסיון הבא שולח את הכול', async () => {
    const { queue, server } = setup()
    server.answer = noNetwork
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    queue.edit('home', 'ab')
    await pass(SAVE_DELAY_MS)
    queue.edit('home', 'abc')
    server.answer = null
    await pass(SAVE_DELAY_MS)
    expect(server.houses.get('home')).toEqual({ version: 8, state: 'abc' })
    expect(queue.unsaved).toBe(false)
  })

  it('כשהרשת חוזרת flush שולח מיד, וההמתנות מתחילות מחדש', async () => {
    const { queue, server } = setup()
    server.answer = noNetwork
    queue.edit('home', 'a')
    await pass(600_000)
    const before = server.sent.length
    queue.flush()
    expect(server.sent).toHaveLength(before + 1)
    // גם הניסיון הזה נפל. הבא בעוד שתי שניות, ולא בעוד דקה
    await pass(2_000)
    expect(server.sent).toHaveLength(before + 2)
  })

  it('הסיבה נשארת עד ששמירה מצליחה, גם בזמן ניסיון חוזר', async () => {
    const { queue, server } = setup()
    server.answer = noNetwork
    queue.edit('home', 'a')
    expect(queue.failures).toEqual([])
    await pass(SAVE_DELAY_MS)
    expect(queue.failures).toEqual([{ householdId: 'home', message: 'Failed to fetch' }])
    const slow = pendingAnswer()
    server.answer = slow.answer
    queue.flush()
    expect(queue.failures).toHaveLength(1)
    slow.resolve(8)
    await pass(0)
    expect(queue.failures).toEqual([])
    expect(queue.unsaved).toBe(false)
  })
})

describe('שמירה בלי תשובה', () => {
  /** בקשה שנתקעה: לא חוזרת עד שקוטעים אותה */
  const stuck = (signal: AbortSignal) =>
    new Promise<number>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))

  it('נקטעת אחרי חצי דקה, ומה שנערך מאז יוצא בניסיון הבא', async () => {
    const { queue, server } = setup()
    server.answer = stuck
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    queue.edit('home', 'ab')
    // גם חזרה למסך לא עוקפת אותה: שתי שמירות במקביל היו מתנגשות זו בזו
    queue.flush()
    await pass(29_999)
    expect(server.sent).toHaveLength(1)
    expect(queue.failures).toEqual([])

    server.answer = null
    await pass(1)
    expect(queue.failures).toEqual([{ householdId: 'home', message: 'השרת לא ענה בזמן' }])
    await pass(2_000)
    expect(server.sent[1]).toEqual({ id: 'home', state: 'ab', version: 7 })
    expect(queue.work('home')).toEqual({ version: 8, unsaved: false })
  })

  it('איטית ולא תקועה: מקבלת יותר זמן בכל פעם, עד שהיא עוברת', async () => {
    const { queue, server } = setup()
    // מצב גדול בקליטה חלשה: מאה שניות עד שהשרת מקבל את כולו
    server.answer = (signal) =>
      new Promise<number>((resolve, reject) => {
        const arrived = setTimeout(() => {
          server.houses.set('home', { version: 8, state: 'a' })
          resolve(8)
        }, 100_000)
        signal.addEventListener('abort', () => {
          clearTimeout(arrived)
          reject(signal.reason)
        })
      })
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS + 30_000 + 2_000 + 60_000)
    expect(server.sent).toHaveLength(2)
    expect(queue.unsaved).toBe(true)
    // חזרה למסך שולחת מיד, אבל לא מחזירה את הגבול לחצי דקה
    queue.flush()
    await pass(100_000)
    expect(server.sent).toHaveLength(3)
    expect(queue.work('home')).toEqual({ version: 8, unsaved: false })
  })

  it('אחרי שמירה שהצליחה מתחילים שוב מחצי דקה', async () => {
    const { queue, server } = setup()
    server.answer = stuck
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS + 30_000)
    server.answer = null
    await pass(2_000)
    expect(queue.unsaved).toBe(false)
    // והגבול של השמירה שהצליחה לא נשאר תלוי באוויר אחריה
    await pass(600_000)
    expect(queue.failures).toEqual([])

    server.answer = stuck
    queue.edit('home', 'ab')
    await pass(SAVE_DELAY_MS + 29_999)
    expect(queue.failures).toEqual([])
    await pass(1)
    expect(queue.failures).toHaveLength(1)
  })
})

describe('שמירה שהשרת סירב לה', () => {
  it.each([
    ['התנגשות', new ConflictError(9)],
    ['הרשאת צפייה', new ForbiddenError('אין הרשאה')],
  ])('%s: יורדת מהתור, מדווחת פעם אחת, ולא נשלחת שוב', async (_name, error) => {
    const { queue, server, events } = setup()
    server.answer = () => Promise.reject(error)
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    expect(events.rejected.mock.calls).toEqual([['home', error]])
    expect(queue.unsaved).toBe(false)
    expect(queue.failures).toEqual([])
    await pass(600_000)
    queue.flush()
    expect(server.sent).toHaveLength(1)
    expect(events.rejected).toHaveBeenCalledTimes(1)
  })

  it('מכשיר אחר כתב בזמן שלא הייתה רשת: הניסיון החוזר מגלה את ההתנגשות', async () => {
    const { queue, server, events } = setup()
    server.answer = noNetwork
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    server.houses.set('home', { version: 8, state: 'מהמכשיר השני' })
    server.answer = null
    queue.flush()
    await pass(0)
    expect(events.rejected).toHaveBeenCalledWith('home', expect.any(ConflictError))
    expect(server.houses.get('home')).toEqual({ version: 8, state: 'מהמכשיר השני' })
  })
})

describe('שמירה שנכתבה, והתשובה עליה אבדה', () => {
  it('הניסיון החוזר ממשיך מהגרסה שכבר נכתבה, עם מה שנערך מאז', async () => {
    const { queue, server, events } = setup()
    server.answer = () => {
      server.houses.set('home', { version: 8, state: 'a' })
      return noNetwork()
    }
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    queue.edit('home', 'ab')
    // השרת מזהה שהגרסה הנוכחית היא שלנו, ומהניסיון הבא עונה כרגיל
    server.answer = () => {
      server.answer = null
      return Promise.reject(new ConflictError(8, true))
    }
    await pass(SAVE_DELAY_MS)
    expect(server.sent.map((s) => `${s.state}@${s.version}`)).toEqual(['a@7', 'ab@7', 'ab@8'])
    expect(server.houses.get('home')).toEqual({ version: 9, state: 'ab' })
    expect(queue.work('home')).toEqual({ version: 9, unsaved: false })
    expect(queue.failures).toEqual([])
    expect(events.rejected).not.toHaveBeenCalled()
  })

  it('עריכה שנעשתה בזמן התשובה ממתינה להשהיה שלה, ויוצאת פעם אחת', async () => {
    const { queue, server } = setup()
    const slow = pendingAnswer()
    server.answer = slow.answer
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    queue.edit('home', 'ab')
    server.answer = null
    server.houses.set('home', { version: 8, state: 'a' })
    slow.reject(new ConflictError(8, true))
    await pass(SAVE_DELAY_MS - 1)
    expect(server.sent).toHaveLength(1) // אולי עוד מקלידים
    await pass(1)
    expect(server.sent.map((s) => `${s.state}@${s.version}`)).toEqual(['a@7', 'ab@8'])
  })

  it('תשובה שלא מקדמת את הגרסה היא סירוב, ולא לולאה', async () => {
    const { queue, server, events } = setup()
    server.answer = () => Promise.reject(new ConflictError(7, true))
    queue.edit('home', 'a')
    await pass(60_000)
    expect(server.sent).toHaveLength(1)
    expect(events.rejected).toHaveBeenCalledTimes(1)
  })
})

describe('מעבר בין משקי בית', () => {
  it('עריכה שעוד בהשהיה נשלחת מיד, ואל הבית שבו נעשתה', async () => {
    const { queue, server } = setup()
    queue.edit('home', 'a')
    await pass(100)
    queue.flush()
    expect(server.sent).toEqual([{ id: 'home', state: 'a', version: 7 }])
    await pass(60_000)
    // ההשהיה בוטלה: אותה עריכה לא נשלחת פעמיים
    expect(server.sent).toHaveLength(1)
    expect(server.houses.get('work')).toEqual({ version: 3, state: 'work@3' })
  })

  it('יוצאים בזמן ששמירה בדרך: מה שנערך אחריה יוצא ברגע שהיא חוזרת', async () => {
    const { queue, server } = setup()
    const slow = pendingAnswer()
    server.answer = slow.answer
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    queue.edit('home', 'ab')
    queue.flush()
    expect(server.sent).toHaveLength(1)
    // מי שחוזר עוד לפני שהיא הסתיימה מוצא את מה שהשאיר. בשרת עוד נמצא המצב הישן
    expect(queue.unsavedState('home')).toBe('ab')
    server.answer = null
    server.houses.set('home', { version: 8, state: 'a' })
    slow.resolve(8)
    await pass(0)
    expect(server.sent[1]).toEqual({ id: 'home', state: 'ab', version: 8 })
  })

  it('הבית שיצאנו ממנו ממשיך לנסות, בלי להפריע לשמירות של הבית החדש', async () => {
    const { queue, server } = setup()
    server.answer = noNetwork
    queue.edit('home', 'a')
    queue.flush()
    await pass(0)
    server.answer = null
    queue.edit('work', 'b')
    await pass(SAVE_DELAY_MS)
    expect(server.houses.get('work')).toEqual({ version: 4, state: 'b' })
    expect(queue.failures).toEqual([{ householdId: 'home', message: 'Failed to fetch' }])
    await pass(2_000)
    expect(server.houses.get('home')).toEqual({ version: 8, state: 'a' })
    expect(queue.unsaved).toBe(false)
  })

  it('מי שחוזר לבית שהעריכה בו לא נשמרה מוצא אותה שם', async () => {
    const { queue, server } = setup()
    server.answer = noNetwork
    queue.edit('home', 'a')
    queue.flush()
    await pass(0)
    expect(queue.unsavedState('home')).toBe('a')
    expect(queue.unsavedState('work')).toBe(null)
    server.answer = null
    queue.flush()
    await pass(0)
    // נשמרה: מעכשיו השרת הוא המקור, והחזרה לבית טוענת ממנו
    expect(queue.unsavedState('home')).toBe(null)
  })

  it('משק בית שנמחק, או שהוסרנו ממנו, יורד מהתור ולא מנסה לנצח', async () => {
    const { queue, server, events } = setup()
    server.answer = noNetwork
    queue.edit('home', 'a')
    queue.edit('work', 'b')
    await pass(SAVE_DELAY_MS)
    expect(queue.failures.map((f) => f.householdId)).toEqual(['home', 'work'])
    queue.keepOnly(['work'])
    expect(queue.failures.map((f) => f.householdId)).toEqual(['work'])
    const before = server.sent.length
    await pass(60_000)
    expect(server.sent.slice(before).every((s) => s.id === 'work')).toBe(true)
    expect(events.rejected).not.toHaveBeenCalled()
  })

  it('תשובה לשמירה שוויתרנו עליה לא נוגעת במה שנטען אחריה', async () => {
    const { queue, server, events } = setup()
    const slow = pendingAnswer()
    server.answer = slow.answer
    queue.edit('home', 'a')
    await pass(SAVE_DELAY_MS)
    queue.track('home', 12)
    slow.reject(new ConflictError(12))
    await pass(60_000)
    expect(events.rejected).not.toHaveBeenCalled()
    expect(queue.work('home')).toEqual({ version: 12, unsaved: false })
  })
})

describe('המרווח בין ניסיונות', () => {
  it('מוכפל מכישלון לכישלון, ונעצר בדקה', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(retryDelay)).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000])
    // לילה שלם בלי שרת
    expect(retryDelay(5_000)).toBe(60_000)
  })
})

describe('כמה מחכים לתשובה', () => {
  it('מוכפל מקטיעה לקטיעה, ונעצר בחמש דקות', () => {
    expect([0, 1, 2, 3, 4, 5].map(saveLimit)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000])
    expect(saveLimit(5_000)).toBe(300_000)
  })
})
