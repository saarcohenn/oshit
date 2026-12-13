import { useMemo, useState } from 'react'
import type { AccountMovement, Frequency, MerchantRule, Transaction } from '../types'
import { accountCharges, typedTwice, type AccountCharge } from '../lib/account'
import { openCommitments } from '../lib/analytics'
import { NECESSITY_LABEL } from '../lib/categories'
import { useCategories } from '../lib/categoryContext'
import { todayIso } from '../lib/coverage'
import { dotted, ils, ilsExact, monthLabel, shortDate } from '../lib/format'
import { frequencyInText } from '../lib/frequency'
import { isolate, tr, trf } from '../lib/i18n'
import type { MerchantFilter } from '../lib/merchants'
import { homeKey } from '../lib/payee'
import { byMonthlyAmount, chargeAmount, nextCharge, type MaybeRecurring, type Recurring } from '../lib/recurring'
import { basisText, maybeText, namesText, perChargeText, periodText } from '../lib/recurringText'
import { chargeCount } from '../lib/savingsText'
import Evidence from './Evidence'
import FrequencySelect from './FrequencySelect'
import { IconClose } from './Icons'
import MaybeAnswer from './MaybeAnswer'
import Modal from './Modal'
import { SimilarStores, StoreNames, type StoreTools } from './StoreNames'

interface Props {
  recurring: Recurring[]
  /** מה שאולי קבוע, ומחכה לתשובה */
  maybe: MaybeRecurring[]
  transactions: Transaction[]
  movements: AccountMovement[]
  frequencies: Record<string, Frequency>
  /** יש נתונים על חודש אחד בלבד, ואי אפשר עוד לראות מה חוזר */
  singleMonth: boolean
  stores: StoreTools
  onSetMerchantRule: (merchantKey: string, patch: Partial<Omit<MerchantRule, 'merchantKey'>>) => void
  /** מסך בתי העסק, מסונן */
  onShowStores: (filter: MerchantFilter) => void
}

/** כמה שאלות מציגים כאן. השאר מחכות במסך בתי העסק */
const MAYBE_SHOWN = 5

/**
 * מה כבר התחייבתם לשלם: חיובים קבועים, ותשלומים שעוד לא נגמרו.
 *
 * כל שורה אומרת למה היא כאן, ממתי ועל אילו חיובים היא נשענת, ואפשר לתקן אותה במקום.
 */
