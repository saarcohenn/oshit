import express from 'express'
import { db, uid } from './db.js'
import { agentBudget, agentsConfigured, householdExists, parseUsage, requireAgentService, type AgentUsage } from './agents.js'
import { buildPlanContext, buildSpendingContext } from './agentContext.js'
import { sharesPlan } from './agentDefs.js'
import { broadcastOsh } from './events.js'
import { readState, readVersion } from './state.js'

/**
 * השיחה עם Osh.
 *
 * האפליקציה לא פונה למודל: היא שומרת את ההודעה, ושירות הסוכנים — היחיד שמחזיק
 * את המפתח — אוסף אותה, עונה, ומחזיר לכאן. לשירות אין פורט פתוח, ולכן הוא מחכה
 * על בקשה פתוחה (next) ומקבל את ההודעה ברגע שנכתבה, ולא אחרי סבב של 20 שניות.
 *
 * Osh לא משנה כלום. מה שהוא מציע לעדכן נשמר כאן כהצעה ומוצג ככפתור, ורק לחיצה
 * של אדם מכניסה אותו לנתונים — דרך אותה שמירה של כל עריכה אחרת במסך.
 */

/** chat — הודעה בשיחה. savings — בקשה להצעות חיסכון חדשות */
export type OshKind = 'chat' | 'savings'
export type OshStatus = 'waiting' | 'working' | 'done' | 'error'

export const MAX_PROMPT = 2000
const MAX_REPLY = 6000
const MAX_PROPOSALS = 5
const MAX_IDEAS = 6
/** כמה תורות אחורה נשלחים למודל. מעבר לזה מה שחשוב אמור להיות בהקשר השמור */
const HISTORY_TURNS = 12
/** תור שנאסף ולא נענה: השירות נפל באמצע. לא מנסים שוב לבד, כי ייתכן שכבר חויב */
const STALE_MS = 4 * 60_000
const MAX_WAIT_SECONDS = 25

type Row = Record<string, any>

/* ---------------- מה שחוזר מהמודל ---------------- */

const FREQUENCIES = ['oneoff', 'monthly', 'bimonthly', 'quarterly', 'semiannual', 'yearly']
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const monthOrNull = (value: unknown) => (typeof value === 'string' && MONTH.test(value) ? value : null)
const money = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : Number.NaN
  return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? Math.round(n * 100) / 100 : null
}

type Proposal = Record<string, unknown> & { type: string; status: 'open' | 'applied' | 'dismissed' }

/** הצעה אחת, או null כשחסר בה משהו שבלעדיו אין מה לאשר */
function cleanProposal(raw: unknown): Proposal | null {
  const p = (raw ?? {}) as Row
  const status = 'open' as const
  switch (p.type) {
    case 'context_note': {
      const text = clip(p.text, 500)
      if (!text) return null
      return {
        type: 'context_note',
        status,
        text,
        effect: p.effect === 'one_time' ? 'one_time' : 'info',
        category: clip(p.category, 80) || null,
        merchant: clip(p.merchant, 120) || null,
        fromMonth: monthOrNull(p.fromMonth),
        toMonth: monthOrNull(p.toMonth),
        amount: money(p.amount),
      }
    }
    case 'merchant_frequency': {
      const merchant = clip(p.merchant, 120)
      const frequency = String(p.frequency ?? '').toLowerCase()
      return merchant && FREQUENCIES.includes(frequency) ? { type: 'merchant_frequency', status, merchant, frequency } : null
    }
    case 'goal': {
      const name = clip(p.name, 80)
      const amount = money(p.amount)
      return name && amount ? { type: 'goal', status, name, amount, emoji: clip(p.emoji, 8) || '🎯', month: monthOrNull(p.month) } : null
    }
    case 'planned_change': {
      const name = clip(p.name, 80)
      const currentMonthly = money(p.currentMonthly)
      const futureMonthly = money(p.futureMonthly)
      const fromMonth = monthOrNull(p.fromMonth)
      return name && fromMonth && currentMonthly != null && futureMonthly != null
        ? { type: 'planned_change', status, name, currentMonthly, futureMonthly, fromMonth }
        : null
    }
    case 'income': {
      const name = clip(p.name, 80)
      const amount = money(p.amount)
      const month = monthOrNull(p.month)
      const kind = p.kind === 'oneoff' ? 'oneoff' : 'recurring'
      // הכנסה חד-פעמית בלי חודש אינה נספרת באף חודש — אין מה לאשר
      return name && amount && (kind === 'recurring' || month) ? { type: 'income', status, name, amount, kind, month } : null
    }
    case 'budget': {
      const category = clip(p.category, 80)
      const amount = money(p.amount)
      return category && amount ? { type: 'budget', status, category, amount } : null
    }
    default:
      return null
  }
}

