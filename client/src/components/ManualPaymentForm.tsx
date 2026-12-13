import { useState } from 'react'
import type { CategoryId, Frequency, Necessity, Transaction } from '../types'
import { guessCategory, NECESSITY_LABEL } from '../lib/categories'
import { useCategories } from '../lib/categoryContext'
import { FREQUENCIES, FREQUENCY_LABEL, frequencyInText, monthlyEquivalent } from '../lib/frequency'
import { ils } from '../lib/format'
import { tr, trf } from '../lib/i18n'

interface Props {
  /** ערכי פתיחה לעריכת תשלום קיים; ריק = הוספה חדשה */
  editing?: Transaction
  /** התדירות שכבר נבחרה לבית העסק הזה, כדי שעריכה לא תמחק אותה */
  editingFrequency?: Frequency
  defaultDate: string
  /** ‏undefined = לזהות לבד */
  onSave: (payment: ManualPaymentDraft, frequency: Frequency | undefined) => void
  onCancel: () => void
}

export interface ManualPaymentDraft {
  id?: string
  merchant: string
  amount: number
  date: string
  category: CategoryId
  necessity: Necessity
  paidVia: string
  note: string
}

export default function ManualPaymentForm({ editing, editingFrequency, defaultDate, onSave, onCancel }: Props) {
  const cats = useCategories()
  const [merchant, setMerchant] = useState(editing?.merchant ?? '')
  const [amount, setAmount] = useState<string>(editing ? String(editing.amount) : '')
  const [date, setDate] = useState(editing?.date ?? defaultDate)
  const [paidVia, setPaidVia] = useState(editing?.paidVia ?? '')
  const [note, setNote] = useState('')
  // פעם ברירת המחדל הייתה "כל חודש", וכל תשלום בודד נרשם כחיוב קבוע
  const [frequency, setFrequency] = useState<Frequency | ''>(editingFrequency ?? '')
  // הקטגוריה ננחשת מהשם עד שהמשתמש בוחר בעצמו
  const [category, setCategory] = useState<CategoryId | ''>(editing?.category ?? '')
  const [necessity, setNecessity] = useState<Necessity | ''>(editing?.necessity ?? '')

  const effectiveCategory: CategoryId = category || (merchant ? guessCategory(merchant, cats.list) : 'other')
  const effectiveNecessity: Necessity = necessity || cats.byId(effectiveCategory).necessity
  const numericAmount = Number(amount) || 0
  const valid = merchant.trim().length > 0 && numericAmount > 0 && !!date

  function submit() {
    if (!valid) return
    onSave(
      {
        id: editing?.id,
        merchant: merchant.trim(),
        amount: numericAmount,
        date,
        category: effectiveCategory,
        necessity: effectiveNecessity,
        paidVia: paidVia.trim(),
        note: note.trim(),
      },
      frequency || undefined,
    )
  }


  return (
    <div className="card manual-form">
      <div className="card-title">
        {editing ? tr('✏️ עריכת תשלום ידני') : tr('➕ הוספת תשלום שלא מופיע בכרטיס')}
      </div>
      <div className="card-sub">{tr('לתשלומים שיוצאים מהחשבון אבל לא דרך כרטיס האשראי — העברה לאמא על החשמל, מזומן, הוראת קבע בבנק, או צ׳ק.')}</div>

      <div className="grid cols-2" style={{ gap: 12 }}>
        <label className="form-field">
          <span>{tr('על מה שילמתם')}</span>
          <input
            type="text"
            autoFocus
            value={merchant}
            placeholder={tr('למשל: חשמל')}
            onChange={(e) => setMerchant(e.target.value)}
          />
        </label>

        <label className="form-field">
          <span>{tr('דרך מי שולם')}</span>
          <input
            type="text"
            value={paidVia}
            placeholder={tr('למשל: אמא (העברתי לה)')}
            onChange={(e) => setPaidVia(e.target.value)}
          />
        </label>

        <label className="form-field">
          <span>{tr('סכום')}</span>
          <input
            type="number"
            min={0}
            step={10}
            value={amount}
            placeholder="0"
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>

        <label className="form-field">
          <span>{tr('תאריך')}</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>

        <label className="form-field">
          <span>{tr('קטגוריה')}</span>
          <select
            value={category || effectiveCategory}
            onChange={(e) => setCategory(e.target.value as CategoryId)}
          >
            {cats.list.map((c) => (
              <option key={c.id} value={c.id}>
                {c.emoji} {c.name}
              </option>
            ))}
          </select>
        </label>

        <label className="form-field">
          <span>{tr('נחיצות')}</span>
          <select
            value={necessity || effectiveNecessity}
            onChange={(e) => setNecessity(e.target.value as Necessity)}
          >
            {(['mandatory', 'semi', 'optional'] as Necessity[]).map((n) => (
              <option key={n} value={n}>
                {tr(NECESSITY_LABEL[n])}
              </option>
            ))}
          </select>
        </label>

        <label className="form-field">
          <span>{tr('כל כמה זמן מחייבים')}</span>
          <select value={frequency} onChange={(e) => setFrequency(e.target.value as Frequency | '')}>
            <option value="">{tr('זיהוי אוטומטי')}</option>
            {FREQUENCIES.map((f) => (
              <option key={f} value={f}>
                {tr(FREQUENCY_LABEL[f])}
              </option>
            ))}
          </select>
        </label>

        <label className="form-field">
          <span>{tr('הערה')}</span>
          <input
            type="text"
            value={note}
            placeholder={tr('לא חובה')}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
      </div>

      {frequency && frequency !== 'monthly' && frequency !== 'oneoff' && numericAmount > 0 && (
        <div className="notice" style={{ marginTop: 14 }}>
          {trf('{sum} {freq} שווים ל-{monthly} בחודש. זה המספר שמשווים לתקציב החודשי, והתדירות תישמר גם לחיובים הבאים.', {
            sum: ils(numericAmount),
            freq: frequencyInText(frequency),
            monthly: ils(monthlyEquivalent(numericAmount, frequency)),
          })}
        </div>
      )}

      <div className="toolbar" style={{ marginTop: 14, marginBottom: 0 }}>
        <button className="btn" disabled={!valid} onClick={submit}>
          {editing ? tr('שמירת השינויים') : tr('הוספת התשלום')}
        </button>
        <button className="btn ghost" onClick={onCancel}>{tr('ביטול')}</button>
        {!valid && <span className="dim">{tr('צריך שם, סכום ותאריך')}</span>}
        {valid && !editing && (
          <span className="dim spacer">
            {cats.byId(effectiveCategory).emoji} {cats.byId(effectiveCategory).name} ·{' '}
            {tr(NECESSITY_LABEL[effectiveNecessity])}
          </span>
        )}
      </div>
    </div>
  )
}
