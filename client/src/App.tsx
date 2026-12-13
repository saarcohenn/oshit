import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AccountMovement,
  Budget,
  Category,
  CategoryId,
  ContextNote,
  Frequency,
  MerchantRule,
  Transaction,
  TxAnnotation,
} from './types'
import type { ManualPaymentDraft } from './components/ManualPaymentForm'
import { normalizeMerchant } from './lib/merchant'
import { betterMerchantName, mergeSightings } from './lib/identity'
import { exportState } from './lib/storage'
import { useHouseholdState } from './lib/useHouseholdState'
import type { SyncStatus } from './lib/sync'
import { CategoryProvider } from './lib/categoryContext'
import { cycleMonth, setCycleStartDay } from './lib/cycle'
import { splitEvents } from './lib/contextNotes'
import { directExpenses, readIncome } from './lib/income'
import type { MerchantFilter } from './lib/merchants'
import {
  answerSame,
  applyPayees,
  classifiedStores,
  groupPayees,
  joinStores,
  notesOnPayees,
  splitNames,
  withStoreRule,
  type Payee,
} from './lib/payee'
import { findMaybeRecurring, findRecurring, type Recurring } from './lib/recurring'
import { addMonths } from './lib/plan'
import { api, type AuthUser, type InviteInfo } from './lib/api'
import { availableMonths, summarize } from './lib/analytics'
import { budgetsForCategories } from './lib/budgets'
import { reassignTransactions, withCategories } from './lib/categories'
import { defaultMonth, todayIso } from './lib/coverage'
import { monthLabel } from './lib/format'
import { applyTheme, loadTheme, type Theme } from './lib/theme'
import { tr, trf, useLang } from './lib/i18n'
import ImportPanel from './components/ImportPanel'
import MovementsPanel from './components/MovementsPanel'
import AgentsPanel from './components/AgentsPanel'
import OshPanel from './components/OshPanel'
import NoteModal, { type NoteDraft } from './components/NoteModal'
import type { NoteTools } from './components/ContextNotes'
import type { StoreTools } from './components/StoreNames'
import Dashboard from './components/Dashboard'
import TransactionsTable from './components/TransactionsTable'
import MerchantsPanel from './components/MerchantsPanel'
import BudgetsPanel from './components/BudgetsPanel'
import SavingsPanel from './components/SavingsPanel'
import PlanPanel from './components/PlanPanel'
import AppDrawer from './components/AppDrawer'
import Sidebar, { type SidebarTab } from './components/Sidebar'
import AuthScreen from './components/AuthScreen'
import SettingsScreen, { type SettingsSection } from './components/SettingsScreen'
import { JoinDialog, NewHouseholdDialog } from './components/HouseholdDialogs'
import { useAuth } from './lib/useAuth'
import {
  IconBrandOutline,
  IconBudget,
  IconCategories,
  IconGoals,
  IconImport,
  IconMerchants,
  IconOverview,
  IconMenu,
  IconMoon,
  IconSearch,
  IconSun,
  IconSavings,
  IconTransactions,
  IconAgents,
  IconChat,
} from './components/Icons'
import CategoriesPanel from './components/CategoriesPanel'

type Tab =
  | 'dashboard'
  | 'plan'
  | 'budgets'
  | 'savings'
  | 'transactions'
  | 'osh'
  | 'agents'
  | 'merchants'
  | 'categories'
  | 'import'

type TabDef = SidebarTab<Tab>

/**
 * הניווט מחולק לשתי קבוצות: מסכים שמסתכלים בהם יום-יום, ומסכים שמסדרים בהם
 * את הנתונים ומגיעים אליהם לעיתים רחוקות. כל הלשוניות ברצף אחד נקראות כערימה,
 * וההפרדה נותנת להן היררכיה בלי להסתיר כלום מאחורי תפריט.
 */
const VIEW_TABS: TabDef[] = [
  { id: 'dashboard', label: 'סקירה', Icon: IconOverview },
  { id: 'plan', label: 'הכנסות ויעדים', Icon: IconGoals },
  { id: 'budgets', label: 'תקציבים', Icon: IconBudget },
  { id: 'savings', label: 'איפה לחסוך', Icon: IconSavings },
  { id: 'transactions', label: 'עסקאות', Icon: IconTransactions },
  { id: 'osh', label: 'שיחה עם Osh', Icon: IconChat },
  { id: 'agents', label: 'סוכנים', Icon: IconAgents },
]

const SETUP_TABS: TabDef[] = [
  { id: 'merchants', label: 'בתי עסק', Icon: IconMerchants },
  { id: 'categories', label: 'קטגוריות', Icon: IconCategories },
  { id: 'import', label: 'ייבוא', Icon: IconImport },
]

const ALL_TABS: TabDef[] = [...VIEW_TABS, ...SETUP_TABS]

/** תוצאת מיזוג של קובץ אחד לתוך הנתונים הקיימים */
export interface ImportSummary {
  added: number
  updated: number
  unchanged: number
  /** כבר היו במערכת, אך הגיעו הפעם ממקור אחר — נמנעה ספירה כפולה */
  alsoSeen: number
  /** סכום העסקאות החדשות בלבד */
  newTotal: number
}

/** תוצאת ייבוא של קובץ עובר ושב */
export interface MovementImportSummary {
  added: number
  unchanged: number
  /** תנועות עתידיות שטרם בוצעו — נשמרות, אך אינן נספרות */
  pending: number
  /** התחשבנויות כרטיס שזוהו ולא ייספרו כהוצאה */
  settlements: number
}

/**
 * שער ההזדהות.
 *
 * כל מה שמדבר עם השרת חי בתוך AppShell, שמורכב רק אחרי שיש משתמש —
 * כך אין בקשות שנשלחות לפני שידוע מי שולח אותן, וניתוק מפרק את זרם
 * העדכונים החי במקום להשאיר אותו פתוח מול חשבון שכבר יצא.
 */
export default function App() {
  const auth = useAuth()

  if (auth.loading) {
    return (
      <div className="app">
        <div className="empty">
          <h2>{tr('טוען…')}</h2>
          <p>{tr('מתחבר לשרת של Osh.it')}</p>
        </div>
      </div>
    )
  }

  if (auth.error && !auth.user) {
    return (
      <div className="app">
        <div className="empty">
          <h2>{tr('אין חיבור לשרת')}</h2>
          <p>
            {tr('לא הצלחנו להגיע ל-API של Osh.it.')} ({auth.error})
            <br />
            {tr('ודאו שהשרת רץ, ונסו לרענן.')}
          </p>
          <button className="btn" onClick={() => location.reload()}>
            {tr('רענון')}
          </button>
        </div>
      </div>
    )
  }

  if (!auth.user) {
    return (
      <AuthScreen
        needsSetup={auth.needsSetup}
        openRegistration={auth.openRegistration}
        invite={auth.invite}
        onLogin={auth.login}
        onRegister={auth.register}
      />
    )
  }

  // מפתח לפי מזהה המשתמש: החלפת חשבון מפרקת את כל המצב במקום לגרור
  // אליו נתונים של החשבון הקודם
  return (
    <AppShell
      key={auth.user.id}
      user={auth.user}
      onLogout={() => void auth.logout()}
      invite={auth.invite}
      inviteRejected={auth.inviteRejected}
      onInviteHandled={auth.clearInvite}
    />
  )
}