function cleanIdea(raw: unknown) {
  const i = (raw ?? {}) as Row
  const title = clip(i.title, 120)
  const detail = clip(i.detail, 500)
  if (!title || !detail) return null
  const percent = typeof i.percent === 'number' && i.percent > 0 && i.percent <= 100 ? Math.round(i.percent) : null
  return { title, detail, category: clip(i.category, 80) || null, percent }
}

const compact = <T>(list: unknown, clean: (raw: unknown) => T | null, max: number): T[] =>
  (Array.isArray(list) ? list : []).map(clean).filter((x): x is T => x !== null).slice(0, max)

/* ---------------- קריאה ---------------- */

function parseData(raw: unknown): Row | null {
  if (typeof raw !== 'string' || !raw) return null
  try {
    return JSON.parse(raw) as Row
  } catch {
    return null
  }
}

function publicTurn(row: Row) {
  return {
    id: row.id as string,
    kind: row.kind as OshKind,
    lang: row.lang as string,
    prompt: row.prompt as string,
    status: row.status as OshStatus,
    reply: (row.reply ?? null) as string | null,
    data: parseData(row.data),
    error: (row.error ?? null) as string | null,
    createdAt: row.created_at as string,
    finishedAt: (row.finished_at ?? null) as string | null,
    costUsd: (row.cost_usd ?? null) as number | null,
    model: (row.model ?? null) as string | null,
  }
}

const getTurn = (householdId: string, id: string) =>
  db.prepare('SELECT * FROM osh_turns WHERE household_id = ? AND id = ?').get(householdId, id) as Row | undefined

const announce = (householdId: string, id: string) => {
  const row = getTurn(householdId, id)
  if (row && !row.cleared_at) broadcastOsh(householdId, publicTurn(row))
}

/** מתי השירות חיכה להודעה לאחרונה. שירות מגרסה ישנה לא מכיר את הנתיב ולא יופיע כאן */
const seenAt = new Map<string, string>()

