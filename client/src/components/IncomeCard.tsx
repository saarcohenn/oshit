import { useEffect, useState } from 'react'
import type { Income } from '../types'
import { newNote } from '../lib/contextNotes'
import { dotted, ils, ilsExact, monthLabel, shortDate } from '../lib/format'
import { tr, trf } from '../lib/i18n'
import { NOT_IN_BANK, type IncomeBook, type IncomeLine, type IncomeSource } from '../lib/income'
import { addMonths, newIncome } from '../lib/plan'
import type { NoteTools } from './ContextNotes'
import { IconChevron, IconPlus } from './Icons'

interface Props {
  month: string
  monthOptions: string[]
  incomes: Income[]
  book: IncomeBook
  notes: NoteTools
  onSetIncomes: (incomes: Income[]) => void
  onImport: () => void
}

const uid = () => Math.random().toString(36).slice(2, 10)

const ORIGIN: Record<IncomeLine['origin'], string> = { bank: 'מהעו״ש', expected: 'צפוי', typed: 'הוזן ביד' }

const WHY_NOT: Record<NonNullable<IncomeSource['excluded']>, string> = {
  user: 'סימנתם שזו לא הכנסה',
  own_transfer: 'נראה כמו העברה בין חשבונות שלכם',
  loan: 'נראה כמו הלוואה',
}

/** מאיפה הסכום של החודש, בשורה אחת מתחתיו */
export function incomeOrigin(lines: IncomeLine[]): string {
  if (!lines.length) return ''
  const expected = lines.filter((l) => l.origin === 'expected').reduce((s, l) => s + l.amount, 0)
  if (expected) return trf('מתוכם {sum} עוד לא נכנסו', { sum: ils(expected) })
  if (lines.every((l) => l.origin === 'typed')) return tr('לפי מה שהזנתם')
  return tr('לפי קובץ העו״ש')
}

/**
 * ההכנסות של החודש.
 *
 * השורות מגיעות מקובץ העו"ש ומתעדכנות בכל ייבוא. מה שנשאר לבני אדם הוא מה שהקובץ
 * לא יודע: של מי הכסף, מה לא הכנסה בכלל, ומה נכנס למקום אחר.
 */
