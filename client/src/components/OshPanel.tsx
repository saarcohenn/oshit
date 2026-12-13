import { useEffect, useRef, useState, type KeyboardEvent, type MutableRefObject } from 'react'
import type { AppState, ContextNote, OshProposal, OshTurn, ProposalStatus, Transaction } from '../types'
import { useCategories } from '../lib/categoryContext'
import { dotted, ils, monthLabel } from '../lib/format'
import { FREQUENCY_LABEL } from '../lib/frequency'
import { isolate, tr, trf } from '../lib/i18n'
import { resolveProposal, undoOf, type ResolvedProposal, type Undo } from '../lib/proposals'
import { isPending, useOsh, type Osh } from '../lib/useOsh'
import { NoteList, noteMonths, type NoteTools } from './ContextNotes'
import { IconBrand, IconCheck, IconLock, IconPlus, IconSend, IconTrash } from './Icons'

const MAX_PROMPT = 2000

/** פתיחות לשיחה. נכנסות לתיבה ולא נשלחות לבד: כל הודעה עולה כסף */
const STARTERS = [
  'קנינו ספה חדשה ואנחנו מסדרים את הסלון, בערך 8,000 ₪ עד סוף החודש הבא.',
  'למה החודש האחרון יצא יקר יותר?',
  'על מה כדאי לנו להסתכל קודם?',
]

/** איך מבטלים הצעה שנוספה, לפי הודעה ומקום. נשמר מחוץ למסך, כדי שמעבר למסך אחר וחזרה לא יאבדו אותו */
const undos = new Map<string, Undo>()

interface Props {
  householdId: string
  householdName: string
  isOwner: boolean
  state: AppState
  /** העסקאות אחרי כללי בית העסק */
  transactions: Transaction[]
  notes: NoteTools
  /** הודעה שהתחילו לכתוב, לפי משק בית. נשמרת גם כשעוברים למסך אחר באמצע */
  drafts: MutableRefObject<Record<string, string>>
  subscribe: (listener: (turn: OshTurn) => void) => () => void
  /** ‏false כשהשינוי לא נקלט, למשל בהרשאת צפייה */
  onApply: (change: (state: AppState) => AppState) => boolean
}

/**
 * השיחה עם Osh: מספרים לו מה קורה, והוא מציע מה לרשום.
 *
 * שתי שכבות נפרדות. השיחה עצמה עולה כסף ושמורה לבעלים; מה ש-Osh יודע הוא רשימה
 * רגילה של הנתונים, שכל מי שעורך במשק הבית יכול לתקן ביד, גם בלי שירות הסוכנים.
 */
