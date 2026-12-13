import { useMemo, useRef, useState } from 'react'
import type { CategoryId, Frequency, MerchantRule, Necessity, Transaction } from '../types'
import { NECESSITIES, NECESSITY_LABEL } from '../lib/categories'
import { useCategories } from '../lib/categoryContext'
import { FREQUENCY_LABEL, frequencyInText } from '../lib/frequency'
import { dotted, ils, shortDate, txCount } from '../lib/format'
import { isolate, tr, trf } from '../lib/i18n'
import {
  groupMerchants,
  MERCHANT_FILTERS,
  MERCHANT_GROUPINGS,
  MERCHANT_SORTS,
  merchantRows,
  passesFilter,
  passesQuery,
  sortMerchants,
  STARTS_DESCENDING,
  type MerchantFilter,
  type MerchantGrouping,
  type MerchantRow,
  type MerchantSort,
} from '../lib/merchants'
import { homeKey, storeNamed } from '../lib/payee'
import type { MaybeRecurring, Recurring } from '../lib/recurring'
import { basisText, maybeText, namesText, periodText } from '../lib/recurringText'
import { useRemembered } from '../lib/useRemembered'
import Evidence from './Evidence'
import FrequencySelect from './FrequencySelect'
import { IconChevron, IconPencil } from './Icons'
import MaybeAnswer from './MaybeAnswer'
import Modal from './Modal'
import { StoreNames, type StoreTools } from './StoreNames'

interface Props {
  /** אחרי כללי בית העסק */
  transactions: Transaction[]
  stores: StoreTools
  recurring: Recurring[]
  /** מה שאולי קבוע, ומחכה לתשובה */
  maybe: MaybeRecurring[]
  /** נשמר מעל המסך, כי אפשר להגיע לכאן ישר לרשימת ה"אולי קבועים" */
  filter: MerchantFilter
  onFilter: (filter: MerchantFilter) => void
  onSetMerchantRule: (merchantKey: string, patch: Partial<Omit<MerchantRule, 'merchantKey'>>) => void
}

const PAGE = 50

const FILTER_LABEL: Record<MerchantFilter, string> = {
  all: 'הכול',
  maybe: 'אולי קבועים',
  recurring: 'קבועים',
  unsorted: 'בלי קטגוריה',
  unnamed: 'לא נתתם שם',
}

/** כל סינון הוא משימה, והשורה הזו אומרת מה עושים בה */
const FILTER_HINT: Partial<Record<MerchantFilter, string>> = {
  maybe: 'נראים קבועים, אבל אין מספיק כדי לקבוע. אחרי תשובה אחת, מה שקבוע נספר בחיובים הקבועים, ומה שלא לא יופיע כאן שוב.',
  recurring: 'מה שסימנתם, מה שחברת האשראי מדווחת עליו כהוראת קבע, ומה שחוזר במרווח קבוע ובאותו סכום.',
  unsorted: 'השם שלהם לא אמר לנו לאיזו קטגוריה הם שייכים. הבחירה תחול על כל הקניות שלהם, גם בקבצים הבאים.',
  unnamed: 'הבנק מקצר שמות ל-14 תווים. שם שתתנו כאן יחליף את המקוצר בכל המסכים, גם בקבצים הבאים.',
}

const SORT_LABEL: Record<MerchantSort, string> = {
  total: 'מיון: סכום',
  name: 'מיון: שם בית עסק',
  count: 'מיון: מספר עסקאות',
  months: 'מיון: מספר חודשים',
  last: 'מיון: עסקה אחרונה',
  category: 'מיון: קטגוריה',
  necessity: 'מיון: נחיצות',
  frequency: 'מיון: תדירות',
}

const GROUPING_LABEL: Record<MerchantGrouping, string> = {
  none: 'בלי קיבוץ',
  category: 'קיבוץ: קטגוריה',
  necessity: 'קיבוץ: נחיצות',
  frequency: 'קיבוץ: תדירות',
}