export default function IncomeCard({ month, monthOptions, incomes, book, notes, onSetIncomes, onImport }: Props) {
  const { readOnly } = notes
  const [open, setOpen] = useState<string | null>(null)

  const lines = book.lines(month)
  const total = lines.reduce((s, l) => s + l.amount, 0)
  const onScreen = new Set(lines.map((l) => l.income?.id))
  const elsewhere = incomes
    .filter((i) => !onScreen.has(i.id))
    .map((income): IncomeLine => ({
      key: income.id,
      name: income.name,
      owner: income.owner || undefined,
      amount: income.amount,
      origin: 'typed',
      regular: income.kind === 'recurring',
      income,
      source: book.matches.get(income.id),
    }))
  const skipped = book.sources.filter((s) => s.excluded)
  const missing =
    book.coverage.get(month) === 'full'
      ? book.sources.filter((s) => s.regular && !s.excluded && !s.byMonth.has(month) && s.byMonth.has(addMonths(month, -1)))
      : []

  function add() {
    const income = newIncome(uid())
    setOpen(income.id)
    onSetIncomes([income, ...incomes])
  }

  function patch(line: IncomeLine, change: Partial<Income>) {
    const { income, source } = line
    if (income) {
      onSetIncomes(
        incomes.map((i) => {
          if (i.id !== income.id) return i
          const next = { ...i, ...change }
          // הכנסה חד-פעמית בלי חודש לא נספרת באף חודש
          if (next.kind === 'oneoff' && !next.month) next.month = month
          if (next.kind === 'recurring') delete next.month
          return next
        }),
      )
      return
    }
    if (source) onSetIncomes([...incomes, { ...fromSource(source), ...change }])
  }

  /** רשומה למקור שנלמד מהקובץ. הסכום שלה נחוץ רק אם הקובץ יפסיק להגיע */
  const fromSource = (source: IncomeSource): Income => ({
    ...newIncome(uid()),
    name: source.name,
    amount: Math.round(source.typical),
    bankKey: source.key,
    ...(source.regular ? {} : { kind: 'oneoff' as const, month: [...source.byMonth.keys()].sort().pop() }),
  })

  const rowProps = { month, monthOptions, book, readOnly, onPatch: patch }
  const row = (line: IncomeLine, here = true) => {
    const ids = [line.key, line.income?.id, line.source?.key]
    const isOpen = !!open && ids.includes(open)
    return (
      <IncomeRow
        key={line.source?.key ?? line.key}
        line={line}
        here={here}
        open={isOpen}
        onToggle={() => setOpen(isOpen ? null : line.key)}
        onRemove={line.income && (() => onSetIncomes(incomes.filter((i) => i.id !== line.income!.id)))}
        onReject={
          line.source && !line.income
            ? () => {
                setOpen(null)
                notes.onSave(newNote({ text: '', effect: 'not_income', ref: line.source!.key, source: 'manual' }))
              }
            : undefined
        }
        {...rowProps}
      />
    )
  }

  return (
    <div className="card income-card">
      <div className="card-head">
        <div>
          <div className="card-title">{trf('הכנסות ב{month}', { month: monthLabel(month) })}</div>
          <div className="card-sub">
            {book.until ? (
              trf('לפי קובץ העו״ש, שמעודכן עד {date}. כל ייבוא מעדכן את הסכומים.', { date: shortDate(book.until) })
            ) : (
              <>
                {tr('ייבאו את קובץ העובר ושב בכל חודש, וההכנסות יתעדכנו לבד. עד אז אפשר להזין אותן ביד.')}{' '}
                {!readOnly && (
                  <button className="link-btn" onClick={onImport}>
                    {tr('מעבר לייבוא')}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {!readOnly && (
          <button className="btn ghost sm" onClick={add}>
            <IconPlus size={14} />
            {tr('הוספה ביד')}
          </button>
        )}
      </div>

      {lines.length > 0 ? (
        <>
          <ul className="income-list">{lines.map((line) => row(line))}</ul>
          <div className="income-total">
            <span>{tr('סה״כ בחודש')}</span>
            <b>{ils(total)}</b>
          </div>
        </>
      ) : (
        <p className="dim">{tr('אין הכנסות בחודש הזה.')}</p>
      )}

      {missing.length > 0 && (
        <p className="dim tiny">
          {trf('לא נכנס ב{month}: {names}', { month: monthLabel(month), names: missing.map((s) => s.name).join(', ') })}
        </p>
      )}

      {elsewhere.length > 0 && (
        <details className="fold" open={elsewhere.some((l) => l.key === open) || undefined}>
          <summary>{trf('הכנסות שלא נספרות ב{month} ({n})', { month: monthLabel(month), n: elsewhere.length })}</summary>
          <ul className="income-list">{elsewhere.map((line) => row(line, false))}</ul>
        </details>
      )}

      {skipped.length > 0 && (
        <details className="fold">
          <summary>{trf('זיכויים שאינם הכנסה ({n})', { n: skipped.length })}</summary>
          <ul className="fold-list">
            {skipped.map((source) => (
              <li key={source.key}>
                <span className="grow">
                  <bdi>{source.name}</bdi>
                  <small className="dim">
                    {source.note?.text || tr(WHY_NOT[source.excluded!])}
                  </small>
                </span>
                <span className="num dim">
                  {ils(source.movements[0].amount)}, {shortDate(source.movements[0].date)}
                </span>
                {!readOnly && (
                  <button
                    className="link-btn"
                    onClick={() =>
                      source.note ? notes.onDelete(source.note.id) : onSetIncomes([...incomes, fromSource(source)])
                    }
                  >
                    {tr('זו כן הכנסה')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

interface RowProps {
  line: IncomeLine
  /** נספרת בחודש שעל המסך */
  here: boolean
  month: string
  monthOptions: string[]
  book: IncomeBook
  open: boolean
  readOnly: boolean
  onToggle: () => void
  onPatch: (line: IncomeLine, change: Partial<Income>) => void
  onRemove?: () => void
  onReject?: () => void
}

function IncomeRow({ line, here, month, monthOptions, book, open, readOnly, onToggle, onPatch, onRemove, onReject }: RowProps) {
  const { income, source, origin } = line
  const name = line.name.trim() || source?.name || tr('הכנסה בלי שם')
  const arrived = source?.rows.get(month)?.[0]
  const when =
    origin === 'bank' && arrived
      ? trf('נכנס ב-{date}', { date: shortDate(arrived.date) })
      : origin === 'expected'
        ? tr('הסכום הצפוי לפי החודשים הקודמים')
        : !here && source && !source.excluded
          ? tr('לא נכנס לחשבון בחודש הזה')
          : income?.kind === 'oneoff'
            ? monthLabel(income.month ?? month)
            : tr('כל חודש')

  /* כל מקור בקובץ מתאר הכנסה אחת לכל היותר */
  const taken = new Set([...book.matches].filter(([id]) => id !== income?.id).map(([, s]) => s.key))
  const options = book.sources.filter((s) => !s.excluded && !taken.has(s.key))

  return (
    <li className={`income-row ${open ? 'open' : ''}`}>
      <button className="income-head" aria-expanded={open} onClick={onToggle}>
        <span className="income-text">
          <b>
            <bdi>{name}</bdi>
          </b>
          <small>{dotted(line.owner, when)}</small>
        </span>
        <span className={`note-tag ${origin === 'bank' ? 'event' : ''}`}>{tr(ORIGIN[origin])}</span>
        <span className="income-sum">{ils(line.amount)}</span>
        <IconChevron size={16} className={`chev ${open ? 'open' : ''}`} />
      </button>

      {open && (
        <div className="income-body">
          <fieldset className="income-fields" disabled={readOnly}>
            <CommitField
              label={tr('שם')}
              value={income?.name ?? ''}
              placeholder={source?.name ?? tr('למשל: משכורת, בונוס')}
              autoFocus={!!income && !income.name && !source}
              onCommit={(value) => onPatch(line, { name: value })}
            />
            <CommitField
              label={tr('של מי')}
              value={income?.owner ?? ''}
              placeholder={tr('שם בן או בת הבית')}
              onCommit={(value) => onPatch(line, { owner: value })}
            />
            {income && (
              <>
                {!source && (
                  <label className="form-field">
                    <span>{tr('סוג')}</span>
                    <select value={income.kind} onChange={(e) => onPatch(line, { kind: e.target.value as Income['kind'] })}>
                      <option value="recurring">{tr('קבועה כל חודש')}</option>
                      <option value="oneoff">{tr('חד-פעמית')}</option>
                    </select>
                  </label>
                )}
                {!source && income.kind === 'oneoff' && (
                  <label className="form-field">
                    <span>{tr('חודש')}</span>
                    <select value={income.month ?? month} onChange={(e) => onPatch(line, { month: e.target.value })}>
                      {monthOptions.map((m) => (
                        <option key={m} value={m}>
                          {monthLabel(m)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <CommitField
                  label={source ? tr('סכום לחודשים שאין עליהם קובץ') : tr('סכום')}
                  type="number"
                  value={income.amount ? String(income.amount) : ''}
                  onCommit={(value) => onPatch(line, { amount: Number(value) || 0 })}
                />
                {book.sources.length > 0 && (
                  <label className="form-field">
                    <span>{tr('איזה זיכוי בקובץ זה')}</span>
                    <select
                      value={income.bankKey ?? ''}
                      onChange={(e) => onPatch(line, { bankKey: e.target.value || undefined })}
                    >
                      <option value="">
                        {source && !income.bankKey
                          ? trf('{name} (זוהה לבד)', { name: source.name })
                          : tr('זיהוי אוטומטי')}
                      </option>
                      {options.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.name}
                        </option>
                      ))}
                      <option value={NOT_IN_BANK}>{tr('לא מגיעה לחשבון הזה')}</option>
                    </select>
                  </label>
                )}
              </>
            )}
          </fieldset>

          {source && (
            <>
              <div className="mini-label">{tr('מה נכנס לפי הקובץ')}</div>
              <ul className="evidence">
                {source.movements.slice(0, 6).map((m) => (
                  <li key={m.id}>
                    <span className="dim num">{shortDate(m.date)}</span>
                    <span className="evidence-name">{m.description}</span>
                    <span className="num">{ilsExact(m.amount)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {!readOnly && (onReject || onRemove) && (
            <div className="income-actions">
              {onReject && (
                <button className="link-btn" onClick={onReject}>
                  {tr('זו לא הכנסה')}
                </button>
              )}
              {onRemove && (
                <button className="link-btn quiet" onClick={onRemove}>
                  {source ? tr('מחיקת מה שהזנתם') : tr('מחיקת ההכנסה')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  )
}

/**
 * שדה שנשמר כשיוצאים ממנו.
 *
 * ההתאמה לקובץ נעשית לפי השם והסכום. בשמירה על כל הקשה, "משכורת" חצי מוקלדת כבר
 * מתאימה למשכורת שבקובץ, והשורה קופצת למקום אחר באמצע ההקלדה.
 */
function CommitField({
  label,
  value,
  onCommit,
  ...input
}: {
  label: string
  value: string
  onCommit: (value: string) => void
  type?: 'number'
  placeholder?: string
  autoFocus?: boolean
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <label className="form-field">
      <span>{label}</span>
      <input
        type={input.type ?? 'text'}
        {...(input.type === 'number' ? { min: 0, step: 100 } : {})}
        placeholder={input.placeholder}
        autoFocus={input.autoFocus}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft.trim() !== value && onCommit(draft.trim())}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </label>
  )
}