export default function RecurringView({
  recurring,
  maybe,
  transactions,
  movements,
  frequencies,
  singleMonth,
  stores,
  onSetMerchantRule,
  onShowStores,
}: Props) {
  const { payees, readOnly } = stores
  /** החיוב שנפתח, והשם שלו. אחרי שמפרידים ממנו שם אחר הוא יכול לצאת מהרשימה, ואז מוצג מה שהיה */
  const [opened, setOpened] = useState<{ home: string; charge: Recurring | MaybeRecurring } | null>(null)
  const [openedCharge, setOpenedCharge] = useState<AccountCharge | null>(null)
  const commitments = useMemo(() => openCommitments(transactions), [transactions])
  const fromAccount = useMemo(() => accountCharges(movements), [movements])
  const alsoTyped = useMemo(() => typedTwice(fromAccount, movements, transactions), [fromAccount, movements, transactions])

  const open = (charge: Recurring | MaybeRecurring) => {
    const payee = payees.get(charge.merchantKey)
    setOpened({ home: payee ? homeKey(payee) : charge.merchantKey, charge })
  }
  const openedKey = opened && payees.get(opened.home)?.key

  // מה שהוקלד ביד ונמצא גם בבנק נספר ומוצג בשורה של הבנק
  const own = recurring.filter((r) => !alsoTyped.has(r.merchantKey))
  const active = own.filter((r) => !r.ended)
  const ended = own.filter((r) => r.ended)
  const typedAs = (c: AccountCharge) =>
    recurring.filter((r) => alsoTyped.get(r.merchantKey) === c).map((r) => isolate(r.merchant)).join(', ')
  const monthly = (list: Recurring[]) => list.reduce((s, r) => s + r.monthlyCost, 0)
  const optional = recurring.filter((r) => !r.ended && r.necessity === 'optional')
  const accountMonthly = fromAccount.reduce((s, c) => s + c.monthly, 0)
  const total = monthly(active) + accountMonthly

  // מי שקיבל תשובה נשאר במקומו עד שיוצאים מהמסך, כדי שאפשר יהיה לתקן אותה
  const [answered, setAnswered] = useState<MaybeRecurring[]>([])
  const waiting = new Set(maybe.map((m) => m.merchantKey))
  const questions = [...maybe, ...answered.filter((m) => !waiting.has(m.merchantKey))].sort(byMonthlyAmount)

  return (
    <>
      <div className="kpis three">
        <div className="card">
          <div className="stat-label">{tr('חיובים קבועים בחודש')}</div>
          <div className="stat-value">{ils(total)}</div>
          <div className="stat-note">
            {trf('{n}, {sum} בשנה', { n: chargeCount(active.length + fromAccount.length), sum: ils(total * 12) })}
          </div>
        </div>
        <div className="card">
          <div className="stat-label">{tr('מתוכם מותרות')}</div>
          <div className="stat-value">{ils(monthly(optional))}</div>
          <div className="stat-note">{trf('{n}, {sum} בשנה', { n: chargeCount(optional.length), sum: ils(monthly(optional) * 12) })}</div>
        </div>
        <div className="card">
          <div className="stat-label">{tr('נשאר לשלם בתשלומים')}</div>
          <div className="stat-value">{ils(commitments.reduce((s, c) => s + c.remainingAmount, 0))}</div>
          <div className="stat-note">{trf('{sum} בחודש', { sum: ils(commitments.reduce((s, c) => s + c.monthly, 0)) })}</div>
        </div>
      </div>

      {singleMonth && (
        <div className="notice warn">
          {tr('יש נתונים על חודש אחד. חיוב קבוע מזוהה אחרי שהוא חוזר, ולכן הרשימה תתמלא אחרי הייבוא הבא.')}
        </div>
      )}

      {questions.length > 0 && (
        <details className="card fold">
          <summary>{trf('אולי קבועים ({n})', { n: questions.length })}</summary>
          <div className="card-sub">{tr('חוזרים, אבל אין מספיק כדי לקבוע. סמנו מה באמת קבוע, והוא ייכנס לחישוב.')}</div>
          <ul className="fold-list">
            {questions.slice(0, MAYBE_SHOWN).map((m) => (
              <li key={m.merchantKey}>
                <span className="grow">
                  <bdi>{m.merchant}</bdi>
                  <small className="dim">{maybeText(m)}</small>
                </span>
                <button className="link-btn" onClick={() => open(m)}>
                  {chargeCount(m.charges.length)}
                </button>
                <span className="num">{ils(m.amount)}</span>
                {!readOnly && (
                  <MaybeAnswer
                    maybe={m}
                    chosen={frequencies[m.merchantKey]}
                    onAnswer={(frequency) => {
                      setAnswered((prev) => [...prev.filter((p) => p.merchantKey !== m.merchantKey), m])
                      onSetMerchantRule(m.merchantKey, { frequency })
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
          {questions.length > MAYBE_SHOWN && (
            <button className="link-btn" onClick={() => onShowStores('maybe')}>
              {trf('כל ה-{n}, במסך בתי העסק', { n: questions.length })}
            </button>
          )}
        </details>
      )}

      <SimilarStores
        candidates={[...recurring, ...maybe.map((m) => ({ ...m, category: m.charges[0].category }))]}
        stores={stores}
      />

      {active.length > 0 ? (
        <div className="card flush">
          <div className="table-wrap">
            <table className="packed charges responsive short-cells">
              <thead>
                <tr>
                  <th>{tr('בית עסק')}</th>
                  <th>{tr('קטגוריה')}</th>
                  <th>{tr('כל כמה זמן')}</th>
                  <th className="num">{tr('עלות בחודש')}</th>
                  <th className="num">{tr('עלות בשנה')}</th>
                  <th>{tr('החיוב הבא')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {active.map((r) => (
                  <ChargeRow
                    key={r.merchantKey}
                    charge={r}
                    names={namesText(payees.get(r.merchantKey))}
                    chosen={frequencies[r.merchantKey]}
                    readOnly={readOnly}
                    onOpen={() => open(r)}
                    onSetFrequency={(frequency) => onSetMerchantRule(r.merchantKey, { frequency })}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <p className="table-hint">
            {tr('חיוב נחשב קבוע כשסימנתם אותו, כשחברת האשראי מדווחת על הוראת קבע, או כשהוא חוזר במרווח קבוע ובאותו סכום. ביקור חוזר במסעדה הוא לא חיוב קבוע.')}
            {!readOnly && (
              <>
                {' '}
                {tr('אותו גוף מופיע פעמיים?')}{' '}
                <button className="link-btn" onClick={() => onShowStores('recurring')}>
                  {tr('תנו לשניהם אותו שם, והם ייספרו יחד')}
                </button>
              </>
            )}
          </p>
        </div>
      ) : (
        !singleMonth && (
          <div className="card">
            <p className="dim">{tr('לא נמצאו חיובים קבועים. אפשר לסמן בית עסק כקבוע במסך העסקאות.')}</p>
          </div>
        )
      )}

      {fromAccount.length > 0 && (
        <div className="card">
          <div className="card-title">{tr('יורד ישירות מהחשבון')}</div>
          <div className="card-sub">{tr('חוזר במרווח קבוע בקובץ העו״ש, ולא עובר בכרטיס.')}</div>
          <ul className="fold-list">
            {fromAccount.map((c) => (
              <li key={c.key}>
                <span className="grow">
                  <bdi>{c.name}</bdi>
                  <small className="dim">{dotted(perChargeText(c.amount, c.frequency), periodText(c))}</small>
                  {typedAs(c) && (
                    <small className="dim">{trf('הזנתם אותו גם ביד: {name}. הוא נספר כאן פעם אחת.', { name: typedAs(c) })}</small>
                  )}
                </span>
                <button className="link-btn" onClick={() => setOpenedCharge(c)}>
                  {chargeCount(c.movements.length)}
                </button>
                <span className="num strong">{trf('{sum} בחודש', { sum: ils(c.monthly) })}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {ended.length > 0 && (
        <details className="card fold">
          <summary>{trf('כנראה הופסקו ({n})', { n: ended.length })}</summary>
          <ul className="fold-list">
            {ended.map((r) => (
              <li key={r.merchantKey}>
                <span className="grow">
                  <bdi>{r.merchant}</bdi>
                  <small className="dim">{periodText(r)}</small>
                </span>
                <span className="num dim">{trf('היה {sum} בחודש', { sum: ils(r.monthlyCost) })}</span>
                <button className="link-btn" onClick={() => open(r)}>
                  {chargeCount(r.charges.length)}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {commitments.length > 0 && (
        <div className="card">
          <div className="card-title">{tr('תשלומים פתוחים')}</div>
          <div className="card-sub">{tr('קניות שנפרסו לתשלומים. הכסף הזה כבר תפוס בחודשים הבאים.')}</div>
          <ul className="fold-list">
            {commitments.map((c, i) => (
              <li key={`${c.merchant}-${i}`} className="commitment">
                <span className="grow">
                  <bdi>{c.merchant}</bdi>
                  <small className="dim">
                    {trf('תשלום {cur} מתוך {total}, {sum} בחודש', { cur: c.paid, total: c.total, sum: ils(c.monthly) })}
                  </small>
                </span>
                <span className="bar" aria-hidden>
                  <span style={{ width: `${(c.paid / c.total) * 100}%`, background: 'var(--accent)' }} />
                </span>
                <span className="num">{trf('נשאר {sum}', { sum: ils(c.remainingAmount) })}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {opened && (
        <ChargesDialog
          charge={
            recurring.find((r) => r.merchantKey === openedKey) ??
            maybe.find((m) => m.merchantKey === openedKey) ??
            opened.charge
          }
          home={opened.home}
          stores={stores}
          onClose={() => setOpened(null)}
        />
      )}

      {openedCharge && (
        <Modal
          wide
          title={openedCharge.name}
          subtitle={dotted(tr('לפי קובץ העו״ש'), periodText(openedCharge))}
          onClose={() => setOpenedCharge(null)}
        >
          <ul className="evidence">
            {openedCharge.movements.map((m) => (
              <li key={m.id}>
                <span className="dim num">{shortDate(m.date)}</span>
                <span className="evidence-name">{m.description}</span>
                <span className="num">{ilsExact(Math.abs(m.amount))}</span>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </>
  )
}

function ChargeRow({
  charge: r,
  names,
  chosen,
  readOnly,
  onOpen,
  onSetFrequency,
}: {
  charge: Recurring
  /** השמות הנוספים שהוא מגיע בהם */
  names?: string
  chosen?: Frequency
  readOnly: boolean
  onOpen: () => void
  onSetFrequency: (frequency: Frequency | undefined) => void
}) {
  const cats = useCategories()
  const perCharge = r.mixed ? undefined : perChargeText(chargeAmount(r), r.frequency)
  const { arrives } = r
  return (
    <tr>
      <td className="cell-title">
        <span className="strong">
          <bdi>{r.merchant}</bdi>
        </span>
        {names && <div className="mini-label">{names}</div>}
        <div className="mini-label">
          {basisText(r)}
          {' · '}
          <button className="link-btn" onClick={onOpen}>
            {chargeCount(r.charges.length)}
          </button>
        </div>
      </td>
      <td className="charge-category" data-label={tr('קטגוריה')}>
        <span>
          {cats.byId(r.category).emoji} {cats.byId(r.category).name}
          <div className="mini-label">{tr(NECESSITY_LABEL[r.necessity])}</div>
        </span>
      </td>
      <td className="charge-often" data-label={tr('כל כמה זמן')}>
        <span>
          <FrequencySelect
            name={r.merchant}
            chosen={chosen}
            detected={r.frequency}
            mixed={r.mixed}
            disabled={readOnly}
            onChange={onSetFrequency}
          />
          <div className="mini-label">{periodText(r)}</div>
          {arrives && (
            <div className="mini-label rhythm-differs">
              {trf('לפי החיובים: {freq}', { freq: frequencyInText(arrives) })}
              {!readOnly && (
                <>
                  {' · '}
                  <button
                    className="link-btn"
                    aria-label={trf('לתקן את {name}: {freq}', { name: r.merchant, freq: frequencyInText(arrives) })}
                    onClick={() => onSetFrequency(arrives)}
                  >
                    {tr('לתקן')}
                  </button>
                </>
              )}
            </div>
          )}
        </span>
      </td>
      <td className="num strong charge-cost" data-label={tr('עלות בחודש')}>
        <span>
          {ils(r.monthlyCost)}
          {perCharge && <div className="mini-label">{perCharge}</div>}
        </span>
      </td>
      <td className="num charge-year" data-label={tr('עלות בשנה')}>
        {ils(r.yearly)}
      </td>
      <td className="dim charge-next" data-label={tr('החיוב הבא')}>
        {monthLabel(nextCharge(r.rhythms, todayIso()))}
      </td>
      <td className="cell-action">
        {!readOnly && (
          <button
            className="icon-btn sm danger"
            title={tr('זה לא חיוב קבוע')}
            aria-label={trf('{name} הוא לא חיוב קבוע', { name: r.merchant })}
            onClick={() => onSetFrequency('oneoff')}
          >
            <IconClose size={15} />
          </button>
        )}
      </td>
    </tr>
  )
}

/** על אילו חיובים השורה נשענת, ובאילו שמות הם הגיעו */
function ChargesDialog({
  charge,
  home,
  stores,
  onClose,
}: {
  charge: Recurring | MaybeRecurring
  /** המפתח של השם שמוצג */
  home: string
  stores: StoreTools
  onClose: () => void
}) {
  const payee = stores.payees.get(home)
  return (
    <Modal
      wide
      title={charge.merchant}
      subtitle={'basis' in charge ? dotted(basisText(charge), periodText(charge)) : maybeText(charge)}
      onClose={onClose}
    >
      {payee && (
        <StoreNames payee={payee} stores={stores}>
          {tr('החיובים')}
        </StoreNames>
      )}
      <Evidence rows={charge.charges} asBilled />
    </Modal>
  )
}
