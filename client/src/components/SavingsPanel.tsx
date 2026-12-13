import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppState, CategoryId, Frequency, MerchantRule, OshTurn, Transaction } from '../types'
import { useCategories } from '../lib/categoryContext'
import { todayIso } from '../lib/coverage'
import { cycleMonth } from '../lib/cycle'
import { ils, ilsExact, monthLabel, pct, shortDate } from '../lib/format'
import { tr, trf } from '../lib/i18n'
import type { MerchantFilter } from '../lib/merchants'
import { goalsMonthlyNeeded } from '../lib/plan'
import type { MaybeRecurring } from '../lib/recurring'
import { buildSavings, SAVINGS_WINDOWS, type SavingIdea, type SavingsReport } from '../lib/savings'
import { IDEA_KIND, ideaBasis, ideaMethod, ideaReason, ideaTitle, monthsSpan } from '../lib/savingsText'
import { isPending, useOsh } from '../lib/useOsh'
import { useRemembered } from '../lib/useRemembered'
import { RoutineChart } from './charts'
import { NoteRow, type NoteTools } from './ContextNotes'
import Evidence from './Evidence'
import { IconBars, IconCards, IconPlus, IconRefresh, IconTable } from './Icons'
import Modal from './Modal'
import OshIdeas from './OshIdeas'
import RecurringView from './RecurringView'
import type { StoreTools } from './StoreNames'
import UnsortedStores from './UnsortedStores'

interface Props {
  householdId: string
  isOwner: boolean
  state: AppState
  /** העסקאות אחרי כללי בית העסק */
  transactions: Transaction[]
  frequencies: Record<string, Frequency>
  notes: NoteTools
  stores: StoreTools
  subscribe: (listener: (turn: OshTurn) => void) => () => void
  onSetMerchantRule: (merchantKey: string, patch: Partial<Omit<MerchantRule, 'merchantKey'>>) => void
  onSetOneOff: (transactionId: string, oneOff: boolean) => void
  onSetBudget: (category: CategoryId, limit: number) => void
  /** בתי עסק שאולי מחייבים באופן קבוע, ומחכים לתשובה */
  maybe: MaybeRecurring[]
  /** מסך בתי העסק, מסונן */
  onShowStores: (filter: MerchantFilter) => void
  /** פותח את השיחה עם Osh, עם הודעה שכבר התחילה */
  onAskOsh: (text: string) => void
}

const VIEWS = [
  { id: 'cards', label: 'כרטיסים', Icon: IconCards },
  { id: 'table', label: 'טבלה', Icon: IconTable },
  { id: 'chart', label: 'גרף', Icon: IconBars },
] as const
type View = (typeof VIEWS)[number]['id']

/**
 * איפה לחסוך: ההצעות, מה עומד מאחורי כל אחת, ומה לא נספר ולמה.
 *
 * החישוב רץ מחדש בכל שינוי בנתונים, ולכן אין לו כפתור. הכפתור שלמעלה מבקש מ-Osh
 * הצעות שהחישוב לא יודע לתת, וזה עולה כסף.
 */
