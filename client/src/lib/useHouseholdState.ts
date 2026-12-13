import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react'
import type { AgentEvent, AppState, OshTurn } from '../types'
import { api, ConflictError, type Household, type HouseholdKind } from './api'
import { SaveQueue, type SaveFailure } from './saveQueue'
import { EMPTY_STATE } from './storage'
import { canApplyLoaded, focusAction, remoteVersionAction, syncStatus, type LoadStatus } from './sync'

const ACTIVE_KEY = 'oshit.activeHousehold'
const LEGACY_STATE_KEYS = ['oshit.state.v1', 'kaspit.state.v1']

/**
 * מנהל את החיבור לשרת: רשימת משקי הבית, המצב של הפעיל שבהם, ושמירה אוטומטית.
 *
 * המצב מוחזק גם בזיכרון המקומי, ולכן שינויים מוצגים מיד ואינם ממתינים לשרת.
 * מה שעוד לא נשמר, ומתי הוא נשלח, הם עניין של SaveQueue.
 */
export function useHouseholdState() {
  const [households, setHouseholds] = useState<Household[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [state, setState] = useState<AppState>(EMPTY_STATE)
  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading')
  /**
   * המצב שעל המסך הוא של משק הבית הפעיל. לא כך בזמן טעינה מלאה, וגם לא אחרי
   * שנכשלה: אז נשאר על המסך מה שהיה בו לפניה.
   */
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  /** יש עריכה שהשרת עוד לא אישר, גם אם היא במשק בית שכבר יצאנו ממנו */
  const [unsaved, setUnsaved] = useState(false)
  /** שמירות שנכשלות כרגע, והסיבה. אחת לכל היותר לכל משק בית */
  const [saveFailures, setSaveFailures] = useState<SaveFailure[]>([])
  /** חותמת הזמן של העדכון החי האחרון, להצגת חיווי קצר */
  const [liveAt, setLiveAt] = useState(0)
  /** מתי נחסם ניסיון עריכה בהרשאת צפייה — להבהוב קצר של ההסבר */
  const [blockedAt, setBlockedAt] = useState(0)
  /**
   * שמירות שנדחו כי מכשיר אחר שמר בינתיים. הטעינה שאחרי דחייה מחליפה את מה
   * שנערך כאן במה שבשרת, ולכן ההודעה נשארת עד שסוגרים אותה: בלעדיה העריכה
   * פשוט נעלמת, ואין דרך לדעת שצריך לעשות אותה שוב.
   *
   * אחת לכל משק בית: כשהרשת חוזרת נשלח גם מה שנשאר בבית שכבר יצאנו ממנו,
   * ושתי דחיות יכולות להגיע יחד.
   */
  const [conflicts, setConflicts] = useState<Array<{ householdId: string; at: number }>>([])

  /*
   * הרשאת צפייה: שינוי מקומי לא נכנס בכלל. בלי זה הלוח היה משתנה מול
   * העיניים, השמירה הייתה נדחית ב-403, והמסך היה מציג נתונים שאינם בשרת.
   */
  const readOnly = households.find((h) => h.id === activeId)?.role === 'viewer'
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly

  /** כל מה שנערך כאן ועוד לא נשמר, גם במשק בית שכבר יצאנו ממנו */
  const [queue] = useState(
    () =>
      new SaveQueue<AppState>(
        async (id, next, version, signal) => (await api.putState(id, next, version, signal)).version,
      ),
  )
  /** המצב שעל המסך, כולל עריכה שעוד לא רונדרה */
  const stateRef = useRef(state)
  /**
   * משק הבית שהמצב שעל המסך שייך לו. ריק עד טעינה מוצלחת, ואז אין מה לערוך:
   * המצב ההתחלתי הריק, או מצב של משק בית אחר, היה נשמר במקום הנתונים.
   */
  const loadedFor = useRef<string | null>(null)
  /** הגרסה הגבוהה ביותר שהשרת הודיע עליה במשק הבית שעל המסך */
  const remoteVersion = useRef(0)
  /**
   * משק הבית שנפתח אחרון: זה שעל המסך, או שבדרך אליו. אובייקט חדש בכל פתיחה,
   * ולכן תשובה לטעינה מלפניה כבר לא שייכת למסך, גם אם חזרו לאותו בית.
   *
   * מי שחיכה לשרת שואל כאן איזה בית פתוח, ולא את activeId: הוא נשאר הבית
   * שהיה פעיל כשהפעולה התחילה. כך שמירת פרטים שחזרה אחרי מעבר הציגה את הבית
   * הקודם תחת השם של החדש, ומה שנערך שם נשמר בקודם.
   */
  const opened = useRef<{ id: string } | null>(null)

  /** מציג מצב שלם של משק בית. מרגע זה אפשר לערוך אותו */
  const show = useCallback((id: string, next: AppState) => {
    stateRef.current = next
    setState(next)
    loadedFor.current = id
    setLoaded(true)
    setLoadStatus('ready')
    setLoadError(null)
    localStorage.setItem(ACTIVE_KEY, id)
  }, [])

  const loadHousehold = useCallback(
    async (id: string, silent = false) => {
      // רענון חי לא מחזיר את המסך למצב טעינה — המשתמש באמצע עבודה
      if (!silent) {
        // טעינה מלאה (פתיחה, התנגשות, שחזור) מחליפה את המצב כולו: עד שתסתיים
        // אין מה לערוך, ומה שעוד לא נשמר במשק הבית הזה כבר לא יישלח
        setLoadStatus('loading')
        loadedFor.current = null
        setLoaded(false)
        remoteVersion.current = 0
        opened.current = { id }
        queue.drop(id)
      }
      const asked = opened.current
      // רענון של בית שכבר יצאנו ממנו: אין מה לעדכן על המסך, והוא ייטען כשיחזרו אליו
      if (asked?.id !== id) return
      try {
        const { version, ...next } = await api.getState(id)
        if (opened.current !== asked) return // נפתח בינתיים משק בית אחר
        const loadedVersion = version ?? 0
        remoteVersion.current = Math.max(remoteVersion.current, loadedVersion)
        /*
         * ברענון ברקע המסך נשאר פעיל, והמשתמש יכול היה לערוך בזמן שהבקשה
         * הייתה בדרך. העריכה גוברת ותישלח; אם היא נשענת על גרסה ישנה, בדיקת
         * הגרסה בשרת תכריע (409), ולא טעינה שמוחקת אותה בלי לשאול.
         */
        if (!canApplyLoaded(loadedVersion, queue.work(id))) return
        queue.track(id, loadedVersion)
        show(id, { ...EMPTY_STATE, ...next })
      } catch (err) {
        if (opened.current !== asked) return
        setLoadStatus('offline')
        setLoadError((err as Error).message)
      }
    },
    [queue, show],
  )

  /**
   * פותח משק בית על המסך. מה שעוד לא נשמר בבית שיוצאים ממנו נשלח מיד.
   *
   * בית שיצאנו ממנו לפני שהעריכה בו נשמרה נפתח כמו שהשארנו אותו, ולא מהשרת:
   * שם עוד נמצא המצב הישן, וטעינה שלו הייתה מוחקת אותה.
   */
  const openHousehold = useCallback(
    async (id: string) => {
      queue.flush()
      // התנגשות שכבר ראו במשק הבית שלה לא עוברת איתנו לאחר. אחת שקרתה אחרי
      // שיצאנו ממנו נשארת עד שסוגרים אותה
      const leaving = loadedFor.current
      if (leaving !== id) setConflicts((all) => all.filter((c) => c.householdId !== leaving))
      const kept = queue.unsavedState(id)
      if (!kept) return loadHousehold(id)
      opened.current = { id }
      remoteVersion.current = 0
      show(id, kept)
    },
    [queue, loadHousehold, show],
  )

  const refreshHouseholds = useCallback(async () => {
    const list = await api.listHouseholds()
    const ids = list.map((h) => h.id)
    // במשק בית שנמחק, או שהוסרנו ממנו, אין לאן לשמור ואין איפה לשנות שוב
    queue.keepOnly(ids)
    setConflicts((all) => all.filter((c) => ids.includes(c.householdId)))
    setHouseholds(list)
    return list
  }, [queue])

  useEffect(() => {
    void (async () => {
      try {
        const list = await refreshHouseholds()
        const saved = localStorage.getItem(ACTIVE_KEY)
        const chosen = list.find((h) => h.id === saved)?.id ?? list[0]?.id ?? null
        setActiveId(chosen)
        if (chosen) await loadHousehold(chosen)
        else setLoadStatus('ready')
      } catch (err) {
        setLoadStatus('offline')
        setLoadError((err as Error).message)
      }
    })()
  }, [refreshHouseholds, loadHousehold])

  /**
   * טוען גרסה שמכשיר אחר כתב, אם אפשר לעשות זאת בלי לדרוס עבודה מקומית.
   * נקראת כשהשרת מודיע על גרסה, ושוב כשכל שמירה מצליחה: גרסה שהגיעה באמצע
   * שמירה נבדקת רק אז, כשכבר ידוע אם זו הייתה הכתיבה שלנו.
   */
  const catchUp = useCallback(() => {
    const id = loadedFor.current
    if (!id || remoteVersionAction(remoteVersion.current, queue.work(id)) !== 'now') return
    setLiveAt(Date.now())
    void loadHousehold(id, true)
  }, [queue, loadHousehold])

  useEffect(() => {
    queue.events = {
      changed: () => {
        setUnsaved(queue.unsaved)
        setSaveFailures(queue.failures)
      },
      saved: (id) => {
        if (loadedFor.current !== id) return
        // השרת ענה, ורענון שנכשל קודם כבר לא אומר שאין חיבור
        setLoadStatus('ready')
        setLoadError(null)
        // גרסה של מכשיר אחר שהגיעה בזמן השמירה חיכתה לרגע הזה
        catchUp()
      },
      rejected: (id, error) => {
        if (error instanceof ConflictError) {
          /*
           * מכשיר אחר כתב בינתיים. במקום לדרוס אותו, נטען מחדש מהשרת.
           * זה בדיוק התרחיש של מחשב וטלפון פתוחים במקביל: קודם לכן
           * הלשונית הישנה הייתה מנצחת ומוחקת את מה שנעשה בשנייה.
           */
          setConflicts((all) => [...all.filter((c) => c.householdId !== id), { householdId: id, at: Date.now() }])
        } else {
          // התפקיד שלנו ירד בזמן שהמסך היה פתוח. מושכים גם אותו, כדי שהמסך
          // יסביר שזו צפייה בלבד
          refreshHouseholds().catch(() => {})
        }
        // אם בינתיים עברנו למשק בית אחר, טעינה הייתה מציגה את הקודם במקומו
        if (loadedFor.current === id) void loadHousehold(id)
      },
    }
  }, [queue, catchUp, loadHousehold, refreshHouseholds])

  // המסך יורד (יציאה מהחשבון): אין עוד מי שישלח, ואין למי להראות
  useEffect(() => () => queue.keepOnly([]), [queue])

  /**
   * משק הבית הפעיל יכול להיעלם מתחת לרגליים: עזיבה, הסרה על ידי הבעלים,
   * או מחיקה של מי שחולק אותו. במקרה כזה עוברים למשק בית אחר במקום
   * להישאר עם מזהה שכל בקשה עליו תיכשל.
   */
  useEffect(() => {
    // בחירה ראשונה נעשית באתחול; כאן מטפלים רק במזהה פעיל שנעלם
    if (!activeId || !households.length) return
    if (households.some((h) => h.id === activeId)) return
    const next = households[0].id
    setActiveId(next)
    void openHousehold(next)
  }, [households, activeId, openHousehold])

  /**
   * מנוי לזרם העדכונים. כשמכשיר אחר כותב, מגיעה הודעה עם מספר הגרסה
   * ואנחנו מושכים את המצב החדש — בלי רענון ובלי להמתין לפוקוס.
   */
  /*
   * מאזינים לצעדי סוכנים.
   *
   * רשימת מנויים ולא state: כל צעד היה מרנדר מחדש את כל האפליקציה, וריצה
   * אחת מייצרת עשרות צעדים. רק מסך הסוכנים צריך אותם.
   */
  const agentListeners = useRef(new Set<(event: AgentEvent) => void>())

  const subscribeAgentEvents = useCallback((listener: (event: AgentEvent) => void) => {
    agentListeners.current.add(listener)
    return () => {
      agentListeners.current.delete(listener)
    }
  }, [])

  /** אותו דבר לשיחה עם Osh: כל שינוי בהודעה מגיע כהודעה שלמה */
  const oshListeners = useRef(new Set<(turn: OshTurn) => void>())

  const subscribeOsh = useCallback((listener: (turn: OshTurn) => void) => {
    oshListeners.current.add(listener)
    return () => {
      oshListeners.current.delete(listener)
    }
  }, [])

  useEffect(() => {
    if (!activeId) return
    let source: EventSource | null = null
    try {
      source = new EventSource(api.eventsUrl(activeId))
    } catch {
      return // דפדפן בלי EventSource — נשארים עם רענון בפוקוס
    }

    source.addEventListener('state', (e) => {
      // השרת שולח את הגרסה הנוכחית מיד עם החיבור. אם משק הבית עוד בטעינה
      // (מעבר בין בתים), זו אינה כתיבה ממכשיר אחר — הטעינה תביא אותה ממילא
      if (loadedFor.current !== activeId) return
      const incoming = Number(JSON.parse((e as MessageEvent).data)?.version ?? 0)
      remoteVersion.current = Math.max(remoteVersion.current, incoming)
      // עריכה שלא נשמרה גוברת; ההחלטה תיבדק שוב כשהשמירה תצליח
      catchUp()
    })

    source.addEventListener('agent', (e) => {
      let event: AgentEvent
      try {
        event = JSON.parse((e as MessageEvent).data) as AgentEvent
      } catch {
        return // אירוע פגום לא יפיל את הזרם כולו
      }
      for (const listener of agentListeners.current) listener(event)
    })

    source.addEventListener('osh', (e) => {
      let turn: OshTurn
      try {
        turn = JSON.parse((e as MessageEvent).data) as OshTurn
      } catch {
        return
      }
      for (const listener of oshListeners.current) listener(turn)
    })

    source.onerror = () => {
      // EventSource מחבר מחדש בעצמו; אין צורך להפיל את הממשק
    }

    return () => source?.close()
  }, [activeId, catchUp])

  /**
   * מכשיר שחוזר, לפוקוס או לרשת, שולח את מה שעוד לא נשמר; ואם אין כזה, טוען
   * מחדש. בלי הטעינה, טלפון שנשאר פתוח מציג מצב ישן ואף מסכן דריסה של מה
   * שנעשה בינתיים במחשב.
   */
  useEffect(() => {
    if (!activeId) return
    const onReturn = () => {
      // גם כשהמסך דווקא מוסתר: טלפון שננעל מקפיא את ההשהיה, והעריכה הייתה
      // יוצאת רק כשיפתחו אותו שוב
      queue.flush()
      if (document.visibilityState !== 'visible') return
      // גם הרשימה: תפקיד שהשתנה או משק בית שהוסרנו ממנו מתעדכנים כאן
      refreshHouseholds().catch(() => {})
      // אם מכשיר אחר כתב בינתיים, השמירה שיצאה עכשיו תגלה את זה. משק בית שלא
      // נטען (פתיחה או מעבר בלי קליטה) נטען כאן שוב: אין בו מה לאבד
      if (focusAction(queue.work(activeId)) === 'refresh') void loadHousehold(activeId, true)
    }
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('focus', onReturn)
    window.addEventListener('online', onReturn)
    return () => {
      document.removeEventListener('visibilitychange', onReturn)
      window.removeEventListener('focus', onReturn)
      window.removeEventListener('online', onReturn)
    }
  }, [queue, activeId, loadHousehold, refreshHouseholds])

  const switchHousehold = useCallback(
    async (id: string) => {
      setActiveId(id)
      await openHousehold(id)
    },
    [openHousehold],
  )

  const createHousehold = useCallback(
    async (input: { name: string; kind?: HouseholdKind; color?: string; emoji?: string }) => {
      const created = await api.createHousehold(input)
      await refreshHouseholds()
      await switchHousehold(created.id)
    },
    [refreshHouseholds, switchHousehold],
  )

  /**
   * שם, צבע וסוג. החלפת סוג יכולה להוסיף קטגוריות, ולכן משק הבית הפעיל
   * נטען מחדש — אחרת השמירה הבאה הייתה שולחת את רשימת הקטגוריות הישנה.
   */
  const updateHousehold = useCallback(
    async (id: string, patch: Partial<{ name: string; emoji: string; kind: HouseholdKind; color: string }>) => {
      await api.updateHousehold(id, patch)
      await refreshHouseholds()
      if (patch.kind) await loadHousehold(id, true)
    },
    [refreshHouseholds, loadHousehold],
  )

  /**
   * עריכה של מה שעל המסך. מחזירה אם היא נקלטה.
   *
   * העריכה שייכת לבית שהיה פעיל ברינדור שממנו היא באה. פעולה שלוקחת זמן, כמו
   * קריאה של קובצי בנק, יכולה להסתיים אחרי מעבר לבית אחר, ואסור לה לכתוב לתוכו.
   */
  const guardedSetState = useCallback(
    (next: SetStateAction<AppState>): boolean => {
      if (readOnlyRef.current) {
        setBlockedAt(Date.now())
        return false
      }
      const id = loadedFor.current
      // באמצע מעבר, או אחרי טעינה שנכשלה, על המסך עוד מצב של בית אחר. עריכה
      // שלו לא הייתה נשמרת בשום מקום, ועדיף שלא תיראה כאילו כן
      if (!id || id !== activeId) return false
      /*
       * המצב הבא מחושב כאן ולא בתוך setState, כדי שהעריכה תירשם כלא שמורה
       * מיד: טעינה שחוזרת לפני הרינדור הייתה רואה מסך נקי ודורסת אותה.
       */
      const edited = typeof next === 'function' ? next(stateRef.current) : next
      if (edited === stateRef.current) return true
      stateRef.current = edited
      setState(edited)
      queue.edit(id, edited)
      return true
    },
    [queue, activeId],
  )

  const deleteHousehold = useCallback(
    async (id: string) => {
      await api.deleteHousehold(id)
      const list = await refreshHouseholds()
      // מי שעבר לבית אחר בזמן שהמחיקה הייתה בדרך נשאר בו
      if (opened.current?.id === id) {
        const next = list[0]?.id ?? null
        setActiveId(next)
        if (next) await openHousehold(next)
      }
    },
    [refreshHouseholds, openHousehold],
  )

  /**
   * נתונים שנשמרו בגרסה שרצה כולה בדפדפן מועברים פעם אחת לשרת,
   * כדי שמי שכבר השתמש באפליקציה לא יאבד את מה שהזין.
   */
  const pendingLocalImport = useCallback((): AppState | null => {
    for (const key of LEGACY_STATE_KEYS) {
      const raw = localStorage.getItem(key)
      if (!raw) continue
      try {
        const parsed = JSON.parse(raw) as AppState
        if (parsed.transactions?.length || parsed.incomes?.length || parsed.goals?.length) {
          return parsed
        }
      } catch {
        /* מתעלמים מנתונים פגומים */
      }
    }
    return null
  }, [])

  const consumeLocalImport = useCallback(() => {
    for (const key of LEGACY_STATE_KEYS) localStorage.removeItem(key)
  }, [])

  const dismissConflict = useCallback(
    (householdId: string) => setConflicts((all) => all.filter((c) => c.householdId !== householdId)),
    [],
  )

  // כשנכשלות שמירות בכמה משקי בית, המחוון מדבר קודם על זה שעל המסך
  const saveFailure = saveFailures.find((f) => f.householdId === activeId) ?? saveFailures[0] ?? null

  return {
    households,
    activeId,
    state,
    setState: guardedSetState,
    readOnly,
    blockedAt,
    status: syncStatus(loadStatus, unsaved, saveFailure !== null),
    loaded,
    loadError,
    saveFailure,
    liveAt,
    conflicts,
    dismissConflict,
    switchHousehold,
    createHousehold,
    updateHousehold,
    deleteHousehold,
    refreshHouseholds,
    pendingLocalImport,
    consumeLocalImport,
    subscribeAgentEvents,
    subscribeOsh,
    /** טעינה מלאה של הבית הזה, אם הוא עוד על המסך. אם עברו לאחר, הוא ייטען כשיחזרו אליו */
    reload: () => (activeId && opened.current?.id === activeId ? loadHousehold(activeId) : Promise.resolve()),
  }
}
