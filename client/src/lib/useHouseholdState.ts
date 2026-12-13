import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react'
import type { AgentEvent, AppState } from '../types'
import { api, ConflictError, ForbiddenError, type Household, type HouseholdKind } from './api'
import { EMPTY_STATE } from './storage'
import { canApplyLoaded, focusAction, remoteVersionAction, type LocalWork } from './sync'

const ACTIVE_KEY = 'oshit.activeHousehold'
const LEGACY_STATE_KEYS = ['oshit.state.v1', 'kaspit.state.v1']

export type SyncStatus = 'loading' | 'ready' | 'saving' | 'offline' | 'error'

/**
 * מנהל את החיבור לשרת: רשימת משקי הבית, המצב של הפעיל שבהם, ושמירה אוטומטית.
 *
 * השמירה מושהית — עריכה רציפה של שדה לא תייצר בקשה לכל הקשה.
 * המצב מוחזק גם בזיכרון המקומי, ולכן שינויים מוצגים מיד ואינם ממתינים לשרת.
 */
export function useHouseholdState() {
  const [households, setHouseholds] = useState<Household[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [state, setState] = useState<AppState>(EMPTY_STATE)
  const [status, setStatus] = useState<SyncStatus>('loading')
  const [error, setError] = useState<string | null>(null)
  /** חותמת הזמן של העדכון החי האחרון, להצגת חיווי קצר */
  const [liveAt, setLiveAt] = useState(0)
  /** מתי נחסם ניסיון עריכה בהרשאת צפייה — להבהוב קצר של ההסבר */
  const [blockedAt, setBlockedAt] = useState(0)
  /**
   * שמירה שנדחתה כי מכשיר אחר שמר באותו רגע. הטעינה שאחריה מחליפה את מה
   * שנערך כאן במה שבשרת, ולכן ההודעה נשארת עד שסוגרים אותה: בלעדיה העריכה
   * פשוט נעלמת, ואין דרך לדעת שצריך לעשות אותה שוב.
   */
  const [conflict, setConflict] = useState<{ householdId: string; at: number } | null>(null)

  /*
   * הרשאת צפייה: שינוי מקומי לא נכנס בכלל. בלי זה הלוח היה משתנה מול
   * העיניים, השמירה הייתה נדחית ב-403, והמסך היה מציג נתונים שאינם בשרת.
   */
  const readOnly = households.find((h) => h.id === activeId)?.role === 'viewer'
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly

  const stateRef = useRef(state)
  stateRef.current = state
  /** ההשהיה שלפני שמירה. קיים רק כל עוד יש עריכה שעוד לא נשלחה */
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** שמירה שנשלחה ועוד לא חזרה */
  const saving = useRef(false)
  /** משק בית שנערך בזמן ששמירה קודמת הייתה בדרך; יישמר כשהיא תחזור */
  const saveQueued = useRef<string | null>(null)
  /**
   * השמירה האחרונה נכשלה, והעריכה קיימת רק על המסך הזה. מתאפס כששמירה
   * מצליחה (כל שמירה שולחת את המצב כולו), או כשטעינה מלאה מחליפה אותו.
   */
  const unsaved = useRef(false)
  // הגרסה שעליה נשען המצב הנוכחי, לבקרת מקביליות מול השרת
  const version = useRef(0)
  /** הגרסה הגבוהה ביותר שהשרת הודיע עליה במשק הבית שעל המסך */
  const remoteVersion = useRef(0)
  // שמירה נדחית רק אחרי טעינה מוצלחת, כדי שהמצב הריק ההתחלתי לא ידרוס נתונים
  const loadedFor = useRef<string | null>(null)
  /** כמה טעינות מלאות עוד בדרך; 0 כש-loadedFor ריק אומר שהטעינה נכשלה */
  const fullLoads = useRef(0)
  /*
   * מצב שהתקבל מהשרת אינו שינוי של המשתמש, ואסור שיחזור אליו ככתיבה.
   *
   * בלי הסימון הזה כל טעינה מפעילה את אפקט השמירה, ומצב שבו הכתיבה
   * נדחית סוגר לולאה הדוקה: 409 ← טעינה ← שמירה ← 409, בלי הפסקה
   * ובלי שאיש נגע במקלדת.
   */
  const fromServer = useRef(false)

  /** מה שיש על המסך הזה ועוד לא בשרת — מה שטעינה מהשרת הייתה דורסת */
  const localWork = (): LocalWork => ({
    version: version.current,
    pending: saveTimer.current !== null,
    saving: saving.current,
    unsaved: unsaved.current,
  })

  const loadHousehold = useCallback(async (id: string, silent = false) => {
    // רענון חי לא מחזיר את המסך למצב טעינה — המשתמש באמצע עבודה
    if (!silent) {
      // טעינה מלאה (פתיחה, מעבר בין בתים, התנגשות) מחליפה את המצב כולו:
      // עד שתסתיים אין מה לשמור, ועריכה שעוד ממתינה כבר לא תישלח
      setStatus('loading')
      fullLoads.current++
      loadedFor.current = null
      if (saveTimer.current) clearTimeout(saveTimer.current)
      saveTimer.current = null
      saveQueued.current = null
      unsaved.current = false
      remoteVersion.current = 0
      // הודעה על התנגשות שייכת למשק הבית שבו היא קרתה, ולא עוברת איתנו לאחר
      setConflict((c) => (c && c.householdId !== id ? null : c))
    }
    try {
      const { version: loadedVersion, ...next } = await api.getState(id)
      const loaded = loadedVersion ?? 0
      if (silent) {
        /*
         * ברענון ברקע המסך נשאר פעיל, והמשתמש יכול היה לערוך בזמן שהבקשה
         * הייתה בדרך. העריכה גוברת ותישלח; אם היא נשענת על גרסה ישנה, בדיקת
         * הגרסה בשרת תכריע (409), ולא טעינה שמוחקת אותה בלי לשאול.
         */
        if (loadedFor.current !== id) return // עברנו בינתיים למשק בית אחר
        remoteVersion.current = Math.max(remoteVersion.current, loaded)
        if (!canApplyLoaded(loaded, localWork())) return
      }
      version.current = loaded
      fromServer.current = true
      setState({ ...EMPTY_STATE, ...next })
      loadedFor.current = id
      setStatus('ready')
      setError(null)
      localStorage.setItem(ACTIVE_KEY, id)
    } catch (err) {
      setStatus('offline')
      setError((err as Error).message)
    } finally {
      if (!silent) fullLoads.current--
    }
  }, [])

  const refreshHouseholds = useCallback(async () => {
    const list = await api.listHouseholds()
    setHouseholds(list)
    return list
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const list = await refreshHouseholds()
        const saved = localStorage.getItem(ACTIVE_KEY)
        const chosen = list.find((h) => h.id === saved)?.id ?? list[0]?.id ?? null
        setActiveId(chosen)
        if (chosen) await loadHousehold(chosen)
        else setStatus('ready')
      } catch (err) {
        setStatus('offline')
        setError((err as Error).message)
      }
    })()
  }, [refreshHouseholds, loadHousehold])

  /**
   * טוען גרסה שמכשיר אחר כתב, אם אפשר לעשות זאת בלי לדרוס עבודה מקומית.
   * נקראת כשהשרת מודיע על גרסה, ושוב כשכל שמירה חוזרת: גרסה שהגיעה באמצע
   * שמירה נבדקת רק אז, כשכבר ידוע אם זו הייתה הכתיבה שלנו.
   */
  const catchUp = useCallback(() => {
    const id = loadedFor.current
    if (!id || remoteVersionAction(remoteVersion.current, localWork()) !== 'now') return
    setLiveAt(Date.now())
    void loadHousehold(id, true)
  }, [loadHousehold])

  /**
   * שולח את המצב המקומי לשרת — שמירה אחת בכל רגע.
   *
   * שמירה שנייה שהייתה יוצאת לפני שהראשונה חזרה הייתה נשענת על הגרסה
   * הישנה, נדחית ב-409, והטעינה שאחריה הייתה מוחקת את העריכה. בטלפון עם
   * קליטה חלשה מספיקות לזה שתי עריכות בהפרש של שנייה.
   */
  const save = useCallback(
    function save(id: string) {
      // הבדיקה חוזרת גם כאן: בין תזמון השמירה לבין הרגע שהיא רצה אפשר היה
      // להחליף משק בית או להתחיל טעינה מחדש, ואז השמירה הייתה כותבת
      // מצב של משק בית אחד לתוך אחר, או דורסת נתונים בשרת במצב חלקי
      if (loadedFor.current !== id) return
      if (saving.current) {
        // תצא כשהשמירה הנוכחית תחזור, על הגרסה שהיא תקבל
        saveQueued.current = id
        return
      }
      saving.current = true
      setStatus('saving')
      api
        .putState(id, stateRef.current, version.current)
        .then((res) => {
          // אם בינתיים עברנו למשק בית אחר, הגרסה הזו אינה שלו
          if (loadedFor.current === id) {
            version.current = Math.max(version.current, res.version)
            unsaved.current = false
          }
          setStatus('ready')
          setError(null)
        })
        .catch((err) => {
          if (err instanceof ConflictError) {
            /*
             * מכשיר אחר כתב בינתיים. במקום לדרוס אותו, נטען מחדש מהשרת.
             * זה בדיוק התרחיש של מחשב וטלפון פתוחים במקביל: קודם לכן
             * הלשונית הישנה הייתה מנצחת ומוחקת את מה שנעשה בשנייה.
             *
             * אם בינתיים עברנו למשק בית אחר, טעינה כאן הייתה מציגה את
             * הקודם במקומו.
             */
            if (loadedFor.current !== id) return
            setConflict({ householdId: id, at: Date.now() })
            void loadHousehold(id)
            return
          }
          if (err instanceof ForbiddenError) {
            // התפקיד שלנו ירד בזמן שהמסך היה פתוח. מושכים את התפקיד ואת
            // המצב מהשרת, כדי שהמסך יפסיק להציג שינוי שלא נשמר
            setError(err.message)
            void refreshHouseholds()
            if (loadedFor.current === id) void loadHousehold(id)
            return
          }
          // העריכה נשארת על המסך: שום טעינה ברקע לא תחליף אותה, והיא תישלח
          // עם העריכה הבאה או כשחוזרים למסך
          if (loadedFor.current === id) unsaved.current = true
          setStatus('error')
          setError((err as Error).message)
        })
        .finally(() => {
          saving.current = false
          const queued = saveQueued.current
          saveQueued.current = null
          if (queued) save(queued)
          // גרסה של מכשיר אחר שהגיעה בזמן השמירה חיכתה לרגע הזה
          catchUp()
        })
    },
    [catchUp, loadHousehold, refreshHouseholds],
  )

  /** שמירה מושהית בכל שינוי מצב */
  useEffect(() => {
    if (!activeId || loadedFor.current !== activeId) return
    // המצב הזה הגיע מהשרת ולא מהמשתמש — אין מה להחזיר לו
    if (fromServer.current) {
      fromServer.current = false
      return
    }
    const timer = setTimeout(() => {
      // ההשהיה נגמרה, ואין עוד עריכה שממתינה. בלי האיפוס המכשיר נשאר
      // "ממתין לשמירה" לתמיד: מהעריכה הראשונה הוא התעלם מכל כתיבה של
      // מכשיר אחר, והשמירה הבאה שלו נדחתה ב-409 ומחקה את מה שנעשה בו
      saveTimer.current = null
      save(activeId)
    }, 600)
    saveTimer.current = timer
    return () => {
      clearTimeout(timer)
      if (saveTimer.current === timer) saveTimer.current = null
    }
  }, [state, activeId, save])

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
    void loadHousehold(next)
  }, [households, activeId, loadHousehold])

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
      // עריכה שטרם נשמרה, או שמירה שעוד בדרך, גוברות; ההחלטה תיבדק שוב כשהשמירה תחזור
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

    source.onerror = () => {
      // EventSource מחבר מחדש בעצמו; אין צורך להפיל את הממשק
    }

    return () => source?.close()
  }, [activeId, catchUp])

  /**
   * מכשיר שחוזר לפוקוס טוען מחדש. בלי זה, טלפון שנשאר פתוח מציג מצב ישן
   * ואף מסכן דריסה של מה שנעשה בינתיים במחשב.
   */
  useEffect(() => {
    if (!activeId) return
    const onFocus = () => {
      if (document.visibilityState !== 'visible') return
      // גם הרשימה: תפקיד שהשתנה או משק בית שהוסרנו ממנו מתעדכנים כאן
      refreshHouseholds().catch(() => {})
      if (loadedFor.current !== activeId) {
        // משק הבית לא נטען, ולכן שום עריכה עליו לא תישמר. אם אין טעינה
        // בדרך היא נכשלה, ומנסים שוב עכשיו; אחרת היא תביא את המצב בעצמה
        if (!fullLoads.current) void loadHousehold(activeId)
        return
      }
      const action = focusAction(localWork())
      if (action === 'save') save(activeId)
      if (action === 'refresh') void loadHousehold(activeId, true)
    }
    document.addEventListener('visibilitychange', onFocus)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onFocus)
      window.removeEventListener('focus', onFocus)
    }
  }, [activeId, loadHousehold, refreshHouseholds, save])

  const switchHousehold = useCallback(
    async (id: string) => {
      setActiveId(id)
      await loadHousehold(id)
    },
    [loadHousehold],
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
      if (patch.kind && id === activeId) await loadHousehold(id, true)
    },
    [activeId, refreshHouseholds, loadHousehold],
  )

  const guardedSetState = useCallback((next: SetStateAction<AppState>) => {
    if (readOnlyRef.current) {
      setBlockedAt(Date.now())
      return
    }
    setState(next)
  }, [])

  const deleteHousehold = useCallback(
    async (id: string) => {
      await api.deleteHousehold(id)
      const list = await refreshHouseholds()
      if (id === activeId) {
        const next = list[0]?.id ?? null
        setActiveId(next)
        if (next) await loadHousehold(next)
      }
    },
    [activeId, refreshHouseholds, loadHousehold],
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

  const dismissConflict = useCallback(() => setConflict(null), [])

  return {
    households,
    activeId,
    state,
    setState: guardedSetState,
    readOnly,
    blockedAt,
    status,
    error,
    liveAt,
    /** מתי נדחתה שמירה בהתנגשות במשק הבית שעל המסך; 0 כשאין מה להציג */
    conflictAt: conflict && conflict.householdId === activeId ? conflict.at : 0,
    dismissConflict,
    switchHousehold,
    createHousehold,
    updateHousehold,
    deleteHousehold,
    refreshHouseholds,
    pendingLocalImport,
    consumeLocalImport,
    subscribeAgentEvents,
    reload: () => (activeId ? loadHousehold(activeId) : Promise.resolve()),
  }
}