export default function SavingsPanel(props: Props) {
  const { householdId, isOwner, state, transactions, frequencies, notes } = props
  const { readOnly } = notes
  const cats = useCategories()
  const osh = useOsh(householdId, props.subscribe)
  const [section, setSection] = useState<'ideas' | 'recurring'>('ideas')
  const [view, setView] = useRemembered<View>('oshit.savingsView', VIEWS.map((v) => v.id), 'cards')
  const [span, setSpan] = useRemembered('oshit.savingsWindow', SAVINGS_WINDOWS, 3)
  const [opened, setOpened] = useState<SavingIdea | null>(null)

  const report = useMemo(
    () => buildSavings({ transactions, notes: notes.notes, budgets: state.budgets, frequencies, cats, window: span }),
    [transactions, notes.notes, state.budgets, frequencies, cats, span],
  )

  /* ---------- הצעות חדשות מ-Osh ---------- */
  const [asked, setAsked] = useState(0)
  const oshSection = useRef<HTMLElement>(null)
  const request = osh.snapshot?.savings.latest
  useEffect(() => {
    if (!asked) return
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    oshSection.current?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' })
  }, [asked])

  const dismiss = (idea: SavingIdea) => {
    setOpened(null)
    notes.onOpen({
      effect: 'dismiss',
      ref: idea.key,
      category: idea.category ?? undefined,
      merchantKey: idea.merchantKey,
    })
  }

  const spans = SAVINGS_WINDOWS.filter((_, i) => i === 0 || report.history.length > SAVINGS_WINDOWS[i - 1])

  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">{tr('איפה לחסוך')}</h1>
          <div className="page-sub">
            {trf('לפי {months}. מתעדכן לבד בכל ייבוא, תיקון או הקשר חדש.', { months: monthsSpan(report.months) })}
          </div>
        </div>
        {isOwner && osh.snapshot?.configured && (
          <div className="page-action">
            <button
              className="btn"
              disabled={osh.busy || isPending(request)}
              onClick={async () => {
                await osh.ask('savings')
                setAsked((n) => n + 1)
              }}
            >
              <IconRefresh size={16} />
              {osh.snapshot.savings.done ? tr('הצעות חדשות מ-Osh') : tr('לבקש הצעות מ-Osh')}
            </button>
            <small className="dim">{tr('עולה כמה סנטים, מתקציב הסוכנים')}</small>
          </div>
        )}
      </div>

      {asked > 0 && osh.error && (
        <div className="notice warn" role="alert">
          {tr(osh.error)}
        </div>
      )}

      <div className="control-row">
        <div className="seg" role="group" aria-label={tr('מה להציג')}>
          <button className={section === 'ideas' ? 'on' : ''} aria-pressed={section === 'ideas'} onClick={() => setSection('ideas')}>
            {tr('הצעות')}
          </button>
          <button className={section === 'recurring' ? 'on' : ''} aria-pressed={section === 'recurring'} onClick={() => setSection('recurring')}>
            {tr('חיובים קבועים')}
          </button>
        </div>
        {section === 'ideas' && spans.length > 1 && (
          <div className="seg spacer" role="group" aria-label={tr('על כמה חודשים להסתכל')}>
            {spans.map((n) => (
              <button key={n} className={span === n ? 'on' : ''} aria-pressed={span === n} onClick={() => setSpan(n)}>
                {trf('{n} חודשים', { n })}
              </button>
            ))}
          </div>
        )}
      </div>

      {section === 'recurring' ? (
        <RecurringView
          recurring={report.recurring}
          maybe={props.maybe}
          transactions={transactions}
          movements={state.accountMovements}
          frequencies={frequencies}
          singleMonth={report.history.length < 2}
          stores={props.stores}
          onSetMerchantRule={props.onSetMerchantRule}
          onShowStores={props.onShowStores}
        />
      ) : (
        <>
          {report.partial && (
            <div className="notice warn">
              {tr('עוד אין חודש מלא של עסקאות, ולכן המספרים כאן חלקיים. אחרי ייבוא של חודש שלם הם יתייצבו.')}
            </div>
          )}

          <div className="savings-top">
            <Summary report={report} state={state} transactions={transactions} />
            <div className="card">
              <div className="card-title">{tr('מה נחשב שגרה')}</div>
              <div className="card-sub">{tr('ההצעות מחושבות מההוצאה השוטפת של החודשים המודגשים.')}</div>
              <RoutineChart months={report.history.slice(-Math.max(6, span))} average={report.monthlyAverage} />
            </div>
          </div>

          <UnsortedStores
            key={span}
            report={report}
            transactions={transactions}
            stores={props.stores}
            onSetMerchantRule={props.onSetMerchantRule}
            onSetOneOff={props.onSetOneOff}
            onShowAll={() => props.onShowStores('unsorted')}
          />

          <div className="section-head">
            <h2>
              {report.ideas.length === 1 ? tr('הצעה אחת') : trf('{n} הצעות', { n: report.ideas.length })}
            </h2>
            {report.ideas.length > 0 && (
              <div className="seg" role="group" aria-label={tr('איך להציג')}>
                {VIEWS.map(({ id, label, Icon }) => (
                  <button key={id} className={view === id ? 'on' : ''} aria-pressed={view === id} onClick={() => setView(id)}>
                    <Icon size={15} />
                    {tr(label)}
                  </button>
                ))}
              </div>
            )}
          </div>
          {report.ideas.length === 0 ? (
            <div className="card">
              <p className="dim">{tr('לא מצאנו מה לקצץ בחודשים האלה. ההצעות מתעדכנות עם כל ייבוא.')}</p>
            </div>
          ) : view === 'cards' ? (
            <IdeaCards ideas={report.ideas} onOpen={setOpened} onDismiss={readOnly ? undefined : dismiss} />
          ) : view === 'table' ? (
            <IdeaTable ideas={report.ideas} onOpen={setOpened} />
          ) : (
            <IdeaChart ideas={report.ideas} onOpen={setOpened} />
          )}

          {request && (
            <section className="card osh-ideas-card" ref={oshSection}>
              <OshIdeas
                osh={osh}
                state={state}
                report={report}
                isOwner={isOwner}
                readOnly={readOnly}
                onSetBudget={props.onSetBudget}
                onAskOsh={props.onAskOsh}
              />
            </section>
          )}

          <NotCounted report={report} notes={notes} onSetOneOff={props.onSetOneOff} />

          {report.dismissed.length > 0 && (
            <details className="card fold">
              <summary>{trf('הצעות שדחיתם ({n})', { n: report.dismissed.length })}</summary>
              <ul className="fold-list">
                {report.dismissed.map(({ idea, note }) => (
                  <li key={idea.key}>
                    <span className="grow">
                      {idea.emoji} {ideaTitle(idea)}
                      {note.text && (
                        <small className="dim">
                          <bdi>{note.text}</bdi>
                        </small>
                      )}
                    </span>
                    <span className="num dim">{trf('{sum} בחודש', { sum: ils(idea.monthlySaving) })}</span>
                    {!readOnly && (
                      <button className="link-btn" onClick={() => notes.onDelete(note.id)}>
                        {tr('להחזיר')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {opened && (
        <IdeaDetails
          idea={opened}
          live={report.ideas.find((i) => i.key === opened.key)}
          months={report.months}
          averages={report.averages}
          {...props}
          onDismiss={dismiss}
          onClose={() => setOpened(null)}
        />
      )}
    </div>
  )
}

/** המספר שבשבילו נכנסים לכאן, ומה הוא שווה */
function Summary({ report, state, transactions }: { report: SavingsReport; state: AppState; transactions: Transaction[] }) {
  const goals = useMemo(
    () => goalsMonthlyNeeded(state.goals, transactions, state.annotations, cycleMonth(todayIso())),
    [state.goals, state.annotations, transactions],
  )
  return (
    <div className="hero-card savings-hero">
      <div className="hero-eyebrow">{tr('אפשר לחסוך בחודש')}</div>
      <div className="hero-big">{ils(report.monthlySaving)}</div>
      <p className="hero-text">
        {trf('{sum} בשנה, אם כל ההצעות יתקבלו.', { sum: ils(report.yearlySaving) })}
        {goals > 0 && ` ${trf('זה {p}% ממה שהיעדים שלכם צריכים בכל חודש.', { p: pct(report.monthlySaving, goals) })}`}
      </p>
      <div className="hero-stats">
        <div>
          <span>{tr('חודש רגיל אצלכם')}</span>
          <b>{ils(report.monthlyAverage)}</b>
        </div>
        <div>
          <span>{tr('החלק שאפשר לחסוך')}</span>
          <b>{pct(report.monthlySaving, report.monthlyAverage)}%</b>
        </div>
        {goals > 0 && (
          <div>
            <span>{tr('היעדים צריכים בחודש')}</span>
            <b>{ils(goals)}</b>
          </div>
        )}
      </div>
    </div>
  )
}

/* ---------- שלוש הדרכים להציג את ההצעות ---------- */

interface ViewProps {
  ideas: SavingIdea[]
  onOpen: (idea: SavingIdea) => void
}

function IdeaCards({ ideas, onOpen, onDismiss }: ViewProps & { onDismiss?: (idea: SavingIdea) => void }) {
  return (
    <ul className="idea-grid">
      {ideas.map((idea) => (
        <li className="card idea-card" key={idea.key}>
          <div className="idea-top">
            <span className="idea-emoji" aria-hidden>
              {idea.emoji}
            </span>
            <span className="note-tag">{tr(IDEA_KIND[idea.kind])}</span>
            <span className="idea-sum">
              <b>{ils(idea.monthlySaving)}</b> {tr('בחודש')}
            </span>
          </div>
          <h3>{ideaTitle(idea)}</h3>
          <p>{ideaReason(idea)}</p>
          <div className="idea-foot">
            <button className="link-btn" onClick={() => onOpen(idea)}>
              {trf('הצגת {what}', { what: ideaBasis(idea) })}
            </button>
            {onDismiss && (
              <button className="link-btn quiet" onClick={() => onDismiss(idea)}>
                {tr('לא רלוונטי')}
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  )
}

function IdeaTable({ ideas, onOpen }: ViewProps) {
  return (
    <div className="card flush">
      <div className="table-wrap">
        <table className="responsive short-cells">
          <thead>
            <tr>
              <th>{tr('הצעה')}</th>
              <th>{tr('סוג')}</th>
              <th className="num">{tr('יוצא היום בחודש')}</th>
              <th className="num">{tr('חיסכון בחודש')}</th>
              <th className="num">{tr('חיסכון בשנה')}</th>
              <th>{tr('על סמך')}</th>
            </tr>
          </thead>
          <tbody>
            {ideas.map((idea) => (
              <tr key={idea.key}>
                <td className="cell-title">
                  <span className="strong">
                    {idea.emoji} {ideaTitle(idea)}
                  </span>
                  <div className="mini-label">{ideaReason(idea)}</div>
                </td>
                <td data-label={tr('סוג')}>{tr(IDEA_KIND[idea.kind])}</td>
                <td className="num" data-label={tr('יוצא היום בחודש')}>
                  {ils(idea.monthlyCost)}
                </td>
                <td className="num strong" data-label={tr('חיסכון בחודש')}>
                  {ils(idea.monthlySaving)}
                </td>
                <td className="num" data-label={tr('חיסכון בשנה')}>
                  {ils(idea.yearlySaving)}
                </td>
                <td data-label={tr('על סמך')}>
                  <button className="link-btn" onClick={() => onOpen(idea)}>
                    {ideaBasis(idea)}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/**
 * כל שורה היא כמה יוצא היום, והחלק הצבוע הוא מה שאפשר לחסוך ממנו. כך רואים גם כמה
 * כסף על השולחן וגם כמה מאמץ זה דורש: ביטול הוא כל הפס, צמצום הוא חלק ממנו.
 */
function IdeaChart({ ideas, onOpen }: ViewProps) {
  const top = Math.max(...ideas.map((i) => i.monthlyCost), 1)
  return (
    <div className="card">
      <div className="legend idea-legend">
        <span className="legend-item">
          <span className="dot" style={{ background: 'var(--accent)' }} />
          {tr('אפשר לחסוך בחודש')}
        </span>
        <span className="legend-item">
          <span className="dot" style={{ background: 'var(--viz-track)' }} />
          {tr('יוצא היום בחודש')}
        </span>
      </div>
      {ideas.map((idea) => {
        const numbers = trf('{saving} מתוך {cost} בחודש', { saving: ils(idea.monthlySaving), cost: ils(idea.monthlyCost) })
        return (
          <button className="idea-bar" key={idea.key} title={numbers} onClick={() => onOpen(idea)}>
            <span className="idea-bar-name">
              {idea.emoji} {ideaTitle(idea)}
            </span>
            <span className="idea-bar-track" aria-label={numbers}>
              <span style={{ width: `${(idea.monthlyCost / top) * 100}%` }}>
                <i style={{ width: `${Math.min(100, (idea.monthlySaving / (idea.monthlyCost || 1)) * 100)}%` }} />
              </span>
            </span>
            <b className="idea-bar-value">{ils(idea.monthlySaving)}</b>
          </button>
        )
      })}
    </div>
  )
}

/* ---------- מה עומד מאחורי הצעה ---------- */

const roundBudget = (n: number) => Math.max(50, Math.round(n / 50) * 50)

/**
 * הקניות שמהן ההצעה חושבה, ומה אפשר לתקן.
 *
 * ‏idea נשמר כמו שהיה כשהחלון נפתח, כדי שהרשימה לא תזוז תוך כדי סימון. ‏live הוא
 * ההצעה אחרי התיקון, ו-undefined כשכבר אין מה להציע.
 */
function IdeaDetails({
  idea,
  live,
  months,
  averages,
  transactions,
  notes,
  onSetMerchantRule,
  onSetOneOff,
  onSetBudget,
  onDismiss,
  onClose,
}: Props & {
  idea: SavingIdea
  live?: SavingIdea
  months: string[]
  averages: SavingsReport['averages']
  onDismiss: (idea: SavingIdea) => void
  onClose: () => void
}) {
  const now = live ?? idea
  const oneOff = useMemo(() => new Set(transactions.filter((t) => t.oneOff).map((t) => t.id)), [transactions])
  const { category, merchantKey } = idea
  // תקציב חל על כל הקטגוריה, והרגל הוא רק חלק ממנה: יש בה גם תשלומים וחיובים קבועים
  const spent = idea.kind === 'habit' && category ? averages[category] : now.monthlyCost
  const target = roundBudget(spent - now.monthlySaving)

  return (
    <Modal
      wide
      title={`${idea.emoji} ${ideaTitle(now)}`}
      subtitle={ideaReason(now)}
      onClose={onClose}
      footer={
        !notes.readOnly &&
        live && (
          <>
            <button className="btn ghost" onClick={() => onDismiss(idea)}>
              {tr('לא רלוונטי')}
            </button>
            {merchantKey ? (
              <button
                className="btn"
                onClick={() => {
                  onSetMerchantRule(merchantKey, { frequency: 'oneoff' })
                  onClose()
                }}
              >
                {tr('זה לא חיוב קבוע')}
              </button>
            ) : (
              category && (
                <>
                  <button
                    className="btn ghost"
                    onClick={() => {
                      onClose()
                      notes.onOpen({ effect: 'one_time', category, fromMonth: months[0], toMonth: months[0] })
                    }}
                  >
                    {tr('היה אירוע')}
                  </button>
                  {(idea.kind === 'habit' || now.facts.capped) && (
                    <button
                      className="btn"
                      onClick={() => {
                        onSetBudget(category, target)
                        onClose()
                      }}
                    >
                      {trf('לקבוע תקציב של {sum}', { sum: ils(target) })}
                    </button>
                  )}
                </>
              )
            )}
          </>
        )
      }
    >
      {live ? (
        <div className="idea-facts">
          <div>
            <span>{tr('יוצא היום בחודש')}</span>
            <b>{ils(now.monthlyCost)}</b>
          </div>
          <div>
            <span>{tr('חיסכון בחודש')}</span>
            <b>{ils(now.monthlySaving)}</b>
          </div>
          <div>
            <span>{tr('חיסכון בשנה')}</span>
            <b>{ils(now.yearlySaving)}</b>
          </div>
        </div>
      ) : (
        <div className="notice">{tr('אחרי הסימון אין כאן יותר מה לחסוך, וההצעה ירדה מהרשימה.')}</div>
      )}
      <p className="dim idea-method">{ideaMethod(idea, months)}</p>
      <Evidence
        rows={idea.evidence}
        oneOff={merchantKey ? undefined : oneOff}
        onToggle={merchantKey || notes.readOnly ? undefined : onSetOneOff}
      />
    </Modal>
  )
}

/* ---------- מה לא נספר ---------- */

/**
 * הכסף שהחישוב שם בצד, ולמה. בלי הרשימה הזו "חודש רגיל" הוא מספר שאי אפשר לבדוק,
 * וקנייה גדולה שהוצאה ממנו נראית כמו קנייה שהאפליקציה פספסה.
 */
function NotCounted({
  report,
  notes,
  onSetOneOff,
}: {
  report: SavingsReport
  notes: NoteTools
  onSetOneOff: (id: string, oneOff: boolean) => void
}) {
  const told = notes.notes.filter((n) => n.effect === 'one_time')
  const marked = report.events.find((e) => !e.note)
  const guesses = report.oneTimeGuess

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <div className="card-title">{tr('מה לא נספר')}</div>
          <div className="card-sub">{tr('כסף שיצא פעם אחת. הוא נשאר בחודש שלו, אבל לא נכנס לממוצע ולהצעות.')}</div>
        </div>
        {!notes.readOnly && (
          <button className="btn ghost sm" onClick={() => notes.onOpen({ effect: 'one_time' })}>
            <IconPlus size={14} />
            {tr('הוספת אירוע')}
          </button>
        )}
      </div>

      {told.length > 0 && (
        <ul className="note-list">
          {told.map((note) => (
            <NoteRow key={note.id} note={note} tools={notes} />
          ))}
        </ul>
      )}

      {marked && (
        <details className="fold" open={!told.length}>
          <summary>
            {trf('קניות שסימנתם כחד-פעמיות ({n}), {sum}', { n: marked.transactions.length, sum: ils(marked.total) })}
          </summary>
          <Evidence
            rows={marked.transactions}
            oneOff={new Set(marked.transactions.map((t) => t.id))}
            onToggle={notes.readOnly ? undefined : onSetOneOff}
          />
        </details>
      )}

      {guesses.length > 0 && (
        <div className="guess-list">
          <div className="mini-label">{tr('קניות גדולות שנראות חד-פעמיות. ספרו מה זה היה:')}</div>
          <ul className="evidence">
            {guesses.map((t) => (
              <li key={t.id}>
                <span className="dim num">{shortDate(t.date)}</span>
                <span className="evidence-name">{t.merchant}</span>
                <span className="num">{ilsExact(t.amount)}</span>
                {!notes.readOnly && (
                  <button
                    className="link-btn"
                    aria-label={trf('לספר על הקנייה ב{name}, {month}', { name: t.merchant, month: monthLabel(t.date.slice(0, 7)) })}
                    onClick={() =>
                      notes.onOpen({
                        effect: 'one_time',
                        merchantKey: t.merchantKey,
                        category: t.category,
                        fromMonth: t.date.slice(0, 7),
                        toMonth: t.date.slice(0, 7),
                      })
                    }
                  >
                    {tr('מה זה היה?')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {!told.length && !marked && !guesses.length && (
        <p className="dim">{tr('עוד לא סומן כלום. קנייה גדולה או שיפוץ שתוסיפו כאן לא ייחשבו להרגל שכדאי לקצץ.')}</p>
      )}
    </section>
  )
}
