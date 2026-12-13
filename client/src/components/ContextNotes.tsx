import type { ContextNote, Transaction } from '../types'
import type { CategoryIndex } from '../lib/categories'
import { useCategories } from '../lib/categoryContext'
import { notesForMonth, transactionsOfNote } from '../lib/contextNotes'
import { dotted, ils, monthLabel, plural } from '../lib/format'
import { tr, trf } from '../lib/i18n'
import { IconClose, IconPencil, IconPlus } from './Icons'
import type { NoteDraft } from './NoteModal'

/** מה שכל מסך צריך כדי להציג הקשר ולהוסיף אותו. החלון עצמו חי ב-App */
export interface NoteTools {
  notes: ContextNote[]
  /** העסקאות אחרי כללי בית העסק — כדי להראות על מה ההקשר חל בפועל */
  transactions: Transaction[]
  readOnly: boolean
  /** ‏onSaved רץ רק כשהשמירה נקלטה */
  onOpen: (draft: NoteDraft, onSaved?: () => void) => void
  onSave: (note: ContextNote) => boolean
  onDelete: (id: string) => void
}

/**
 * הכותרת של הקשר.
 *
 * החלטה שנלחצה בלי הסבר נשמרת בלי טקסט, והכותרת שלה נבנית כאן — אחרת היא הייתה
 * נשארת בשפה שבה נלחצה, גם אחרי החלפת שפה.
 */
export function noteTitle(note: ContextNote, cats: CategoryIndex, transactions: Transaction[]): string {
  const ref = note.ref ?? ''
  const target = ref.slice(ref.indexOf(':') + 1)
  if (note.effect === 'not_income') return trf('לא הכנסה: {name}', { name: ref })
  if (note.effect !== 'dismiss') return note.text
  if (ref === 'small') return tr('לא להציע לצמצם קניות קטנות')
  if (/^(budget|habit):/.test(ref)) return trf('לא להציע לצמצם: {name}', { name: cats.byId(target).name })
  const merchant = transactions.find((t) => t.merchantKey === target)?.merchant ?? target
  return ref.startsWith('price:')
    ? trf('המחיר בסדר: {name}', { name: merchant })
    : trf('לא להציע לבטל: {name}', { name: merchant })
}

/** החודשים של ההקשר, או מחרוזת ריקה כשהוא תמיד נכון */
export function noteMonths({ fromMonth, toMonth }: ContextNote): string {
  if (fromMonth && toMonth) {
    return fromMonth === toMonth ? monthLabel(fromMonth) : `${monthLabel(fromMonth)} – ${monthLabel(toMonth)}`
  }
  if (fromMonth) return trf('מ{month}', { month: monthLabel(fromMonth) })
  return toMonth ? trf('עד {month}', { month: monthLabel(toMonth) }) : ''
}

/** הפרטים שמתחת לכותרת: מתי, על מה, וכמה יצא בפועל */
function NoteFacts({ note, transactions }: { note: ContextNote; transactions: Transaction[] }) {
  const cats = useCategories()
  const scoped = !!(note.category || note.merchantKey)
  const covered = scoped ? transactionsOfNote(note, transactions) : []
  const merchant = note.merchantKey && transactions.find((t) => t.merchantKey === note.merchantKey)?.merchant
  const facts = dotted(
    note.effect === 'dismiss' || note.effect === 'not_income' ? note.text : noteMonths(note),
    merchant || (note.category ? `${cats.byId(note.category).emoji} ${cats.byId(note.category).name}` : ''),
    covered.length
      ? `${plural(covered.length, 'קנייה', 'קניות')}, ${ils(covered.reduce((s, t) => s + t.amount, 0))}`
      : '',
    note.amount ? trf('תוכנן {amount}', { amount: ils(note.amount) }) : '',
  )
  return facts ? <small>{facts}</small> : null
}

const TAG: Record<ContextNote['effect'], string> = {
  one_time: 'אירוע',
  info: 'לזכור',
  dismiss: 'החלטה',
  not_income: 'החלטה',
}

/** שורה אחת, עם עריכה ומחיקה */
export function NoteRow({ note, tools }: { note: ContextNote; tools: NoteTools }) {
  const cats = useCategories()
  const title = noteTitle(note, cats, tools.transactions)
  return (
    <li className="note-row">
      <span className={`note-tag ${note.effect === 'one_time' ? 'event' : ''}`}>{tr(TAG[note.effect])}</span>
      <div className="note-row-text">
        <b>
          <bdi>{title}</bdi>
        </b>
        <NoteFacts note={note} transactions={tools.transactions} />
      </div>
      {!tools.readOnly && (
        <div className="note-row-actions">
          <button
            className="icon-btn sm ghost"
            onClick={() => tools.onOpen(note)}
            title={tr('עריכה')}
            aria-label={trf('עריכת "{name}"', { name: title })}
          >
            <IconPencil />
          </button>
          <button
            className="icon-btn sm ghost danger"
            onClick={() => {
              if (confirm(trf('למחוק את "{name}"?', { name: title }))) tools.onDelete(note.id)
            }}
            title={tr('מחיקה')}
            aria-label={trf('מחיקת "{name}"', { name: title })}
          >
            <IconClose size={15} />
          </button>
        </div>
      )}
    </li>
  )
}

/** כל מה שסיפרתם ושהחלטתם, מהחדש לישן */
export function NoteList({ tools }: { tools: NoteTools }) {
  const order = { one_time: 0, info: 0, dismiss: 1, not_income: 1 }
  const sorted = [...tools.notes].sort(
    (a, b) => order[a.effect] - order[b.effect] || b.createdAt.localeCompare(a.createdAt),
  )
  return (
    <ul className="note-list">
      {sorted.map((note) => (
        <NoteRow key={note.id} note={note} tools={tools} />
      ))}
    </ul>
  )
}

/**
 * מה שמסביר את החודש שעל המסך, לצד המספרים שלו.
 *
 * כשאין מה להציג נשארת שורה אחת שמזמינה לספר: מי שרואה קפיצה בסכום הוא מי שיודע
 * למה, וזה הרגע שבו הוא יכתוב את זה.
 */
export function ContextStrip({ month, tools }: { month: string; tools: NoteTools }) {
  const notes = notesForMonth(tools.notes, month)
  if (!notes.length && tools.readOnly) return null
  const add = (
    <button className="btn ghost sm" onClick={() => tools.onOpen({ fromMonth: month, toMonth: month })}>
      <IconPlus size={14} />
      {tr('הוספת הקשר')}
    </button>
  )
  return (
    <section className="context-strip" aria-label={tr('מה קרה החודש')}>
      {notes.length ? (
        <ul className="note-list">
          {notes.map((note) => (
            <NoteRow key={note.id} note={note} tools={tools} />
          ))}
        </ul>
      ) : (
        <span className="dim">
          {trf('קרה משהו מיוחד ב{month}? קנייה גדולה, שיפוץ או חופשה משנים את התמונה.', { month: monthLabel(month) })}
        </span>
      )}
      {!tools.readOnly && add}
    </section>
  )
}
