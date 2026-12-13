import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../types'
import { api, type Household } from './api'
import { EMPTY_STATE } from './storage'
import { useHouseholdState } from './useHouseholdState'

/*
 * ה-hook עצמו, ב-React אמיתי מול שרת מדומה. הבדיקות כאן הן על מה שקורה בין
 * בקשה לתשובה שלה, וזה לא נראה בפונקציות הטהורות שב-sync.ts.
 *
 * אין צורך בדפדפן מדומה: הרכיב לא מציג כלום, ול-React די ביעד שאפשר להירשם
 * לאירועים שלו.
 */

let server: Record<string, { version: number; state: AppState }>
let hook: ReturnType<typeof useHouseholdState>
let root: Root

const income = (id: string) => ({ id, name: id, amount: 1, kind: 'recurring' as const })
const add = (id: string) => (state: AppState) => ({ ...state, incomes: [...state.incomes, income(id)] })
const saved = (household: string) => server[household].state.incomes.map((i) => i.id)
const screen = () => ({ household: hook.activeId, incomes: hook.state.incomes.map((i) => i.id) })

/** מריץ פעולה, ומחכה שכל מה שהיא התחילה, בקשות ורינדורים, יסתיים */
const run = (action: () => unknown) =>
  act(async () => {
    void action()
    await new Promise((done) => setTimeout(done))
  })
const open = (household: string) => run(() => hook.switchHousehold(household))
/** שולח עכשיו את מה שעוד לא נשמר, בלי לחכות להשהיה שאחרי עריכה */
const sendEdits = () => run(() => window.dispatchEvent(new Event('online')))

/** הבקשה נשלחת, והתשובה שלה ממתינה עד שקוראים לפונקציה שחוזרת */
function holdAnswer(request: 'updateHousehold' | 'deleteHousehold'): () => Promise<void> {
  let answer = () => {}
  const held = new Promise<void>((resolve) => {
    answer = resolve
  })
  vi.spyOn(api, request).mockImplementation(async (id: string) => {
    if (request === 'deleteHousehold') delete server[id]
    await held
    return undefined as never
  })
  return () => run(answer)
}

beforeEach(async () => {
  const win = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} })
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    visibilityState: 'visible',
    activeElement: null,
    defaultView: win,
  })
  const stored = new Map<string, string>()
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', doc)
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  })
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  // שלושה בתים, ובכל אחד הכנסה אחת ששמה כשם הבית
  server = Object.fromEntries(
    ['A', 'B', 'C'].map((id) => [id, { version: 1, state: { ...EMPTY_STATE, incomes: [income(id)] } }]),
  )
  vi.spyOn(api, 'listHouseholds').mockImplementation(async () =>
    Object.keys(server).map((id) => ({ id, role: 'owner' }) as Household),
  )
  vi.spyOn(api, 'getState').mockImplementation(async (id) => ({ ...server[id].state, version: server[id].version }))
  vi.spyOn(api, 'putState').mockImplementation(async (id, state, version) => {
    server[id] = { version: version + 1, state }
    return { ok: true, version: version + 1 }
  })

  const target = Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: doc })
  root = createRoot(target as unknown as HTMLElement)
  await run(() =>
    root.render(
      createElement(function Screen() {
        hook = useHouseholdState()
        return null
      }),
    ),
  )
  expect(screen()).toEqual({ household: 'A', incomes: ['A'] })
})

afterEach(async () => {
  await run(() => root.unmount())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('פעולה שהתחילה בבית אחד והסתיימה אחרי מעבר לאחר', () => {
  it('שמירת הפרטים של הבית הקודם לא מחזירה אותו למסך, ועריכה נשמרת בבית שרואים', async () => {
    const answer = holdAnswer('updateHousehold')
    await run(() => hook.updateHousehold('A', { name: 'שם חדש', kind: 'home' }))
    await open('B')
    await answer()
    expect(screen()).toEqual({ household: 'B', incomes: ['B'] })

    await run(() => hook.setState(add('חדש')))
    await sendEdits()
    expect(saved('B')).toEqual(['B', 'חדש'])
    expect(saved('A')).toEqual(['A'])
  })

  it('טעינה מחדש אחרי העלאת נתונים ישנים לא מחזירה למסך את הבית שאליו הועלו', async () => {
    const { reload } = hook
    await open('B')
    await run(reload)
    expect(screen()).toEqual({ household: 'B', incomes: ['B'] })
  })

  it('מחיקה לא מזיזה את מי שכבר בחר בית אחר', async () => {
    const answer = holdAnswer('deleteHousehold')
    await run(() => hook.deleteHousehold('A'))
    await open('C')
    await answer()
    expect(screen()).toEqual({ household: 'C', incomes: ['C'] })
  })

  it('עריכה של הבית הקודם לא נכתבת לחדש, ומי שביקש אותה יודע שהיא לא נקלטה', async () => {
    const { setState } = hook
    await open('B')
    let taken: boolean | undefined
    await run(() => (taken = setState(add('מהקובץ'))))
    await sendEdits()
    expect(taken).toBe(false)
    expect(screen()).toEqual({ household: 'B', incomes: ['B'] })
    expect(saved('B')).toEqual(['B'])
  })
})

describe('אותן פעולות בלי מעבר', () => {
  it('שמירת הפרטים טוענת את מה שהסוג החדש הוסיף', async () => {
    vi.spyOn(api, 'updateHousehold').mockImplementation(async (id) => {
      server[id] = { version: 2, state: add('נוסף עם הסוג')(server[id].state) }
      return {} as Household
    })
    await run(() => hook.updateHousehold('A', { kind: 'business' }))
    expect(screen()).toEqual({ household: 'A', incomes: ['A', 'נוסף עם הסוג'] })
  })

  it('טעינה מחדש מציגה את מה שהועלה', async () => {
    server.A = { version: 2, state: { ...EMPTY_STATE, incomes: [income('הועלה')] } }
    await run(hook.reload)
    expect(screen()).toEqual({ household: 'A', incomes: ['הועלה'] })
  })

  it('מחיקת הבית שעל המסך עוברת לראשון שנשאר', async () => {
    const answer = holdAnswer('deleteHousehold')
    await run(() => hook.deleteHousehold('A'))
    await answer()
    expect(screen()).toEqual({ household: 'B', incomes: ['B'] })
  })

  it('עריכה נקלטת ונשמרת', async () => {
    let taken: boolean | undefined
    await run(() => (taken = hook.setState(add('חדש'))))
    await sendEdits()
    expect(taken).toBe(true)
    expect(saved('A')).toEqual(['A', 'חדש'])
  })
})