export default function OshPanel(props: Props) {
  const { householdId, householdName, isOwner, notes, subscribe, drafts } = props
  const osh = useOsh(householdId, subscribe)
  const { snapshot } = osh
  const turns = snapshot?.turns ?? []
  const last = turns[turns.length - 1]
  const pending = isPending(last)

  const [text, setText] = useState(drafts.current[householdId] ?? '')
  const composer = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLOListElement>(null)

  function write(value: string) {
    setText(value)
    drafts.current[householdId] = value
  }

  // "לדבר על זה" פותח את המסך עם תחילת משפט, והסמן מחכה בסופו
  useEffect(() => {
    const box = composer.current
    if (!box?.value) return
    box.focus()
    box.setSelectionRange(box.value.length, box.value.length)
  }, [])

  // תשובה ארוכה נקראת מההתחלה, ולכן גוללים לשאלה ולא לסוף
  const lastKey = last ? `${last.id}:${last.status}` : ''
  useEffect(() => {
    const list = log.current
    const item = list?.lastElementChild as HTMLElement | null
    if (list && item) list.scrollTop = item.offsetTop - 14
  }, [lastKey])

  async function send() {
    if (!text.trim() || pending || osh.busy) return
    // מה שנכתב בזמן השליחה הוא כבר ההודעה הבאה
    if ((await osh.ask('chat', text)) && drafts.current[householdId] === text) write('')
    composer.current?.focus()
  }

  /** מחזיר לתיבה הודעה שבוטלה או שנכשלה, כדי לתקן ולשלוח שוב */
  function editAgain(prompt: string) {
    write(prompt)
    composer.current?.focus()
  }

  async function cancel(turn: OshTurn) {
    // מה שכבר הספיקו לכתוב בינתיים לא נדרס
    if ((await osh.cancel(turn.id)) && !drafts.current[householdId]?.trim()) editAgain(turn.prompt)
  }

  function onKeyDown(e: KeyboardEvent) {
    // במקלדת של טלפון אין Shift+Enter, ושם Enter הוא שורה חדשה
    const touch = window.matchMedia?.('(pointer: coarse)').matches
    if (e.key !== 'Enter' || e.shiftKey || touch || e.nativeEvent.isComposing) return
    e.preventDefault()
    void send()
  }

  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">{tr('השיחה עם Osh')}</h1>
          <div className="page-sub">{tr('ספרו מה קורה אצלכם, ושאלו על הכסף שלכם. Osh מציע, ורק אתם מאשרים.')}</div>
        </div>
      </div>

      <div className="osh-layout">
        <section className="card flush osh-chat" aria-label={tr('השיחה עם Osh')}>
          <header className="osh-head">
            <IconBrand size={38} />
            <div className="grow">
              <b>Osh</b>
              <small>{snapshot ? <ServiceState osh={osh} /> : tr('טוען…')}</small>
            </div>
            {isOwner && turns.length > 0 && (
              <button
                className="icon-btn sm ghost"
                disabled={osh.busy}
                title={tr('מחיקת השיחה')}
                aria-label={tr('מחיקת השיחה')}
                onClick={() => {
                  if (confirm(tr('למחוק את השיחה? מה שכבר הוספתם לאפליקציה נשאר.'))) void osh.clear()
                }}
              >
                <IconTrash />
              </button>
            )}
          </header>

          <div className="osh-sees">
            <span>{tr('Osh רואה:')}</span>
            <span className="chip">{householdName}</span>
            <span className="chip">{tr('סכומים של 6 חודשים')}</span>
            {snapshot?.sharePlan && <span className="chip">{tr('הכנסות ויעדים')}</span>}
            <span className="osh-lock">
              <IconLock /> {tr('בלי רשימת העסקאות')}
            </span>
          </div>

          <ol className="osh-log" ref={log} aria-live="polite">
            {turns.map((turn) => (
              <Turn
                key={turn.id}
                turn={turn}
                osh={osh}
                {...props}
                onCancel={() => void cancel(turn)}
                onRetry={() => editAgain(turn.prompt)}
              />
            ))}
            {snapshot && !turns.length && (
              <li className="osh-empty">
                <p>
                  {tr('האפליקציה רואה סכומים, אבל לא יודעת למה הם יצאו. ספרו על קנייה גדולה, שיפוץ או שינוי בעבודה, ו-Osh יציע איפה לרשום את זה כדי שכל המסכים והסוכנים ייקחו את זה בחשבון.')}
                </p>
                {isOwner && (
                  <div className="osh-starters">
                    {STARTERS.map((starter) => (
                      <button
                        key={starter}
                        className="btn ghost sm"
                        onClick={() => editAgain(tr(starter))}
                      >
                        {tr(starter)}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            )}
          </ol>

          {osh.error && (
            <div className="notice warn osh-error" role="alert">
              {tr(osh.error)}
            </div>
          )}

          {isOwner ? (
            <form
              className="osh-composer"
              onSubmit={(e) => {
                e.preventDefault()
                void send()
              }}
            >
              <div className="osh-input">
                <textarea
                  ref={composer}
                  rows={2}
                  maxLength={MAX_PROMPT}
                  value={text}
                  // תיבה ריקה נחשבת משמאל לימין, וההנחיה בעברית הייתה מוצגת הפוך
                  dir={text ? 'auto' : undefined}
                  placeholder={tr('ספרו מה קרה, או שאלו כל דבר על הכסף שלכם…')}
                  aria-label={tr('הודעה ל-Osh')}
                  onChange={(e) => write(e.target.value)}
                  onKeyDown={onKeyDown}
                />
                <button
                  type="submit"
                  className="osh-send"
                  disabled={!text.trim() || pending || osh.busy || !snapshot?.configured}
                  aria-label={tr('שליחה')}
                  title={tr('שליחה')}
                >
                  <IconSend />
                </button>
              </div>
              <small className="dim">
                {tr('כל הודעה עולה כמה סנטים, מתוך התקציב של הסוכנים.')}{' '}
                {snapshot &&
                  (snapshot.budget.budgetUsd != null
                    ? trf('החודש: ${spent} מתוך ${budget}', {
                        spent: snapshot.budget.spentUsd.toFixed(2),
                        budget: snapshot.budget.budgetUsd.toFixed(0),
                      })
                    : trf('החודש: ${spent}', { spent: snapshot.budget.spentUsd.toFixed(2) }))}
              </small>
            </form>
          ) : (
            <p className="osh-composer dim tiny">
              {tr('רק הבעלים של משק הבית כותבים ל-Osh, כי כל הודעה עולה כסף. את ההצעות שלו כל מי שעורך יכול לאשר.')}
            </p>
          )}
        </section>

        <div className="osh-side">
          <section className="card">
            <div className="card-head">
              <div>
                <div className="card-title">{tr('מה Osh יודע')}</div>
                <div className="card-sub">{tr('מה שסיפרתם ומה שהחלטתם. כל המסכים והסוכנים משתמשים ברשימה הזו.')}</div>
              </div>
              {!notes.readOnly && (
                <button className="btn ghost sm" onClick={() => notes.onOpen({})}>
                  <IconPlus size={14} />
                  {tr('הוספה')}
                </button>
              )}
            </div>
            {notes.notes.length ? (
              <NoteList tools={notes} />
            ) : (
              <p className="dim">{tr('הרשימה ריקה. מה שתאשרו בשיחה, או תוסיפו כאן ביד, יופיע בה.')}</p>
            )}
          </section>

          <section className="card">
            <div className="card-title">{tr('מה נשלח ל-Anthropic')}</div>
            <ul className="osh-sent">
              <li>{tr('מה שכתבתם בשיחה, והרשימה שלמעלה.')}</li>
              <li>{tr('סכומים לפי קטגוריה וחודש, תקציבים, וכמה נכנס ויצא מהעו"ש.')}</li>
              <li>{tr('עד 15 קניות חריגות, עם שם בית העסק, ומה שכל כרטיס חייב בכל חודש.')}</li>
              <li>{tr('רשימת העסקאות, תנועות העו"ש ומספר החשבון לא נשלחים.')}</li>
            </ul>
            <label className="osh-share">
              <input
                type="checkbox"
                checked={snapshot?.sharePlan ?? false}
                disabled={!isOwner || !snapshot || osh.busy}
                onChange={(e) => void osh.share(e.target.checked)}
              />
              <span>
                <b>{tr('לשתף גם הכנסות ויעדים')}</b>
                <small>
                  {tr('השם והסכום של כל הכנסה, יעד ושינוי מתוכנן. בלי זה Osh והסוכנים לא יכולים לומר אם יעד מסתדר עם מה שנשאר בחודש.')}
                  {!isOwner && ` ${tr('רק הבעלים של משק הבית משנים את זה.')}`}
                </small>
              </span>
            </label>
          </section>
        </div>
      </div>
    </div>
  )
}

/** האם יש מי שיענה */
function ServiceState({ osh }: { osh: Osh }) {
  if (!osh.snapshot?.configured) return <>{tr('שירות הסוכנים לא מוגדר בשרת הזה')}</>
  return osh.alive ? <>{tr('מחובר')}</> : <>{tr('לא מחובר כרגע. הודעה שתכתבו תיענה כשהוא יחזור.')}</>
}

function Turn({ turn, osh, onCancel, onRetry, ...props }: Props & {
  turn: OshTurn
  osh: Osh
  onCancel: () => void
  onRetry: () => void
}) {
  const proposals = turn.data?.proposals ?? []
  return (
    <li className="osh-turn">
      <p className="osh-ask" dir="auto">
        {turn.prompt}
      </p>

      {isPending(turn) && (
        <div className="osh-thinking" role="status">
          <span className="osh-dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          {turn.status === 'working' ? tr('Osh קורא את הנתונים…') : tr('ההודעה נשלחה')}
          {turn.status === 'waiting' && props.isOwner && (
            <button className="link-btn" disabled={osh.busy} onClick={onCancel}>
              {tr('ביטול')}
            </button>
          )}
        </div>
      )}

      {turn.status === 'error' && (
        <div className="notice warn notice-row">
          <span className="grow">{turn.error ? tr(turn.error) : tr('לא הגיעה תשובה. אפשר לשלוח שוב')}</span>
          {props.isOwner && (
            <button className="link-btn" onClick={onRetry}>
              {tr('עריכה ושליחה שוב')}
            </button>
          )}
        </div>
      )}

      {turn.status === 'done' && (
        <>
          <p className="osh-reply" dir="auto">
            {turn.reply}
          </p>
          {turn.data?.missing && (
            <div className="osh-missing">
              <b>{tr('מה לא יכולתי לבדוק')}</b>
              <span dir="auto">{turn.data.missing}</span>
            </div>
          )}
          {proposals.length > 0 && <Proposals turn={turn} proposals={proposals} osh={osh} {...props} />}
        </>
      )}
    </li>
  )
}

function Proposals({ turn, proposals, osh, state, transactions, notes, onApply }: Props & {
  turn: OshTurn
  proposals: OshProposal[]
  osh: Osh
}) {
  const resolved = proposals.map((p) => resolveProposal(p, state, transactions))
  const ready = proposals.flatMap((p, i) => (p.status === 'open' && resolved[i].apply ? [i] : []))
  const mark = (index: number, status: ProposalStatus) => osh.resolve(turn.id, index, status)
  const keyOf = (index: number) => `${turn.id}:${index}`

  async function add(indexes: number[]) {
    const taken = onApply((prev) =>
      indexes.reduce((before, i) => {
        const after = resolved[i].apply!(before)
        undos.set(keyOf(i), undoOf(before, after))
        return after
      }, prev),
    )
    if (!taken) return
    for (const i of indexes) await mark(i, 'applied')
  }

  /** עריכה לפני ההוספה. המזהה של ההקשר לא משתנה בחלון, ולכן ידוע מה למחוק בביטול */
  function editNote(index: number, note: ContextNote) {
    notes.onOpen(note, () => {
      undos.set(keyOf(index), (prev) => ({ ...prev, contextNotes: prev.contextNotes.filter((n) => n.id !== note.id) }))
      void mark(index, 'applied')
    })
  }

  async function undo(index: number) {
    if (!onApply(undos.get(keyOf(index))!)) return
    undos.delete(keyOf(index))
    await mark(index, 'open')
  }

  return (
    <div className="osh-proposals">
      <div className="osh-proposals-head">
        <span>{tr('Osh מציע לרשום')}</span>
        {ready.length > 1 && !notes.readOnly && (
          <button className="link-btn" disabled={osh.busy} onClick={() => void add(ready)}>
            {tr('הוספת הכול')}
          </button>
        )}
      </div>
      {proposals.map((p, i) => (
        <div className={`osh-proposal ${p.status}`} key={i}>
          <ProposalText proposal={p} resolved={resolved[i]} />
          <div className="osh-proposal-actions">
            {p.status !== 'open' ? (
              <>
                <span className={p.status === 'applied' ? 'osh-added' : 'dim'}>
                  {p.status === 'applied' && <IconCheck size={15} />}
                  {p.status === 'applied' ? tr('נוסף') : tr('לא נוסף')}
                </span>
                {!notes.readOnly &&
                  (p.status === 'dismissed' ? (
                    <button className="link-btn" disabled={osh.busy} onClick={() => void mark(i, 'open')}>
                      {tr('חזרה להצעה')}
                    </button>
                  ) : (
                    // אחרי רענון כבר לא ידוע מה היה קודם, ומי שרוצה מוחק או מתקן במסך עצמו
                    undos.has(keyOf(i)) && (
                      <button className="link-btn" disabled={osh.busy} onClick={() => void undo(i)}>
                        {tr('ביטול ההוספה')}
                      </button>
                    )
                  ))}
              </>
            ) : (
              !notes.readOnly && (
                <>
                  {resolved[i].apply && (
                    <button className="btn sm" disabled={osh.busy} onClick={() => void add([i])}>
                      {resolved[i].updates ? tr('עדכון') : tr('הוספה')}
                    </button>
                  )}
                  {resolved[i].note && (
                    <button
                      className="btn ghost sm"
                      disabled={osh.busy}
                      onClick={() => editNote(i, resolved[i].note!)}
                    >
                      {tr('עריכה')}
                    </button>
                  )}
                  <button className="btn ghost sm" disabled={osh.busy} onClick={() => void mark(i, 'dismissed')}>
                    {tr('לא צריך')}
                  </button>
                </>
              )
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

/** מה ייכנס, איפה זה ישפיע, ומה חסר אם אי אפשר להוסיף */
function ProposalText({ proposal: p, resolved }: { proposal: OshProposal; resolved: ResolvedProposal }) {
  const cats = useCategories()
  let title: string
  let detail: string[]
  let where: string
  // אחרי ההוספה הפריט כבר קיים, ו"עדכון" היה מתאר משהו שלא קרה
  const name = (plain: string, fresh: string, update: string) =>
    p.status !== 'open' ? plain : resolved.updates ? update : fresh

  switch (p.type) {
    case 'context_note': {
      const note = resolved.note!
      const category = note.category && cats.byId(note.category)
      title = p.effect === 'one_time' ? tr('אירוע חד-פעמי') : tr('לזכור')
      detail = [
        p.text,
        dotted(
          noteMonths(note),
          resolved.merchant ?? (category ? `${category.emoji} ${category.name}` : ''),
          p.amount ? trf('תוכנן {amount}', { amount: ils(p.amount) }) : '',
        ),
      ]
      where = p.effect === 'one_time' ? tr('ישפיע על: סקירה, תקציבים, איפה לחסוך, סוכנים') : tr('יופיע ב: סקירה, סוכנים')
      break
    }
    case 'merchant_frequency':
      title = tr('כל כמה זמן משלמים')
      detail = [`${isolate(resolved.merchant ?? p.merchant)}: ${tr(FREQUENCY_LABEL[p.frequency])}`]
      where = tr('ישפיע על: איפה לחסוך, עסקאות')
      break
    case 'goal':
      title = name(tr('יעד'), tr('יעד חדש'), tr('עדכון יעד'))
      detail = [
        dotted(`${p.emoji} ${p.name}`, ils(p.amount), p.month && trf('עד {month}', { month: monthLabel(p.month) })),
      ]
      where = tr('ישפיע על: הכנסות ויעדים, סקירה')
      break
    case 'planned_change':
      title = name(tr('שינוי מתוכנן'), tr('שינוי מתוכנן'), tr('עדכון שינוי מתוכנן'))
      detail = [
        trf('{name}: {to} בחודש במקום {from}, החל ב{month}', {
          name: isolate(p.name),
          to: ils(p.futureMonthly),
          from: ils(p.currentMonthly),
          month: monthLabel(p.fromMonth),
        }),
      ]
      where = tr('ישפיע על: הכנסות ויעדים')
      break
    case 'income':
      title = name(tr('הכנסה'), tr('הכנסה חדשה'), tr('עדכון הכנסה'))
      detail = [dotted(p.name, ils(p.amount), p.kind === 'recurring' || !p.month ? tr('כל חודש') : monthLabel(p.month))]
      where = tr('ישפיע על: הכנסות ויעדים, סקירה')
      break
    case 'budget':
      title = name(tr('תקציב'), tr('תקציב חדש'), tr('עדכון תקציב'))
      detail = [trf('{category}: עד {amount} בחודש', { category: isolate(p.category), amount: ils(p.amount) })]
      where = tr('ישפיע על: תקציבים, איפה לחסוך')
      break
  }

  const store = 'merchant' in p ? (p.merchant ?? '') : ''
  const isNote = p.type === 'context_note'
  const problem =
    resolved.problem === 'merchant'
      ? isNote
        ? trf('לא מצאתי בית עסק בשם "{name}" בעסקאות שלכם. דרך "עריכה" אפשר לבחור אילו קניות שייכות לזה.', { name: store })
        : trf('לא מצאתי בית עסק בשם "{name}" בעסקאות שלכם.', { name: store })
      : resolved.problem === 'merchants'
        ? isNote
          ? trf('יש כמה בתי עסק שמתאימים לשם "{name}". בחרו את הנכון דרך "עריכה".', { name: store })
          : trf('יש כמה בתי עסק שמתאימים לשם "{name}". בחרו את הנכון במסך בתי עסק.', { name: store })
        : resolved.problem === 'category'
          ? trf('אין לכם קטגוריה בשם "{name}".', { name: p.type === 'budget' ? p.category : '' })
          : // אירוע בלי קטגוריה ובלי בית עסק נרשם, אבל אין לו מה להוציא מהממוצעים
            isNote && p.effect === 'one_time' && !resolved.note!.category && !resolved.note!.merchantKey
            ? tr('עוד לא ברור אילו קניות שייכות לזה. בחרו קטגוריה או בית עסק דרך "עריכה".')
            : ''

  return (
    <div className="osh-proposal-text">
      <span className="mini-label">{title}</span>
      {detail.filter(Boolean).map((line, i) => (
        <span key={i} className={i ? 'dim' : 'strong'}>
          {p.type === 'context_note' && !i ? <bdi>{line}</bdi> : line}
        </span>
      ))}
      {problem ? <span className="osh-problem">{problem}</span> : <small className="dim">{where}</small>}
    </div>
  )
}