export function oshSnapshot(householdId: string) {
  expireStale(householdId)
  const turns = db
    .prepare(
      `SELECT * FROM osh_turns WHERE household_id = ? AND kind = 'chat' AND cleared_at IS NULL
       ORDER BY created_at DESC, rowid DESC LIMIT 60`,
    )
    .all(householdId) as Row[]
  const savings = (extra: string) =>
    db
      .prepare(
        `SELECT * FROM osh_turns WHERE household_id = ? AND kind = 'savings' AND cleared_at IS NULL ${extra}
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(householdId) as Row | undefined
  const latest = savings('')
  const done = savings(`AND status = 'done'`)
  const { budgetUsd, spentUsd } = agentBudget(householdId)
  return {
    configured: agentsConfigured(),
    seenAt: seenAt.get(householdId) ?? null,
    sharePlan: sharesPlan(householdId),
    budget: { budgetUsd, spentUsd },
    turns: turns.reverse().map(publicTurn),
    // הבקשה האחרונה, ומה שהוצע בפעם האחרונה שהצליחה — כדי שהמסך לא יתרוקן בזמן ההמתנה
    savings: { latest: latest ? publicTurn(latest) : null, done: done ? publicTurn(done) : null },
  }
}

/* ---------------- כתיבה ---------------- */

const waiters = new Map<string, Set<() => void>>()

const overBudget = (householdId: string) => {
  const { budgetUsd, spentUsd } = agentBudget(householdId)
  return budgetUsd != null && spentUsd >= budgetUsd
}

export const ERRORS = {
  notConfigured: 'שירות הסוכנים לא מוגדר בשרת הזה',
  overBudget: 'התקציב החודשי של הסוכנים נוצל. אפשר להגדיל אותו במסך הסוכנים',
  busy: 'Osh עוד עונה על ההודעה הקודמת',
  empty: 'ההודעה ריקה',
  tooLong: 'ההודעה ארוכה מדי',
  stale: 'לא הגיעה תשובה. אפשר לשלוח שוב',
} as const

export type AskResult = { ok: true; turn: ReturnType<typeof publicTurn> } | { ok: false; status: number; error: string }

export function askOsh(
  householdId: string,
  userId: string,
  input: { kind: OshKind; text: string; lang: 'he' | 'en' },
): AskResult {
  if (!agentsConfigured()) return { ok: false, status: 503, error: ERRORS.notConfigured }
  const text = input.text.trim()
  if (input.kind === 'chat' && !text) return { ok: false, status: 400, error: ERRORS.empty }
  if (text.length > MAX_PROMPT) return { ok: false, status: 400, error: ERRORS.tooLong }
  if (overBudget(householdId)) return { ok: false, status: 400, error: ERRORS.overBudget }

  expireStale(householdId)
  const open = db
    .prepare(`SELECT id FROM osh_turns WHERE household_id = ? AND kind = ? AND status IN ('waiting', 'working') AND cleared_at IS NULL`)
    .get(householdId, input.kind)
  // 429 ולא 409, ששמור במשקי בית להתנגשות גרסאות
  if (open) return { ok: false, status: 429, error: ERRORS.busy }

  const id = uid('osh_')
  db.prepare(
    `INSERT INTO osh_turns (id, household_id, kind, lang, prompt, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, householdId, input.kind, input.lang, text, userId, new Date().toISOString())
  announce(householdId, id)
  for (const wake of [...(waiters.get(householdId) ?? [])]) wake()
  return { ok: true, turn: publicTurn(getTurn(householdId, id)!) }
}

/** ביטול הודעה שהשירות עוד לא אסף. אחרי האיסוף היא כבר אצל המודל */
export function cancelTurn(householdId: string, id: string): boolean {
  return db.prepare(`DELETE FROM osh_turns WHERE household_id = ? AND id = ? AND status = 'waiting'`).run(householdId, id).changes > 0
}

/**
 * מחיקת השיחה. הטקסט נמחק באמת ולא רק מוסתר; נשארת השורה עם העלות, אחרת מחיקה
 * הייתה "מחזירה" כסף שכבר הוצא מהתקציב.
 */
export function clearChat(householdId: string) {
  db.prepare(`DELETE FROM osh_turns WHERE household_id = ? AND kind = 'chat' AND status = 'waiting'`).run(householdId)
  db.prepare(
    `UPDATE osh_turns SET prompt = '', reply = NULL, data = NULL, error = NULL, cleared_at = ?
     WHERE household_id = ? AND kind = 'chat' AND cleared_at IS NULL`,
  ).run(new Date().toISOString(), householdId)
}

/** מה נעשה עם הצעה: אושרה או נדחתה. העדכון עצמו כבר נשמר במצב של משק הבית */
export function resolveProposal(householdId: string, id: string, index: number, status: unknown): boolean {
  const row = getTurn(householdId, id)
  const data = parseData(row?.data)
  const proposal = (data?.proposals as Proposal[] | undefined)?.[index]
  if (!proposal || (status !== 'applied' && status !== 'dismissed' && status !== 'open')) return false
  proposal.status = status
  db.prepare('UPDATE osh_turns SET data = ? WHERE household_id = ? AND id = ?').run(JSON.stringify(data), householdId, id)
  announce(householdId, id)
  return true
}

function expireStale(householdId: string) {
  const cutoff = new Date(Date.now() - STALE_MS).toISOString()
  const stale = db
    .prepare(`SELECT id FROM osh_turns WHERE household_id = ? AND status = 'working' AND claimed_at < ?`)
    .all(householdId, cutoff) as Array<{ id: string }>
  for (const { id } of stale) fail(householdId, id, ERRORS.stale)
}

function fail(householdId: string, id: string, error: string) {
  db.prepare(`UPDATE osh_turns SET status = 'error', error = ?, finished_at = ? WHERE household_id = ? AND id = ?`).run(
    error,
    new Date().toISOString(),
    householdId,
    id,
  )
  announce(householdId, id)
}

/* ---------------- מול שירות הסוכנים ---------------- */

/** ההודעה הבאה, אחרי שסומנה כנאספת. התקציב נבדק כאן שוב: זה הרגע שלפני החיוב */
function claimNext(householdId: string): Row | null {
  expireStale(householdId)
  for (;;) {
    const row = db
      .prepare(`SELECT * FROM osh_turns WHERE household_id = ? AND status = 'waiting' ORDER BY created_at, rowid LIMIT 1`)
      .get(householdId) as Row | undefined
    if (!row) return null
    if (overBudget(householdId)) {
      fail(householdId, row.id, ERRORS.overBudget)
      continue
    }
    db.prepare(`UPDATE osh_turns SET status = 'working', claimed_at = ? WHERE id = ?`).run(new Date().toISOString(), row.id)
    announce(householdId, row.id)
    return row
  }
}

const STATUS_WORD = { open: 'ממתינה', applied: 'אושרה', dismissed: 'נדחתה' }

/** מה ש-Osh אמר, כולל מה נעשה עם ההצעות שלו — כדי שלא יציע שוב את מה שכבר אושר */
function assistantText(row: Row): string {
  const proposals = (parseData(row.data)?.proposals ?? []) as Proposal[]
  if (!proposals.length) return row.reply
  const list = proposals.map((p) => `${p.type}: ${String(p.text ?? p.name ?? p.merchant ?? p.category)} (${STATUS_WORD[p.status]})`)
  return `${row.reply}\n\n[הצעות שצורפו — ${list.join('; ')}]`
}

/** כל מה שהשירות שולח למודל בשביל התור הזה. רשימת העסקאות לא נמצאת כאן */
export function turnPayload(householdId: string, turn: Row) {
  const state = readState(householdId)
  const previous = db
    .prepare(
      `SELECT * FROM osh_turns WHERE household_id = ? AND kind = ? AND status = 'done' AND cleared_at IS NULL
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(householdId, turn.kind, turn.kind === 'chat' ? HISTORY_TURNS : 3) as Row[]
  return {
    turn: { id: turn.id, kind: turn.kind, lang: turn.lang, prompt: turn.prompt },
    history:
      turn.kind === 'chat'
        ? previous.reverse().flatMap((row) => [
            { role: 'user', text: row.prompt },
            { role: 'assistant', text: assistantText(row) },
          ])
        : [],
    /** מה כבר הוצע בפעמים הקודמות, כדי ש"הצעות חדשות" יהיו באמת חדשות */
    suggested: turn.kind === 'savings' ? previous.flatMap((row) => ((parseData(row.data)?.ideas ?? []) as Row[]).map((i) => i.title)) : [],
    categories: (state.categories as Row[]).map((c) => ({ name: c.name, necessity: c.necessity })),
    context: buildSpendingContext(state, readVersion(householdId)),
    plan: sharesPlan(householdId) ? buildPlanContext(state) : null,
  }
}

export function finishTurn(householdId: string, id: string, body: Row): { ok: true } | { ok: false; status: number; error: string } {
  const row = getTurn(householdId, id)
  // תשובה שאיחרה אחרי שהתור כבר סומן ככישלון עדיין מתקבלת: הכסף עליה הוצא
  const late = row?.status === 'error' && row.claimed_at && row.cost_usd == null
  if (!row || (row.status !== 'working' && !late)) return { ok: false, status: 404, error: 'ההודעה לא נמצאה' }

  let usage: AgentUsage | undefined
  if (body.usage != null) {
    const parsed = parseUsage(body.usage)
    if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
    usage = parsed.usage
  }
  const reply = clip(body.reply, MAX_REPLY)
  const failed = body.status === 'error' || (row.kind === 'chat' && !reply)
  const data =
    row.kind === 'chat'
      ? { proposals: compact(body.proposals, cleanProposal, MAX_PROPOSALS), missing: clip(body.missing, 500) || null }
      : { ideas: compact(body.ideas, cleanIdea, MAX_IDEAS) }

  // השיחה נמחקה בזמן שהתשובה הייתה בדרך: נרשמת העלות, בלי הטקסט
  const cleared = !!row.cleared_at
  db.prepare(
    `UPDATE osh_turns SET status = ?, reply = ?, data = ?, error = ?, finished_at = ?,
       model = ?, input_tokens = ?, output_tokens = ?, cost_usd = ?
     WHERE household_id = ? AND id = ?`,
  ).run(
    failed ? 'error' : 'done',
    cleared || failed ? null : reply,
    cleared || failed ? null : JSON.stringify(data),
    failed && !cleared ? clip(body.error, 500) || ERRORS.stale : null,
    new Date().toISOString(),
    usage?.model ?? null,
    usage?.input ?? null,
    usage?.output ?? null,
    usage?.costUsd ?? null,
    householdId,
    id,
  )
  announce(householdId, id)
  return { ok: true }
}

/** מחכה להודעה חדשה, עד שעובר הזמן או שהשירות מתנתק */
function waitForTurn(householdId: string, ms: number, onClose: (cancel: () => void) => void): Promise<void> {
  return new Promise((resolve) => {
    const set = waiters.get(householdId) ?? new Set<() => void>()
    const finish = () => {
      clearTimeout(timer)
      set.delete(finish)
      if (!set.size) waiters.delete(householdId)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    set.add(finish)
    waiters.set(householdId, set)
    onClose(finish)
  })
}

/** ‎/api/agents/osh — לשירות הסוכנים בלבד, עם אותו טוקן */
export function oshServiceRouter() {
  const router = express.Router()
  router.use(requireAgentService)

  router.get('/next', async (req, res) => {
    const household = String(req.query.household ?? '')
    if (!householdExists(household)) return res.status(404).json({ error: 'משק הבית לא נמצא' })
    const seconds = Math.min(Math.max(Number(req.query.wait) || 0, 0), MAX_WAIT_SECONDS)
    let gone = false
    req.on('close', () => {
      gone = true
    })

    seenAt.set(household, new Date().toISOString())
    let turn = claimNext(household)
    if (!turn && seconds) {
      await waitForTurn(household, seconds * 1000, (cancel) => req.on('close', cancel))
      // השירות התנתק: הודעה שתיאסף עכשיו לא תגיע לאף אחד
      if (gone) return
      seenAt.set(household, new Date().toISOString())
      turn = claimNext(household)
    }
    if (!turn) return res.status(204).end()
    res.json(turnPayload(household, turn))
  })

  router.post('/:turn', (req, res) => {
    const household = String(req.body?.household ?? '')
    if (!householdExists(household)) return res.status(404).json({ error: 'משק הבית לא נמצא' })
    const result = finishTurn(household, String(req.params.turn), req.body ?? {})
    if (!result.ok) return res.status(result.status).json({ error: result.error })
    res.status(204).end()
  })

  return router
}
