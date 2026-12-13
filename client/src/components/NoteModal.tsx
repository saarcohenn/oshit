import { useMemo, useState } from 'react'
import type { CategoryId, ContextNote, Transaction } from '../types'
import { useCategories } from '../lib/categoryContext'
import { newNote, transactionsOfNote } from '../lib/contextNotes'
import { monthRange, todayIso } from '../lib/coverage'
import { ils, monthLabel, plural, shortDate } from '../lib/format'
import { tr, trf } from '../lib/i18n'
import { addMonths } from '../lib/plan'
import Modal from './Modal'

/** מה שכבר ידוע על ההקשר כשפותחים את החלון. ‏id קיים = עריכה של הקשר שנשמר */
export type NoteDraft = Partial<ContextNote>

interface Props {
  draft: NoteDraft
  transactions: Transaction[]
  onSave: (note: ContextNote) => void
  onClose: () => void
}

const PREVIEW_ROWS = 4

/**
 * החלון שבו מספרים לאפליקציה מה קרה.
 *
 * הקניות שההקשר תופס מוצגות תוך כדי מילוי: בלי זה אין דרך לדעת אם "ספה חדשה"
 * באמת הוציאה את הספה מהממוצעים, או שהיא נרשמה בקטגוריה אחרת.
 */
export default function NoteModal({ draft, transactions, onSave, onClose }: Props) {
  const cats = useCategories()
  const decision = draft.effect === 'dismiss' || draft.effect === 'not_income'
  const thisMonth = todayIso().slice(0, 7)

  const [text, setText] = useState(draft.text ?? '')
  const [effect, setEffect] = useState(draft.effect ?? 'one_time')
  const [fromMonth, setFromMonth] = useState(draft.fromMonth ?? (draft.id ? '' : thisMonth))
  const [toMonth, setToMonth] = useState(draft.toMonth ?? (draft.id ? '' : thisMonth))
  const [amount, setAmount] = useState(draft.amount ? String(draft.amount) : '')
  const [category, setCategory] = useState<CategoryId>(draft.category ?? '')
  const [merchantKey, setMerchantKey] = useState(draft.merchantKey ?? '')

  const months = useMemo(() => {
    const first = transactions.reduce((min, t) => (t.date && t.date.slice(0, 7) < min ? t.date.slice(0, 7) : min), thisMonth)
    const known = [first, fromMonth, toMonth].filter(Boolean).sort()[0]
    return monthRange(known, addMonths(thisMonth, 12)).reverse()
  }, [transactions, thisMonth, fromMonth, toMonth])

  const merchants = useMemo(() => {
    const names = new Map<string, string>()
    for (const t of transactions) {
      if (!category || t.category === category || t.merchantKey === merchantKey) names.set(t.merchantKey, t.merchant)
    }
    return [...names].sort((a, b) => a[1].localeCompare(b[1], 'he'))
  }, [transactions, category, merchantKey])

  const note: ContextNote = {
    ...newNote({ text: '', effect: 'info', source: 'manual' }),
    ...draft,
    text: text.trim(),
    ...(decision
      ? {}
      : {
          effect,
          fromMonth: fromMonth || undefined,
          toMonth: toMonth || undefined,
          amount: Number(amount) > 0 ? Number(amount) : undefined,
          category: category || undefined,
          merchantKey: merchantKey || undefined,
        }),
  }
  const covered = decision ? [] : transactionsOfNote(note, transactions)
  const targeted = !!category || !!merchantKey

  const title =
    draft.effect === 'dismiss'
      ? tr('למה ההצעה לא מתאימה?')
      : draft.effect === 'not_income'
        ? tr('למה זו לא הכנסה?')
        : draft.id
          ? tr('עריכת הקשר')
          : tr('מה קרה?')

  return (
    <Modal
      title={title}
      subtitle={decision ? tr('לא חובה, אבל ההסבר עוזר ל-Osh ולסוכנים לא להציע את זה שוב.') : tr('דברים שהמספרים לבדם לא מספרים: קנייה גדולה, שיפוץ, חופשה, מקום עבודה חדש.')}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            {tr('ביטול')}
          </button>
          <button className="btn" disabled={!decision && !note.text} onClick={() => onSave(note)}>
            {tr('שמירה')}
          </button>
        </>
      }
    >
      <div className="dialog-form note-form">
        <label className="form-field">
          <span>{decision ? tr('ההסבר שלכם') : tr('במילים שלכם')}</span>
          <textarea
            rows={decision ? 2 : 3}
            maxLength={500}
            value={text}
            placeholder={decision ? '' : tr('למשל: קנינו ספה חדשה ומסדרים את הסלון')}
            onChange={(e) => setText(e.target.value)}
          />
        </label>

        {!decision && (
          <>
            <fieldset className="choice-group">
              <legend>{tr('מה האפליקציה צריכה לעשות עם זה?')}</legend>
              <div className="note-effects">
                <label className={`note-effect ${effect === 'one_time' ? 'on' : ''}`}>
                  <input type="radio" name="note-effect" checked={effect === 'one_time'} onChange={() => setEffect('one_time')} />
                  <span>
                    <b>{tr('אירוע חד-פעמי')}</b>
                    <small>{tr('הקניות שלו לא נספרות בממוצעים ובהצעות החיסכון')}</small>
                  </span>
                </label>
                <label className={`note-effect ${effect === 'info' ? 'on' : ''}`}>
                  <input type="radio" name="note-effect" checked={effect === 'info'} onChange={() => setEffect('info')} />
                  <span>
                    <b>{tr('רק לזכור')}</b>
                    <small>{tr('הסבר לכם, ל-Osh ולסוכנים. החישובים לא משתנים')}</small>
                  </span>
                </label>
              </div>
            </fieldset>

            <div className="note-grid">
              <label className="form-field">
                <span>{tr('מחודש')}</span>
                <select
                  value={fromMonth}
                  onChange={(e) => {
                    setFromMonth(e.target.value)
                    if (toMonth && e.target.value > toMonth) setToMonth(e.target.value)
                  }}
                >
                  <option value="">{tr('בלי התחלה')}</option>
                  {months.map((m) => (
                    <option key={m} value={m}>
                      {monthLabel(m)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                <span>{tr('עד חודש')}</span>
                <select
                  value={toMonth}
                  onChange={(e) => {
                    setToMonth(e.target.value)
                    if (e.target.value && fromMonth > e.target.value) setFromMonth(e.target.value)
                  }}
                >
                  <option value="">{tr('בלי סוף')}</option>
                  {months.map((m) => (
                    <option key={m} value={m}>
                      {monthLabel(m)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                <span>{tr('קטגוריה')}</span>
                <select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="">{tr('לא נבחרה')}</option>
                  {cats.list.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.emoji} {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                <span>{tr('בית עסק')}</span>
                <select value={merchantKey} onChange={(e) => setMerchantKey(e.target.value)}>
                  <option value="">{category ? tr('כל בתי העסק בקטגוריה') : tr('לא נבחר')}</option>
                  {merchants.map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                <span>{tr('כמה תכננתם להוציא (לא חובה)')}</span>
                <input type="number" min={0} step={100} value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
            </div>

            {targeted ? (
              <div className="note-preview-box">
                <div className="note-preview-head">
                  <span>{covered.length ? tr('הקניות ששייכות לזה') : tr('עוד אין קניות מתאימות. הן ייכנסו לבד כשתייבאו אותן.')}</span>
                  {covered.length > 0 && (
                    <b>
                      {plural(covered.length, 'קנייה', 'קניות')} · {ils(covered.reduce((s, t) => s + t.amount, 0))}
                    </b>
                  )}
                </div>
                {covered.slice(0, PREVIEW_ROWS).map((t) => (
                  <div className="mini-tx" key={t.id}>
                    <span className="dim num">{shortDate(t.date)}</span>
                    <span className="grow mini-tx-name">{t.merchant}</span>
                    <span className="num">{ils(t.amount)}</span>
                  </div>
                ))}
                {covered.length > PREVIEW_ROWS && (
                  <div className="dim tiny">{trf('ועוד {n}', { n: covered.length - PREVIEW_ROWS })}</div>
                )}
              </div>
            ) : (
              effect === 'one_time' && (
                <div className="notice warn">
                  {tr('בחרו קטגוריה או בית עסק. בלי זה אין דרך לדעת אילו קניות שייכות לאירוע, והממוצעים לא ישתנו.')}
                </div>
              )
            )}
          </>
        )}

        <p className="dim tiny">{tr('מה שכתוב כאן נשלח ל-Anthropic יחד עם הסיכומים, כש-Osh והסוכנים עובדים.')}</p>
      </div>
    </Modal>
  )
}