function AppShell({
  user,
  onLogout,
  invite,
  inviteRejected,
  onInviteHandled,
}: {
  user: AuthUser
  onLogout: () => void
  /** קישור הזמנה שנפתח כשכבר מחוברים — מוצג לאישור, לא ממומש לבד */
  invite: InviteInfo | null
  inviteRejected: boolean
  onInviteHandled: () => void
}) {
  const {
    households,
    activeId,
    state,
    setState,
    readOnly,
    blockedAt,
    status,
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
    reload,
  } = useHouseholdState()

  const [tab, setTab] = useState<Tab>('dashboard')
  const [month, setMonth] = useState<string>('')
  const [theme, setTheme] = useState<Theme>(() => loadTheme())
  /** יעד שנבחר במסך התכנון — מסנן את מסך העסקאות */
  const [goalFilter, setGoalFilter] = useState<string | null>(null)
  /** מסך העסקאות מציג את הכרטיסים או את חשבון הבנק */
  const [ledger, setLedger] = useState<'cards' | 'bank'>('cards')
  /** הסינון של מסך בתי העסק. נשמר כאן כי "חיובים קבועים" פותח אותו על מה שמחכה לתשובה */
  const [storeFilter, setStoreFilter] = useState<MerchantFilter>('all')
  const [drawerOpen, setDrawerOpen] = useState(false)
  /** החיפוש בכותרת — מוביל למסך העסקאות ומסנן אותו */
  const [query, setQuery] = useState('')
  /** האפליקציה עצמה, או מסך ההגדרות שמחליף אותה */
  const [screen, setScreen] = useState<'app' | 'settings'>('app')
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('households')
  const [dialog, setDialog] = useState<'new' | 'join' | null>(null)
  /**
   * קבצים שקריאתם הסתיימה כשמשק הבית שלהם כבר לא היה על המסך. הם לא נכתבים
   * לבית שהחליף אותו, והרשימה נשארת עד שסוגרים אותה או מייבאים אותם שוב:
   * בלעדיה הייבוא היה נראה שלם.
   */
  const [missedFiles, setMissedFiles] = useState<Array<{ householdId: string; name: string }>>([])
  /** החלון שמספרים בו מה קרה. שייך למשק הבית שבו נפתח, ונסגר כשעוברים לאחר */
  const [noteModal, setNoteModal] = useState<{ householdId: string; draft: NoteDraft; onSaved?: () => void } | null>(null)
  /** הודעות ל-Osh שהתחילו לכתוב ועוד לא נשלחו, לפי משק בית */
  const oshDrafts = useRef<Record<string, string>>({})
  /** הפתיחה ש"לדבר על זה" כתב. כל עוד לא הוסיפו לה כלום, ההצעה הבאה מחליפה אותה */
  const oshOpening = useRef('')

  function openSettings(section: SettingsSection) {
    setSettingsSection(section)
    setScreen('settings')
    setDrawerOpen(false)
    window.scrollTo(0, 0)
  }

  // צפייה בלבד: אין מסך ייבוא, וגם לא נשארים בו אם ההרשאה ירדה באמצע
  useEffect(() => {
    if (readOnly && tab === 'import') setTab('dashboard')
  }, [readOnly, tab])

  useEffect(() => applyTheme(theme), [theme])
  // מרנדר מחדש כשהשפה מתחלפת. ההחלה על המסמך נעשית ב-main לפני הרינדור הראשון
  useLang()

  // הייבוא צריך להשוות מול הנתונים הנוכחיים ולהחזיר סיכום מיד,
  // ולכן הוא קורא מ-ref ולא ממתין לעדכון ה-state
  const stateRef = useRef(state)
  stateRef.current = state

  /*
   * מוחל לפני כל חישוב, כאן ובילדים, כדי שכולם יראו את אותו גבול מחזור. כל חישוב
   * שנשען על חודשים מקבל את cycleDay בתלויות שלו: הוא לא היה רץ מחדש כשהיום משתנה.
   */
  const cycleDay = state.settings?.cycleStartDay ?? 1
  setCycleStartDay(cycleDay)

  /** בתי העסק: כל השמות שאותו גוף מגיע בהם, וההגדרות שלכם לכולם יחד */
  const payees = useMemo(
    () => groupPayees(state.transactions, state.merchantRules),
    [state.transactions, state.merchantRules],
  )
  /** העסקאות כפי שכל המסכים רואים אותן: מפתח, שם והגדרות של בית העסק כולו */
  const transactions = useMemo(() => applyPayees(state.transactions, payees), [state.transactions, payees])
  const contextNotes = useMemo(() => notesOnPayees(state.contextNotes, payees), [state.contextNotes, payees])

  /** תדירות החיוב לכל בית עסק, במפה נוחה לחיפוש */
  const frequencies = useMemo(() => {
    const map: Record<string, Frequency> = {}
    for (const { key, rule } of payees.values()) if (rule.frequency) map[key] = rule.frequency
    return map
  }, [payees])

  /**
   * מה שזוהה לבד כחיוב קבוע. הטבלאות מציגות אותו במקום "חודשי" לכולם, ורק על
   * השגרה: קנייה שסומנה כחד-פעמית לא הופכת בית עסק לקבוע.
   */
  const { recurring, maybe, detected } = useMemo(() => {
    const { everyday } = splitEvents(transactions, contextNotes)
    const recurring = findRecurring(everyday, frequencies)
    const maybe = findMaybeRecurring(everyday, recurring, frequencies)
    const detected: Record<string, Recurring> = {}
    for (const r of recurring) if (!r.ended) detected[r.merchantKey] = r
    return { recurring, maybe, detected }
  }, [transactions, contextNotes, frequencies, cycleDay])

  /*
   * בני הבית שאפשר לשייך אליהם תנועה.
   *
   * נאספים מהשמות שכבר הוקלדו — בעלי ההכנסות ושיוכים קיימים — ולא
   * מרשימה נפרדת, כדי שלא יהיה מקום שני שצריך לתחזק בו את אותם שמות.
   */
  const people = useMemo(
    () =>
      [
        ...new Set(
          [
            ...state.incomes.map((i) => i.owner),
            ...state.accountMovements.map((m) => m.person),
          ].filter((p): p is string => !!p && p.trim() !== ''),
        ),
      ].sort(),
    [state.incomes, state.accountMovements],
  )

  const dataMonths = useMemo(() => availableMonths(transactions), [transactions, cycleDay])

  /*
   * בורר החודשים מציג רצף מלא ולא רק חודשים שיש בהם נתונים.
   *
   * קודם אפשר היה לבחור אך ורק חודש שכבר יובא, ולכן לא הייתה דרך לפתוח
   * חודש חדש — להזין בו הכנסה או להסתכל עליו לפני שהגיע קובץ. חודש ריק
   * הוא מצב לגיטימי, והרשימה נמשכת עד החודש הנוכחי גם אם טרם יובא. חודש שיש עליו
   * רק עו"ש נכלל גם הוא: ההכנסות שלו כבר ידועות.
   */
  const months = useMemo(() => {
    const thisMonth = todayIso().slice(0, 7)
    const bankMonths = state.accountMovements.filter((m) => !m.pending).map((m) => cycleMonth(m.date))
    const known = [...dataMonths, ...bankMonths, thisMonth].filter((m) => /^\d{4}-\d{2}$/.test(m)).sort()
    const list: string[] = []
    for (let m = known[0]; m <= known[known.length - 1]; m = addMonths(m, 1)) list.push(m)
    return list.reverse()
  }, [dataMonths, state.accountMovements, cycleDay])

  /*
   * נפתחים על החודש האחרון שיש עליו תמונה מלאה, ולא על האחרון שיש בו משהו.
   * קובץ שיובא היום כבר מכיל קניות שיחויבו בחודש הבא, והמסך היה נפתח על חודש
   * עתידי עם 15 עסקאות.
   */
  const openingMonth = useMemo(() => defaultMonth(transactions), [transactions, cycleDay])
  const activeMonth = [month, openingMonth].find((m) => m && months.includes(m)) ?? months[0] ?? ''

  /** קובץ שלא נקלט נרשם למשק הבית שאליו יובא, ויורד מהרשימה כשהוא נקלט בו */
  function noteImport(name: string, taken: boolean) {
    if (!activeId) return
    const file = { householdId: activeId, name }
    setMissedFiles((all) => [
      ...all.filter((f) => f.householdId !== file.householdId || f.name !== name),
      ...(taken ? [] : [file]),
    ])
  }

  /**
   * ממזג קובץ חדש לתוך הנתונים הקיימים ומדווח מה בדיוק קרה.
   * הזיהוי נעשה לפי מזהה העסקה, ולכן ייבוא של אותו חודש שוב יזהה
   * רק את מה שהתווסף מאז, וכן יעדכן עסקאות שקיבלו בינתיים סכום או תאריך חיוב סופי.
   *
   * ‏null כשהקובץ לא נקלט, כי משק הבית שממנו התחיל הייבוא כבר לא על המסך.
   */
  function importTransactions(incoming: Transaction[], fileName: string): ImportSummary | null {
    const existing = new Map(stateRef.current.transactions.map((t) => [t.id, t]))
    const summary: ImportSummary = { added: 0, updated: 0, unchanged: 0, alsoSeen: 0, newTotal: 0 }

    for (const t of incoming) {
      const prev = existing.get(t.id)
      if (!prev) {
        summary.added++
        summary.newTotal += t.amount
      } else if (
        prev.amount !== t.amount ||
        prev.chargeDate !== t.chargeDate ||
        prev.category !== t.category
      ) {
        summary.updated++
      } else {
        summary.unchanged++
        // כבר הייתה, אבל מקובץ אחר — זה מה שמונע ספירה כפולה בין מקורות
        const from = t.sightings?.[0]?.file
        if (from && !(prev.sightings ?? []).some((s) => s.file === from)) summary.alsoSeen++
      }
    }

    /*
     * קופצים לחודש העדכני שהקובץ הביא.
     *
     * החודש הנבחר נשמר ב-state, ולכן ייבוא של ספטמבר בזמן שאוגוסט פתוח
     * השאיר את המסך על אוגוסט — הנתונים אכן נכנסו, אבל נראה כאילו הייבוא
     * לא עשה כלום. זה בדיוק מה שנראה כמו "הקובץ לא נקלט".
     */
    const newest = defaultMonth(incoming)

    const taken = setState((prev) => {
      const byId = new Map(prev.transactions.map((t) => [t.id, t]))
      for (const t of incoming) {
        const existing = byId.get(t.id)
        // עסקה שכבר קיימת אינה נדרסת: המקורות נצברים, והשם הארוך יותר מנצח
        // (הבנק מקצר ל-14 תווים, ולכן מקור אחר כמעט תמיד מדויק יותר).
        // סימון חד-פעמי ושיוך לאדם נעשו ביד, ולא קיימים באף קובץ
        byId.set(
          t.id,
          existing
            ? {
                ...t,
                merchant: betterMerchantName(existing.merchant, t.merchant),
                sightings: mergeSightings(existing.sightings, t.sightings),
                oneOff: existing.oneOff,
                person: existing.person,
              }
            : t,
        )
      }
      return {
        ...prev,
        transactions: [...byId.values()],
        importedFiles: prev.importedFiles.includes(fileName)
          ? prev.importedFiles
          : [...prev.importedFiles, fileName],
      }
    })
    noteImport(fileName, taken)
    if (!taken) return null
    if (newest) setMonth(newest)

    return summary
  }

  /**
   * ממזג קובץ עובר ושב.
   *
   * סימון חד-פעמי ושיוך לאדם הם עבודה ידנית של המשתמש, ולכן ייבוא חוזר
   * של אותו קובץ מעדכן את הנתונים מהבנק אך משאיר אותם על כנם.
   */
  function importMovements(incoming: AccountMovement[], fileName: string): MovementImportSummary | null {
    const existing = new Map(stateRef.current.accountMovements.map((m) => [m.id, m]))
    const summary: MovementImportSummary = { added: 0, unchanged: 0, pending: 0, settlements: 0 }
    for (const m of incoming) {
      if (existing.has(m.id)) summary.unchanged++
      else summary.added++
      if (m.pending) summary.pending++
      if (m.kind === 'card_settlement') summary.settlements++
    }

    const taken = setState((prev) => {
      const byId = new Map(prev.accountMovements.map((m) => [m.id, m]))
      for (const m of incoming) {
        const was = byId.get(m.id)
        byId.set(m.id, was ? { ...m, oneOff: was.oneOff, person: was.person } : m)
      }
      return {
        ...prev,
        accountMovements: [...byId.values()].sort((a, b) => b.date.localeCompare(a.date)),
        importedFiles: prev.importedFiles.includes(fileName)
          ? prev.importedFiles
          : [...prev.importedFiles, fileName],
      }
    })

    noteImport(fileName, taken)
    return taken ? summary : null
  }

  /** מסמן קנייה כחד-פעמית, או מבטל את הסימון. היא נשארת בחודש שלה ויוצאת מהממוצעים */
  function setTransactionOneOff(id: string, oneOff: boolean) {
    setState((prev) => ({
      ...prev,
      transactions: prev.transactions.map((t) => (t.id === id ? { ...t, oneOff: oneOff || undefined } : t)),
    }))
  }

  function saveNote(note: ContextNote): boolean {
    return setState((prev) => ({
      ...prev,
      contextNotes: prev.contextNotes.some((n) => n.id === note.id)
        ? prev.contextNotes.map((n) => (n.id === note.id ? note : n))
        : [...prev.contextNotes, note],
    }))
  }

  function deleteNote(id: string) {
    setState((prev) => ({ ...prev, contextNotes: prev.contextNotes.filter((n) => n.id !== id) }))
  }

  /** מסמן תנועה כחד-פעמית, או מבטל את הסימון */
  function setMovementOneOff(id: string, oneOff: boolean) {
    setState((prev) => ({
      ...prev,
      accountMovements: prev.accountMovements.map((m) => (m.id === id ? { ...m, oneOff } : m)),
    }))
  }

  /** משייך תנועה לבן בית. מחרוזת ריקה מסירה את השיוך */
  function setMovementPerson(id: string, person: string) {
    setState((prev) => ({
      ...prev,
      accountMovements: prev.accountMovements.map((m) =>
        m.id === id ? { ...m, ...(person ? { person } : { person: undefined }) } : m,
      ),
    }))
  }

  /**
   * מוסיף או מעדכן תשלום שהוזן ידנית.
   * תשלומים כאלה מקבלים מזהה משלהם ואינם מתנגשים במזהים שנגזרים מקובץ הבנק,
   * ולכן ייבוא עתידי לא ידרוס אותם ולא ייצור עותק שני.
   */
  function saveManualPayment(draft: ManualPaymentDraft, frequency: Frequency | undefined) {
    const merchantKey = normalizeMerchant(draft.merchant)
    setState((prev) => {
      const id = draft.id ?? `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
      const tx: Transaction = {
        id,
        card: draft.paidVia ? `דרך ${draft.paidVia}` : 'תשלום ידני',
        merchant: draft.merchant,
        merchantKey,
        date: draft.date,
        chargeDate: draft.date,
        amount: draft.amount,
        originalAmount: draft.amount,
        currency: 'ILS',
        kind: 'תשלום ידני',
        installment: null,
        category: draft.category,
        necessity: draft.necessity,
        source: 'ידני',
        manual: true,
        paidVia: draft.paidVia || undefined,
      }

      const existingIdx = prev.transactions.findIndex((t) => t.id === id)
      const transactions =
        existingIdx >= 0
          ? prev.transactions.map((t) => (t.id === id ? tx : t))
          : [...prev.transactions, tx]

      // התדירות נשמרת ברמת בית העסק כדי שתחול גם על החיובים הבאים שלו
      const payees = groupPayees(transactions, prev.merchantRules)
      const merchantRules = withStoreRule(prev.merchantRules, payees, merchantKey, { frequency })

      const annotations = { ...prev.annotations }
      if (draft.note) annotations[id] = { ...(annotations[id] ?? {}), note: draft.note }

      return { ...prev, transactions, merchantRules, annotations }
    })
  }

  /** מחיקה מותרת רק לתשלומים ידניים — עסקאות מהבנק הן מקור אמת ואין לערוך אותן */
  function deleteTransaction(id: string) {
    setState((prev) => {
      const target = prev.transactions.find((t) => t.id === id)
      if (!target?.manual) return prev
      const annotations = { ...prev.annotations }
      delete annotations[id]
      return { ...prev, transactions: prev.transactions.filter((t) => t.id !== id), annotations }
    })
  }

  function setAnnotation(transactionId: string, patch: Partial<TxAnnotation>) {
    setState((prev) => {
      const next: TxAnnotation = { ...(prev.annotations[transactionId] ?? {}), ...patch }
      const annotations = { ...prev.annotations }
      // הערה ריקה לגמרי נמחקת כדי לא לצבור רשומות ריקות
      if (!next.reference && !next.note && !next.goalId) delete annotations[transactionId]
      else annotations[transactionId] = next
      return { ...prev, annotations }
    })
  }

  /** שינוי בבתי העסק, לפי מה שהם ברגע הכתיבה */
  function changeStores(change: (rules: MerchantRule[], payees: Map<string, Payee>) => MerchantRule[]) {
    setState((prev) => ({
      ...prev,
      merchantRules: change(prev.merchantRules, groupPayees(prev.transactions, prev.merchantRules)),
    }))
  }

  function setMerchantRule(merchantKey: string, patch: Partial<Omit<MerchantRule, 'merchantKey'>>) {
    changeStores((rules, payees) => withStoreRule(rules, payees, merchantKey, patch))
  }

  function setBudget(category: CategoryId, limit: number) {
    setState((prev) => {
      const rest = prev.budgets.filter((b) => b.category !== category)
      const next: Budget[] = limit > 0 ? [...rest, { category, limit }] : rest
      return { ...prev, budgets: next }
    })
  }

  /** מרוקן את תוכן משק הבית אך משאיר את ערכת הקטגוריות שלו על כנה */
  function resetAll() {
    if (!confirm(tr('למחוק את כל העסקאות, התקציבים והיעדים של משק הבית הזה? הפעולה אינה הפיכה.')))
      return
    setState((prev) => ({
      ...prev,
      transactions: [],
      budgets: [],
      merchantRules: [],
      importedFiles: [],
      annotations: {},
      incomes: [],
      goals: [],
      plannedChanges: [],
      accountMovements: [],
      contextNotes: [],
    }))
    setTab('import')
  }

  /**
   * שומר את ערכת הקטגוריות, ומנתק תקציבים, יעדים וכללי בית עסק מקטגוריה שהוסרה.
   *
   * כל מחיקה של קטגוריה מגיעה לכאן: גם זו שהעבירה קודם עסקאות (reassignCategory)
   * וגם זו שלא היו לה עסקאות.
   */
  function setCategories(categories: Category[]) {
    setState((prev) => withCategories(prev, categories))
  }

  /** מעביר עסקאות, וכללי בית עסק, מקטגוריה שנמחקת אל קטגוריה אחרת */
  function reassignCategory(from: CategoryId, to: CategoryId) {
    setState((prev) => reassignTransactions(prev, from, to))
  }

  /** מעלה לשרת נתונים שנשמרו בגרסה שרצה כולה בדפדפן */
  async function migrateLocalData() {
    const local = pendingLocalImport()
    if (!local || !activeId) return
    if (
      !confirm(
        `${trf('נמצאו נתונים שנשמרו בדפדפן מגרסה קודמת ({n} עסקאות).', {
          n: local.transactions?.length ?? 0,
        })}
` + tr('להעלות אותם למשק הבית הפעיל? הנתונים הקיימים בו יוחלפו.'),
      )
    )
      return
    // ערכת הקטגוריות של משק הבית נשמרת — בגרסה הישנה היא לא הייתה חלק מהנתונים
    await api.importState(activeId, { ...local, categories: state.categories })
    consumeLocalImport()
    await reload()
    await refreshHouseholds()
  }

  /*
   * יש נתונים גם כשיובא רק קובץ עובר ושב.
   *
   * המסך הריק חוסם את כל הלשוניות, ולכן בדיקה על עסקאות בלבד הייתה
   * מסתירה את ההכנסות ואת חשבון הבנק בדיוק אחרי ייבוא שהצליח.
   */
  const hasData = transactions.length > 0 || state.accountMovements.length > 0

  /*
   * מספרים קטנים בסרגל: חריגות תקציב באדום — זה מה שדורש תשומת לב —
   * ומספר העסקאות בחודש בשקט, כהקשר.
   */
  const monthSummary = useMemo(() => summarize(transactions, activeMonth), [transactions, activeMonth, cycleDay])

  /* ההכנסות כפי שהן בקובץ העו"ש, ומה שיצא מהחשבון בלי לעבור בכרטיס */
  const income = useMemo(
    () => readIncome(state.incomes, state.accountMovements, state.contextNotes),
    [state.incomes, state.accountMovements, state.contextNotes, cycleDay],
  )
  const direct = useMemo(
    () => directExpenses(state.accountMovements, transactions),
    [state.accountMovements, transactions, cycleDay],
  )
  const budgetOverruns = budgetsForCategories(state.budgets, state.categories).filter((b) => {
    const spent = monthSummary.byCategory.find((c) => c.category === b.category)?.total ?? 0
    return spent > b.limit
  }).length
  const badges: Partial<Record<Tab, TabDef['badge']>> = {
    budgets: { value: budgetOverruns, tone: 'alert' },
    transactions: { value: monthSummary.count, tone: 'quiet' },
  }
  const withBadges = (tabs: TabDef[]) => tabs.map((t) => ({ ...t, badge: badges[t.id] }))
  const navGroups = [
    { title: 'מסכים', tabs: withBadges(VIEW_TABS) },
    {
      title: 'הגדרות ונתונים',
      tabs: withBadges(readOnly ? SETUP_TABS.filter((t) => t.id !== 'import') : SETUP_TABS),
    },
  ]

  // בטלפון אין סרגל צד, ולכן הכותרת אומרת באיזה מסך אנחנו
  const subtitle = tr(ALL_TABS.find((x) => x.id === tab)?.label ?? '')

  /*
   * המתג בכותרת הוא בהיר/כהה בלבד, כמו בעיצוב. במצב "לפי המערכת" מסומן
   * המצב שנראה כרגע בפועל; "לפי המערכת" עצמו נשאר זמין במגירה.
   */
  const systemDark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
  const effectiveDark = theme === 'dark' || (theme === 'auto' && systemDark)
  const monthIndex = months.indexOf(activeMonth)
  const activeHousehold = households.find((h) => h.id === activeId) ?? null
  /** שם של משק בית אחר מזה שעל המסך. null כשהכוונה למה שרואים, ואין צורך לנקוב בשם */
  const nameElsewhere = (id: string) =>
    id === activeId ? null : (households.find((h) => h.id === id)?.name ?? null)

  if (status === 'loading' && !households.length) {
    return (
      <div className="app">
        <div className="empty">
          <h2>{tr('טוען…')}</h2>
          <p>{tr('מתחבר לשרת של Osh.it')}</p>
        </div>
      </div>
    )
  }

  if (status === 'offline' && !households.length) {
    return (
      <div className="app">
        <div className="empty">
          <h2>{tr('אין חיבור לשרת')}</h2>
          <p>
            {tr('לא הצלחנו להגיע ל-API של Osh.it.')}{loadError ? ` (${loadError})` : ''}
            <br />
            {tr('ודאו שהשרת רץ, ונסו לרענן.')}
          </p>
          <button className="btn" onClick={() => location.reload()}>
            {tr('רענון')}
          </button>
        </div>
      </div>
    )
  }

  const stores: StoreTools = {
    payees,
    readOnly,
    onSplit: (merchantKey, names) =>
      changeStores((rules, payees) => {
        const payee = payees.get(merchantKey)
        return payee ? splitNames(rules, payee, names) : rules
      }),
    onJoin: (into, merchantKey) =>
      changeStores((rules, payees) => {
        const [a, b] = [payees.get(into), payees.get(merchantKey)]
        return a && b && a !== b ? joinStores(rules, a, b) : rules
      }),
    onAnswer: (a, b, same) => changeStores((rules) => answerSame(rules, a, b, same)),
  }

  const notes: NoteTools = {
    notes: contextNotes,
    transactions,
    readOnly,
    onOpen: (draft, onSaved) => activeId && setNoteModal({ householdId: activeId, draft, onSaved }),
    onSave: saveNote,
    onDelete: deleteNote,
  }

  const ledgerSwitch = (
    <div className="control-row">
      <div className="seg" role="group" aria-label={tr('מה להציג')}>
        <button className={ledger === 'cards' ? 'on' : ''} aria-pressed={ledger === 'cards'} onClick={() => setLedger('cards')}>
          {tr('כרטיסים ותשלומים')}
        </button>
        <button className={ledger === 'bank' ? 'on' : ''} aria-pressed={ledger === 'bank'} onClick={() => setLedger('bank')}>
          {tr('חשבון הבנק')}
        </button>
      </div>
    </div>
  )

  const dialogs = (
    <>
      {dialog === 'new' && (
        <NewHouseholdDialog
          usedColors={households.map((h) => h.color.toLowerCase())}
          onCreate={(input) => createHousehold(input)}
          onClose={() => setDialog(null)}
        />
      )}
      {(dialog === 'join' || invite) && (
        <JoinDialog
          invite={dialog === 'join' ? null : invite}
          onJoined={async (result) => {
            onInviteHandled()
            await refreshHouseholds()
            await switchHousehold(result.householdId)
          }}
          onClose={() => {
            onInviteHandled()
            setDialog(null)
          }}
        />
      )}
    </>
  )

  if (screen === 'settings') {
    return (
      <>
        {dialogs}
        <SettingsScreen
          section={settingsSection}
          onSection={setSettingsSection}
          onBack={() => setScreen('app')}
          user={user}
          onLogout={onLogout}
          theme={theme}
          onSetTheme={setTheme}
          households={{
            households,
            activeId,
            onSwitch: switchHousehold,
            onNew: () => setDialog('new'),
            onJoin: () => setDialog('join'),
            onUpdate: updateHousehold,
            onDelete: deleteHousehold,
            onRefresh: refreshHouseholds,
          }}
        />
      </>
    )
  }

  return (
    <CategoryProvider categories={state.categories}>
    {dialogs}
    {noteModal && noteModal.householdId === activeId && (
      <NoteModal
        draft={noteModal.draft}
        transactions={transactions}
        onClose={() => setNoteModal(null)}
        onSave={(note) => {
          if (saveNote(note)) noteModal.onSaved?.()
          setNoteModal(null)
        }}
      />
    )}
    <AppDrawer
      open={drawerOpen}
      onClose={() => setDrawerOpen(false)}
      groups={navGroups}
      activeTab={tab}
      onSelectTab={setTab}
      households={households}
      activeHouseholdId={activeId}
      onSwitchHousehold={(id) => void switchHousehold(id)}
      onCreateHousehold={() => setDialog('new')}
      onOpenSettings={() => openSettings('households')}
      user={user}
      onLogout={onLogout}
      theme={theme}
      onSetTheme={setTheme}
    />

    <div className="shell">
    <Sidebar
      groups={navGroups}
      activeTab={tab}
      onSelectTab={setTab}
      households={households}
      activeHouseholdId={activeId}
      onSwitchHousehold={(id) => void switchHousehold(id)}
      onCreateHousehold={() => setDialog('new')}
      onManageHouseholds={() => openSettings('households')}
      user={user}
      onOpenSettings={() => openSettings('account')}
      onLogout={onLogout}
    />

    <div className="app">
      <header className="topbar">
        <button
          className="icon-btn mobile-only"
          onClick={() => setDrawerOpen(true)}
          aria-label={tr('פתיחת התפריט')}
          aria-expanded={drawerOpen}
          title={tr('תפריט')}
        >
          <IconMenu />
        </button>

        <div className="logo mobile-only">
          <span className="logo-mark" aria-hidden>
            <IconBrandOutline size={30} />
          </span>
          <div className="logo-text">
            <b>Osh.it</b>
            <small>{subtitle}</small>
          </div>
        </div>

        {hasData && months.length > 0 && (
          <div className="month-stepper">
            {/* הראשון הוא אחורה והשני קדימה, והדפדפן הופך את התווים האלה בעצמו בעברית */}
            <button
              className="month-step"
              onClick={() => setMonth(months[monthIndex + 1])}
              disabled={monthIndex >= months.length - 1}
              aria-label={tr('חודש קודם')}
            >
              <span aria-hidden>‹</span>
            </button>
            <label className="month-label">
              <span>{monthLabel(activeMonth)}</span>
              <select
                value={activeMonth}
                onChange={(e) => setMonth(e.target.value)}
                aria-label={tr('בחירת חודש')}
              >
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthLabel(m)}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="month-step"
              onClick={() => setMonth(months[monthIndex - 1])}
              disabled={monthIndex <= 0}
              aria-label={tr('חודש הבא')}
            >
              <span aria-hidden>›</span>
            </button>
          </div>
        )}

        {hasData && (
          <label className="top-search">
            <IconSearch size={16} />
            <input
              type="search"
              value={query}
              placeholder={tr('חיפוש בית עסק, אסמכתא או הערה')}
              aria-label={tr('חיפוש')}
              onChange={(e) => {
                setQuery(e.target.value)
                // ממסך אחר מחפשים בית עסק, ולכן נפתחים על הכרטיסים. במסך עצמו החיפוש נשאר במקומו
                if (e.target.value && tab !== 'transactions') {
                  setLedger('cards')
                  setTab('transactions')
                }
              }}
            />
          </label>
        )}

        <div className="top-actions">
          <SyncBadge
            status={status}
            loadError={loadError}
            saveFailure={saveFailure && { message: saveFailure.message, elsewhere: nameElsewhere(saveFailure.householdId) }}
            liveAt={liveAt}
          />

          <div className="seg theme-seg" role="group" aria-label={tr('מצב תצוגה')}>
            <button className={!effectiveDark ? 'on' : ''} aria-pressed={!effectiveDark} onClick={() => setTheme('light')}>
              <IconSun size={15} />
              <span>{tr('בהיר')}</span>
            </button>
            <button className={effectiveDark ? 'on' : ''} aria-pressed={effectiveDark} onClick={() => setTheme('dark')}>
              <IconMoon size={15} />
              <span>{tr('כהה')}</span>
            </button>
          </div>

          {!readOnly && (
            <button className="btn import-btn" onClick={() => setTab('import')}>
              {tr('ייבוא דוח')}
            </button>
          )}
        </div>
      </header>

      <main className={`main ${tab === 'transactions' ? 'wide' : ''}`}>
        {/* מפתח לכל התנגשות: הודעה שמופיעה מחדש מהבהבת ומוקראת שוב */}
        {conflicts.map(({ householdId, at }) => (
          <ConflictNotice
            key={`${householdId}-${at}`}
            elsewhere={nameElsewhere(householdId)}
            screen={loaded ? 'latest' : status === 'loading' ? 'loading' : 'outdated'}
            onDismiss={() => dismissConflict(householdId)}
          />
        ))}
        {inviteRejected && (
          <div className="notice warn notice-row" role="status">
            <span className="grow">{tr('קישור ההזמנה כבר לא תקף: פג תוקפו, כבר נוצל, או שבוטל. בקשו קישור חדש.')}</span>
            <button className="link-btn" onClick={onInviteHandled}>
              {tr('הבנתי')}
            </button>
          </div>
        )}
        {households.map(({ id, name }) => {
          const files = missedFiles.filter((f) => f.householdId === id)
          return files.length ? (
            <div key={id} className="notice warn notice-row" role="alert">
              <span className="grow">
                {trf('קבצים שלא יובאו ל"{name}": {files}. בזמן שהם נקראו משק הבית שעל המסך התחלף, או שעוד לא סיים להיטען. פתחו את "{name}" וייבאו אותם שוב.', {
                  name,
                  files: files.map((f) => f.name).join(', '),
                })}
              </span>
              <button className="link-btn" onClick={() => setMissedFiles((all) => all.filter((f) => f.householdId !== id))}>
                {tr('הבנתי')}
              </button>
            </div>
          ) : null
        })}
        {readOnly && activeHousehold && <ReadOnlyNotice name={activeHousehold.name} blockedAt={blockedAt} />}
        {activeHousehold?.role === 'owner' && pendingLocalImport() && households.length > 0 && (
          <div className="notice warn" style={{ marginBottom: 16 }}>
            {tr('נמצאו נתונים ששמרתם בדפדפן לפני שהאפליקציה עברה לשרת.')}{' '}
            <button className="link-btn" onClick={() => void migrateLocalData()}>
              {tr('העלאה למשק הבית הפעיל ←')}
            </button>
          </div>
        )}
        {!households.length ? (
          /* אפשרי אחרי עזיבת משק הבית האחרון שחלקנו עם מישהו */
          <div className="empty">
            <h2>{tr('אין לכם משק בית')}</h2>
            <p>{tr('צרו משק בית חדש, או בקשו קישור הזמנה ממי שכבר מנהל אחד.')}</p>
            <div className="empty-actions">
              <button className="btn" onClick={() => setDialog('new')}>
                {tr('יצירת משק בית')}
              </button>
              <button className="btn ghost" onClick={() => setDialog('join')}>
                {tr('הצטרפות בקוד הזמנה')}
              </button>
            </div>
          </div>
        ) : !hasData && !['import', 'agents', 'osh'].includes(tab) ? (
          <div className="empty">
            <h2>{tr('עוד אין נתונים')}</h2>
            {readOnly ? (
              <p>{tr('אחרי ייבוא קובץ בהרשאת עריכה, הנתונים יופיעו כאן.')}</p>
            ) : (
              <>
                <p>{tr('ייבאו את קובץ האקסל של פירוט כרטיסי האשראי כדי להתחיל.')}</p>
                <button className="btn" onClick={() => setTab('import')}>
                  {tr('מעבר לייבוא')}
                </button>
              </>
            )}
          </div>
        ) : (
          <>
            {tab === 'dashboard' && (
              <Dashboard
                transactions={transactions}
                month={activeMonth}
                income={income}
                direct={direct}
                notes={notes}
                goals={state.goals}
                annotations={state.annotations}
                onGoToPlan={() => setTab('plan')}
              />
            )}
            {tab === 'budgets' && (
              <BudgetsPanel
                transactions={transactions}
                month={activeMonth}
                budgets={state.budgets}
                notes={notes}
                onSetBudget={setBudget}
              />
            )}
            {tab === 'savings' && activeId && (
              <SavingsPanel
                key={activeId}
                householdId={activeId}
                isOwner={activeHousehold?.role === 'owner'}
                state={state}
                transactions={transactions}
                frequencies={frequencies}
                notes={notes}
                stores={stores}
                subscribe={subscribeOsh}
                onSetMerchantRule={setMerchantRule}
                onSetOneOff={setTransactionOneOff}
                onSetBudget={setBudget}
                maybe={maybe}
                onShowStores={(filter) => {
                  setStoreFilter(filter)
                  setTab('merchants')
                }}
                onAskOsh={(text) => {
                  // הודעה שהתחילו לכתוב לא נמחקת בגלל לחיצה כאן
                  const draft = (oshDrafts.current[activeId] ?? '').trimEnd()
                  const started = draft && draft !== oshOpening.current.trimEnd()
                  if (!started) oshDrafts.current[activeId] = text
                  else if (!draft.includes(text.trimEnd())) oshDrafts.current[activeId] = `${draft}\n\n${text}`
                  oshOpening.current = text
                  setTab('osh')
                }}
              />
            )}
            {tab === 'plan' && (
              <PlanPanel
                state={state}
                transactions={transactions}
                month={activeMonth}
                book={income}
                direct={direct}
                notes={notes}
                onImport={() => setTab('import')}
                onSetIncomes={(incomes) => setState((p) => ({ ...p, incomes }))}
                onSetGoals={(goals) => setState((p) => ({ ...p, goals }))}
                onSetChanges={(plannedChanges) => setState((p) => ({ ...p, plannedChanges }))}
                onSetSettings={(settings) => setState((p) => ({ ...p, settings }))}
                onShowGoalExpenses={(goalId) => {
                  setGoalFilter(goalId)
                  setLedger('cards')
                  setTab('transactions')
                }}
              />
            )}
            {tab === 'osh' && activeId && (
              <OshPanel
                key={activeId}
                householdId={activeId}
                householdName={activeHousehold?.name ?? ''}
                isOwner={activeHousehold?.role === 'owner'}
                state={state}
                transactions={transactions}
                notes={notes}
                drafts={oshDrafts}
                subscribe={subscribeOsh}
                onApply={setState}
              />
            )}
            {tab === 'agents' && activeId && (
              /*
               * המפתח מתחיל את המסך מחדש בכל משק בית. בלעדיו היומן המורחב וטיוטות של
               * התיק והסוכנים נשארו על המסך אחרי מעבר, ושמירה כתבה אותם לבית החדש.
               */
              <AgentsPanel
                key={activeId}
                householdId={activeId}
                isOwner={activeHousehold?.role === 'owner'}
                subscribe={subscribeAgentEvents}
              />
            )}
            {tab === 'transactions' && ledger === 'bank' && (
              <MovementsPanel
                switcher={ledgerSwitch}
                movements={state.accountMovements}
                transactions={transactions}
                month={activeMonth}
                query={query}
                onQueryChange={setQuery}
                income={income}
                people={people}
                onSetOneOff={setMovementOneOff}
                onSetPerson={setMovementPerson}
                onImport={() => setTab('import')}
                onShowIncome={() => setTab('plan')}
              />
            )}
            {tab === 'transactions' && ledger === 'cards' && (
              <TransactionsTable
                switcher={ledgerSwitch}
                transactions={transactions}
                month={activeMonth}
                annotations={state.annotations}
                goals={state.goals}
                frequencies={frequencies}
                detected={detected}
                notes={notes}
                goalFilter={goalFilter}
                query={query}
                onQueryChange={setQuery}
                onClearGoalFilter={() => setGoalFilter(null)}
                onSetMerchantRule={setMerchantRule}
                onSetAnnotation={setAnnotation}
                onSetOneOff={setTransactionOneOff}
                onSaveManual={saveManualPayment}
                onDeleteManual={deleteTransaction}
              />
            )}
            {tab === 'categories' && (
              /*
               * השימוש נספר על העסקאות אחרי כללי בית העסק, כי שם נשמר כל שיוך ידני.
               * על העסקאות הגולמיות, קטגוריה שכל העסקאות שלה שויכו ידנית נראתה
               * לא בשימוש, ונמחקה בלי לשאול לאן להעביר אותן.
               */
              <CategoriesPanel
                categories={state.categories}
                transactions={transactions}
                onChange={setCategories}
                onReassign={reassignCategory}
              />
            )}
            {tab === 'merchants' && (
              <MerchantsPanel
                key={activeId} // עמוד, שורה פתוחה ושם בעריכה לא עוברים למשק בית אחר
                transactions={transactions}
                stores={stores}
                recurring={recurring}
                maybe={maybe}
                filter={storeFilter}
                onFilter={setStoreFilter}
                onSetMerchantRule={setMerchantRule}
              />
            )}
            {tab === 'import' && (
              <ImportPanel
                key={activeId} // תוצאות של ייבוא לא מוצגות תחת השם של משק בית אחר
                state={state}
                classified={classifiedStores(payees)}
                income={income}
                onImport={importTransactions}
                onImportMovements={importMovements}
                onExport={() => exportState(state)}
                onReset={resetAll}
                onDone={() => setTab('dashboard')}
                onShowIncome={() => setTab('plan')}
              />
            )}
          </>
        )}
      </main>
    </div>
    </div>
    </CategoryProvider>
  )
}

/**
 * הרשאת צפייה. ההסבר קבוע בראש המסך, ומהבהב כשמנסים לשנות משהו —
 * אחרת לחיצה על שדה שלא מגיב נראית כמו תקלה.
 */
function ReadOnlyNotice({ name, blockedAt }: { name: string; blockedAt: number }) {
  const [pulse, setPulse] = useState(false)
  useEffect(() => {
    if (!blockedAt) return
    setPulse(true)
    const t = setTimeout(() => setPulse(false), 1600)
    return () => clearTimeout(t)
  }, [blockedAt])
  return (
    <div className={`notice readonly-notice ${pulse ? 'pulse' : ''}`} role="status">
      <b>{tr('צפייה בלבד')}</b>{' · '}
      {trf('במשק הבית "{name}" אפשר לראות הכול, אבל לא לשנות. שינוי ההרשאה שמור לבעלים של משק הבית.', { name })}
    </div>
  )
}

/**
 * שמירה שנדחתה כי מכשיר אחר שמר לפניה. המסך עובר למה שבשרת, ומה שנערך כאן
 * אבד — בלי הודעה הוא פשוט נעלם מול העיניים.
 *
 * ‏elsewhere: השם של משק הבית, כשזה קרה באחד שכבר יצאנו ממנו. על המסך יש נתונים
 * של בית אחר, וההודעה צריכה לומר לאן לחזור.
 *
 * ‏screen: מה רואים עכשיו. הנתונים העדכניים נטענים רק אחרי הדחייה, והטעינה יכולה
 * להתעכב או להיכשל. עד שהם כאן, מה שעל המסך הוא עוד העריכה שנדחתה.
 */
function ConflictNotice({
  elsewhere,
  screen,
  onDismiss,
}: {
  elsewhere: string | null
  screen: 'loading' | 'latest' | 'outdated'
  onDismiss: () => void
}) {
  return (
    <div className="notice warn notice-row conflict-notice" role="alert">
      {elsewhere === null ? (
        <span className="grow">
          <b>{tr('מה ששיניתם כאן לאחרונה לא נשמר')}</b>{' · '}
          {tr('בינתיים נשמר שינוי ממכשיר אחר.')}{' '}
          {screen === 'latest' && tr('המסך מציג עכשיו את הנתונים העדכניים. אם עדיין צריך, עשו את השינוי שוב.')}
          {screen === 'outdated' &&
            tr('הנתונים העדכניים עוד לא נטענו. אם עדיין צריך, עשו את השינוי שוב אחרי שהמסך יתעדכן.')}
        </span>
      ) : (
        <span className="grow">
          <b>{trf('מה ששיניתם לאחרונה ב"{name}" לא נשמר', { name: elsewhere })}</b>{' · '}
          {tr('בינתיים נשמר שם שינוי ממכשיר אחר. אם עדיין צריך, חזרו לשם ועשו את השינוי שוב.')}
        </span>
      )}
      <button className="link-btn" onClick={onDismiss}>
        {tr('הבנתי')}
      </button>
    </div>
  )
}

/**
 * מחוון סנכרון קטן — האפליקציה שומרת לבד, וכדאי שיהיה ברור מתי, ובעיקר מתי לא.
 *
 * ‏saveFailure: שמירה שנכשלת. elsewhere הוא השם של משק הבית שלה, כשהוא לא זה שעל המסך.
 */
function SyncBadge({
  status,
  loadError,
  saveFailure,
  liveAt,
}: {
  status: SyncStatus
  loadError: string | null
  saveFailure: { message: string; elsewhere: string | null } | null
  liveAt: number
}) {
  // חיווי קצר אחרי עדכון שהגיע ממכשיר אחר, כדי שהשינוי לא "יקפוץ" בלי הסבר
  const [flash, setFlash] = useState(false)
  useEffect(() => {
    if (!liveAt) return
    setFlash(true)
    const t = setTimeout(() => setFlash(false), 2600)
    return () => clearTimeout(t)
  }, [liveAt])

  const label: Record<SyncStatus, string> = {
    loading: tr('טוען…'),
    ready: tr('נשמר'),
    saving: tr('שומר…'),
    offline: tr('אין חיבור'),
    error: tr('עוד לא נשמר'),
  }
  // מה שלא נשמר קודם לחיווי על עדכון ממכשיר אחר: הוא היה מסתיר אותו בדיוק
  // ברגע שחשוב לראות אותו
  const live = flash && status === 'ready'
  // בכותרת של שורה אחת אין מקום לתווית מלאה: מצב תקין הוא נקודה בלבד,
  // ורק תקלה או שמירה פעילה מקבלות מילים
  const quiet = status === 'ready' && !live
  const text = live ? tr('עודכן ממכשיר אחר') : label[status]

  let title = text
  if (status === 'offline' && loadError) title = loadError
  if (status === 'error' && saveFailure) {
    const { message, elsewhere } = saveFailure
    const advice =
      elsewhere === null
        ? tr('מה ששיניתם נמצא רק במסך הזה, ויישלח שוב לבד. אל תסגרו את הדף עד שיישמר.')
        : trf('מה ששיניתם ב"{name}" עוד לא נשמר, ויישלח שוב לבד. אל תסגרו את הדף עד שיישמר.', { name: elsewhere })
    title = `${advice} (${message})`
  }
  return (
    <span
      className={`sync-badge ${live ? 'live' : status} ${quiet ? 'quiet' : ''}`}
      title={title}
      aria-live="polite"
      aria-label={trf('מצב סנכרון: {text}', { text })}
    >
      <span className="sync-dot" aria-hidden />
      {!quiet && <span>{text}</span>}
    </span>
  )
}