/**
 * כל בתי העסק: איך הם נקראים, לאיזו קטגוריה הם שייכים, ומי מהם מחייב באופן קבוע.
 *
 * מאות שורות הן לא רשימה שקוראים. לכן אפשר לסדר לפי כל עמודה, לקבץ, ולסנן למה
 * שמחכה להחלטה, והמסך מציג עמוד אחד בכל פעם.
 */
export default function MerchantsPanel({
  transactions,
  stores,
  recurring,
  maybe,
  filter,
  onFilter,
  onSetMerchantRule,
}: Props) {
  const cats = useCategories()
  const { payees, readOnly } = stores
  const [query, setQuery] = useState('')
  const [sort, setSort] = useRemembered<MerchantSort>('oshit.storesSort', MERCHANT_SORTS, 'total')
  const [reversed, setReversed] = useState(false)
  const [grouping, setGrouping] = useRemembered<MerchantGrouping>('oshit.storesGrouping', MERCHANT_GROUPINGS, 'none')
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  const [pages, setPages] = useState<Record<string, number>>({})
  /** המפתח של השם שמוצג. בית העסק עצמו יכול לקבל מפתח אחר, אחרי שמפרידים ממנו שם */
  const [opened, setOpened] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const sections = useRef(new Map<string, HTMLElement>())

  /*
   * מי ששיניתם בזמן שהסינון פתוח נשאר על המסך עד שמחליפים סינון. שורה שנעלמת ברגע
   * שעונים עליה לא משאירה דרך לתקן. הערך הוא השאלה ששאלנו, כי אחרי התשובה היא יוצאת
   * מרשימת ה"אולי קבועים".
   */
  const [touched, setTouched] = useState<Map<string, MaybeRecurring | undefined>>(new Map())

  const rows = useMemo(
    () => merchantRows({ transactions, payees, recurring, maybe }),
    [transactions, payees, recurring, maybe],
  )
  const counts = useMemo(
    () => new Map(MERCHANT_FILTERS.map((f) => [f, rows.filter((r) => passesFilter(r, f)).length])),
    [rows],
  )
  const named = rows.filter((r) => r.alias).length

  const descending = STARTS_DESCENDING[sort] !== reversed
  const groups = useMemo(() => {
    const shown = rows.filter((r) => (passesFilter(r, filter) || touched.has(r.merchantKey)) && passesQuery(r, query))
    return groupMerchants(sortMerchants(shown, sort, descending, cats), grouping)
  }, [rows, filter, touched, query, sort, descending, grouping, cats])
  const shownCount = groups.reduce((s, g) => s + g.rows.length, 0)

  const grouped = grouping !== 'none'
  // חיפוש פותח את כל הקבוצות: תוצאה שמסתתרת בתוך קבוצה סגורה נראית כאילו לא נמצאה
  const isOpen = (key: string) => !grouped || !!query.trim() || groups.length === 1 || openGroups.has(key)
  const allOpen = groups.every((g) => isOpen(g.key))

  const firstPage = () => setPages({})

  function sortBy(next: MerchantSort) {
    setReversed(next === sort ? !reversed : false)
    setSort(next)
    firstPage()
  }

  function toggleGroup(key: string) {
    setOpenGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function change(row: MerchantRow, patch: Partial<Omit<MerchantRule, 'merchantKey'>>) {
    setTouched((prev) => new Map(prev).set(row.merchantKey, row.maybe ?? prev.get(row.merchantKey)))
    onSetMerchantRule(row.merchantKey, patch)
  }

  /** בית עסק אחר שכבר נקרא כמו מה שמקלידים עכשיו. שמירה תאחד ביניהם */
  const sameName = (row: MerchantRow) =>
    draft.trim() && draft.trim() !== row.display ? storeNamed(payees, draft, row.payee) : undefined

  function rename(row: MerchantRow) {
    const alias = draft.trim()
    if (alias !== (row.alias ?? row.display)) {
      // אחרי איחוד השורה מקבלת את המפתח של הוותיק מביניהם, ובלעדיו היא הייתה נעלמת מהסינון
      const other = sameName(row)
      if (other) setTouched((prev) => new Map(prev).set(other.key, prev.get(other.key)))
      // שם זהה לזה שהבנק שלח אינו כינוי, אלא אם הוא מה שמחבר כמה שמות
      change(row, { alias: alias && (alias !== row.original || row.names.length > 1) ? alias : undefined })
    }
    setEditing(null)
  }

  const groupName = (key: string) => {
    if (grouping === 'category') return `${cats.byId(key).emoji} ${cats.byId(key).name}`
    if (grouping === 'necessity') return tr(NECESSITY_LABEL[key as Necessity])
    if (key === 'maybe') return tr('אולי קבועים')
    if (key === 'none') return tr('לא קבועים')
    return tr(FREQUENCY_LABEL[key as Frequency])
  }

  const heading = (by: MerchantSort, label: string, num = false) => (
    <th className={num ? 'num' : undefined} aria-sort={sort === by ? (descending ? 'descending' : 'ascending') : undefined}>
      <button className={`th-sort ${sort === by ? 'on' : ''}`} onClick={() => sortBy(by)}>
        {tr(label)}
        <IconChevron size={13} className={sort === by && !descending ? 'flip' : undefined} />
      </button>
    </th>
  )

  const editedRow = editing ? rows.find((r) => r.merchantKey === editing) : undefined
  const merging = editedRow && sameName(editedRow)
  const openedRow = opened ? rows.find((r) => r.merchantKey === (payees.get(opened)?.key ?? opened)) : undefined
  const questionOf = (row: MerchantRow) => row.maybe ?? touched.get(row.merchantKey)

  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">{tr('בתי עסק')}</h1>
          <div className="page-sub">
            {trf('{n} בתי עסק בכל החודשים שיובאו', { n: rows.length })}
            {named > 0 && `, ${trf('{n} עם שם שנתתם', { n: named })}`}
          </div>
        </div>
      </div>

      <div className="control-row">
        <div className="seg store-filters" role="group" aria-label={tr('מה להציג')}>
          {MERCHANT_FILTERS.map((f) => (
            <button
              key={f}
              className={filter === f ? 'on' : ''}
              aria-pressed={filter === f}
              onClick={() => {
                onFilter(f)
                setTouched(new Map())
                firstPage()
              }}
            >
              {tr(FILTER_LABEL[f])}
              <span className="seg-count">{counts.get(f)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="filter-row">
        <input
          type="search"
          className="filter store-search"
          placeholder={tr('חיפוש בית עסק…')}
          aria-label={tr('חיפוש בית עסק…')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            firstPage()
          }}
        />
        <select
          className="filter store-organise"
          value={sort}
          aria-label={tr('איך למיין')}
          onChange={(e) => {
            setSort(e.target.value as MerchantSort)
            setReversed(false)
            firstPage()
          }}
        >
          {MERCHANT_SORTS.map((s) => (
            <option key={s} value={s}>
              {tr(SORT_LABEL[s])}
            </option>
          ))}
        </select>
        <button
          className="filter-toggle sort-direction"
          title={tr('היפוך הסדר')}
          aria-label={tr('היפוך הסדר')}
          aria-pressed={reversed}
          onClick={() => {
            setReversed(!reversed)
            firstPage()
          }}
        >
          <IconChevron size={15} className={descending ? undefined : 'flip'} />
        </button>
        <select
          className="filter store-organise"
          value={grouping}
          aria-label={tr('איך לקבץ')}
          onChange={(e) => {
            setGrouping(e.target.value as MerchantGrouping)
            setOpenGroups(new Set())
            firstPage()
          }}
        >
          {MERCHANT_GROUPINGS.map((g) => (
            <option key={g} value={g}>
              {tr(GROUPING_LABEL[g])}
            </option>
          ))}
        </select>
        {grouped && groups.length > 1 && (
          <button
            className="link-btn strong-link spacer"
            onClick={() => setOpenGroups(allOpen ? new Set() : new Set(groups.map((g) => g.key)))}
          >
            {allOpen ? tr('סגירת הכול') : tr('פתיחת הכול')}
          </button>
        )}
      </div>

      {FILTER_HINT[filter] && <p className="filter-hint">{tr(FILTER_HINT[filter]!)}</p>}

      {shownCount === 0 ? (
        <div className="card">
          <p className="dim">
            {filter === 'maybe' && !query.trim()
              ? tr('אין כרגע חיובים שמחכים לתשובה. הרשימה מתעדכנת עם כל ייבוא.')
              : tr('לא נמצאו בתי עסק מתאימים לסינון.')}
          </p>
        </div>
      ) : (
        <div className="card flush">
          <div className="table-wrap">
            <table className="tx-table packed stores responsive">
              <thead>
                <tr>
                  {heading('name', 'בית עסק')}
                  {heading('total', 'סך הכל', true)}
                  {heading('count', 'עסקאות', true)}
                  {heading('last', 'אחרונה', true)}
                  {heading('category', 'קטגוריה')}
                  {heading('necessity', 'נחיצות')}
                  {heading('frequency', 'תדירות')}
                </tr>
              </thead>
              {groups.map((group) => {
                const last = Math.ceil(group.rows.length / PAGE) - 1
                const page = Math.min(pages[group.key] ?? 0, last)
                return (
                  <tbody
                    key={group.key}
                    ref={(el) => {
                      if (el) sections.current.set(group.key, el)
                      else sections.current.delete(group.key)
                    }}
                  >
                    {grouped && (
                      <tr className="group-row">
                        <th colSpan={7} scope="rowgroup">
                          <button aria-expanded={isOpen(group.key)} onClick={() => toggleGroup(group.key)}>
                            <span className={`chevron ${isOpen(group.key) ? 'open' : ''}`} aria-hidden>
                              ▾
                            </span>
                            <b>{groupName(group.key)}</b>
                            <span>{storeCount(group.rows.length)}</span>
                            <span className="num spacer">{ils(group.total)}</span>
                          </button>
                        </th>
                      </tr>
                    )}
                    {isOpen(group.key) &&
                      group.rows.slice(page * PAGE, (page + 1) * PAGE).map((row) => {
                        const { emoji } = cats.byId(row.category)
                        const question = questionOf(row)
                        return (
                          <tr key={row.merchantKey}>
                            <td className="cell-title store-name">
                              {editing === row.merchantKey ? (
                                <form
                                  className="alias-cell"
                                  onSubmit={(e) => {
                                    e.preventDefault()
                                    rename(row)
                                  }}
                                >
                                  <input
                                    type="text"
                                    autoFocus
                                    list="store-names"
                                    aria-describedby="store-merge"
                                    value={draft}
                                    placeholder={tr('למשל: מוסך של אבי')}
                                    aria-label={trf('השם של {name}', { name: row.original })}
                                    onChange={(e) => setDraft(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Escape') setEditing(null)
                                    }}
                                  />
                                  <button type="submit" className="btn sm">
                                    {tr('שמירה')}
                                  </button>
                                  <button type="button" className="link-btn" onClick={() => setEditing(null)}>
                                    {tr('ביטול')}
                                  </button>
                                  <small id="store-merge" className={merging ? 'strong' : 'dim'} role="status">
                                    {merging
                                      ? trf('יאוחד עם {name}: הקניות ייספרו יחד, לפי הקטגוריה והתדירות שלו', { name: isolate(merging.name) })
                                      : tr('שם שכבר יש לבית עסק אחר מאחד ביניהם')}
                                  </small>
                                </form>
                              ) : (
                                <div className="store-title">
                                  <span aria-hidden>{emoji}</span>
                                  <b>
                                    <bdi>{row.display}</bdi>
                                  </b>
                                  {!readOnly && (
                                    <button
                                      className="icon-btn sm ghost"
                                      title={tr('שם אחר')}
                                      aria-label={trf('שם אחר במקום {name}', { name: row.display })}
                                      onClick={() => {
                                        setEditing(row.merchantKey)
                                        setDraft(row.alias ?? row.display)
                                      }}
                                    >
                                      <IconPencil size={14} />
                                    </button>
                                  )}
                                </div>
                              )}
                              {namesText(row.payee) && <div className="mini-label">{namesText(row.payee)}</div>}
                              {filter === 'recurring' && row.recurring && (
                                <div className="mini-label">{dotted(basisText(row.recurring), periodText(row.recurring))}</div>
                              )}
                              {filter === 'maybe' && question && (
                                <>
                                  <div className="mini-label">{maybeText(question)}</div>
                                  {!readOnly && (
                                    <MaybeAnswer
                                      maybe={question}
                                      chosen={row.chosen}
                                      onAnswer={(frequency) => change(row, { frequency })}
                                    />
                                  )}
                                </>
                              )}
                            </td>
                            <td className="num store-total" data-label={tr('סך הכל')}>
                              <span>
                                <b>{ils(row.total)}</b>
                                {row.recurring && !row.recurring.ended && (
                                  <div className="mini-label">{trf('{sum} בחודש', { sum: ils(row.recurring.monthlyCost) })}</div>
                                )}
                              </span>
                            </td>
                            <td className="num store-count" data-label={tr('עסקאות')}>
                              <span>
                                <button
                                  className="link-btn"
                                  onClick={() => setOpened(row.payee ? homeKey(row.payee) : row.merchantKey)}
                                >
                                  {txCount(row.purchases.length)}
                                </button>
                                <div className="mini-label">
                                  {row.months === 1 ? tr('בחודש אחד') : trf('ב-{n} חודשים', { n: row.months })}
                                </div>
                              </span>
                            </td>
                            <td className="num dim store-last" data-label={tr('אחרונה')}>
                              {shortDate(row.lastDate)}
                            </td>
                            <td className="store-category" data-label={tr('קטגוריה')}>
                              <select
                                className="cat-select"
                                value={row.category}
                                disabled={readOnly}
                                aria-label={trf('הקטגוריה של {name}', { name: row.display })}
                                onChange={(e) => change(row, { category: e.target.value as CategoryId })}
                              >
                                {cats.list.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.emoji} {c.name}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="store-need" data-label={tr('נחיצות')}>
                              <select
                                className={`need-select ${row.necessity}`}
                                value={row.necessity}
                                disabled={readOnly}
                                aria-label={trf('הנחיצות של {name}', { name: row.display })}
                                onChange={(e) => change(row, { necessity: e.target.value as Necessity })}
                              >
                                {NECESSITIES.map((n) => (
                                  <option key={n} value={n}>
                                    {tr(NECESSITY_LABEL[n])}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="store-often" data-label={tr('תדירות')}>
                              <FrequencySelect
                                className="freq-select"
                                name={row.display}
                                chosen={row.chosen}
                                detected={row.recurring && !row.recurring.ended ? row.recurring.frequency : undefined}
                                mixed={row.recurring?.mixed && !row.recurring.ended}
                                maybe={row.maybe?.frequency}
                                disabled={readOnly}
                                onChange={(frequency) => change(row, { frequency })}
                              />
                            </td>
                          </tr>
                        )
                      })}
                    {isOpen(group.key) && last > 0 && (
                      <tr className="pager-row">
                        <td colSpan={7}>
                          <Pager
                            page={page}
                            last={last}
                            total={group.rows.length}
                            onPage={(next) => {
                              setPages((prev) => ({ ...prev, [group.key]: next }))
                              sections.current.get(group.key)?.scrollIntoView({ block: 'start' })
                            }}
                          />
                        </td>
                      </tr>
                    )}
                  </tbody>
                )
              })}
            </table>
          </div>
        </div>
      )}

      {editing && (
        <datalist id="store-names">
          {[...new Set(rows.filter((r) => r.merchantKey !== editing).map((r) => r.display))].map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      )}

      {openedRow && (
        <StorePurchases
          key={opened}
          row={openedRow}
          question={openedRow.chosen ? undefined : openedRow.maybe}
          stores={stores}
          onAnswer={(frequency) => {
            change(openedRow, { frequency })
            setOpened(null)
          }}
          onClose={() => setOpened(null)}
        />
      )}
    </div>
  )
}

const storeCount = (n: number) => (n === 1 ? tr('בית עסק אחד') : trf('{n} בתי עסק', { n }))

function Pager({
  page,
  last,
  total,
  onPage,
}: {
  page: number
  last: number
  total: number
  onPage: (page: number) => void
}) {
  return (
    <div className="pager">
      <button className="btn ghost sm" disabled={page === 0} onClick={() => onPage(page - 1)}>
        {tr('לעמוד הקודם')}
      </button>
      <span className="num dim">
        {trf('{from} עד {to} מתוך {n}', { from: page * PAGE + 1, to: Math.min((page + 1) * PAGE, total), n: total })}
      </span>
      <button className="btn ghost sm" disabled={page === last} onClick={() => onPage(page + 1)}>
        {tr('לעמוד הבא')}
      </button>
    </div>
  )
}

/** הקניות של בית עסק אחד. כשהוא אולי קבוע, החיובים שנראים כך מופיעים ראשונים */
function StorePurchases({
  row,
  question,
  stores,
  onAnswer,
  onClose,
}: {
  row: MerchantRow
  question?: MaybeRecurring
  stores: StoreTools
  onAnswer: (frequency: Frequency) => void
  onClose: () => void
}) {
  const suspects = new Set(question?.charges.map((t) => t.id))
  const others = row.purchases.filter((t) => !suspects.has(t.id))
  const why = question ? maybeText(question) : row.recurring && dotted(basisText(row.recurring), periodText(row.recurring))
  return (
    <Modal
      wide
      title={row.display}
      subtitle={why ?? namesText(row.payee)}
      onClose={onClose}
      footer={
        question && !stores.readOnly ? (
          <>
            <button className="btn ghost" onClick={() => onAnswer('oneoff')}>
              {tr('לא קבוע')}
            </button>
            <button className="btn" onClick={() => onAnswer(question.frequency)}>
              {trf('כן, {freq}', { freq: frequencyInText(question.frequency) })}
            </button>
          </>
        ) : undefined
      }
    >
      <div className="idea-facts">
        <div>
          <span>{tr('סך הכל')}</span>
          <b>{ils(row.total)}</b>
        </div>
        <div>
          <span>{tr('בממוצע לעסקה')}</span>
          <b>{ils(row.total / row.purchases.length)}</b>
        </div>
        <div>
          <span>{tr('מספר חודשים')}</span>
          <b>{row.months}</b>
        </div>
      </div>
      {row.payee && (
        <StoreNames payee={row.payee} stores={stores}>
          {!question && tr('העסקאות')}
        </StoreNames>
      )}
      {question && suspects.size < row.purchases.length && <h3 className="evidence-head">{tr('מה שנראה קבוע')}</h3>}
      {question && <Evidence rows={question.charges} asBilled />}
      {question && others.length > 0 && <h3 className="evidence-head">{tr('שאר העסקאות')}</h3>}
      {others.length > 0 && <Evidence rows={others} asBilled />}
    </Modal>
  )
}
