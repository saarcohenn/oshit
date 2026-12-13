import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { agentBudget, setAgentBudget } from './agents.js'
import { app } from './app.js'
import { createSession } from './auth.js'
import { db } from './db.js'
import { writeState } from './state.js'
import { createUser } from './users.js'

/*
 * השיחה עם Osh דרך HTTP אמיתי: הצד של הדפדפן עם עוגייה, והצד של שירות הסוכנים
 * עם טוקן. אף בדיקה לא פונה ל-Anthropic — "התשובות" כאן מומצאות.
 */

const TOKEN = 'test-agents-token'
const USAGE = { input: 1200, output: 300, costUsd: 0.03, model: 'claude-opus-5-5' }

let server: Server
let base = ''
const users: string[] = []
let hh = ''
let owner = ''
let editor = ''
let viewer = ''

async function session(name: string) {
  const id = await createUser(`${name}-${Math.random().toString(36).slice(2, 10)}@example.test`, name, 'synthetic-pass-1')
  users.push(id)
  return { id, token: createSession(id) }
}

async function call(cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}/api/households/${hh}/osh${path}`, {
    method,
    headers: { Cookie: `oshit_session=${cookie}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

async function service(method: string, path: string, body?: unknown, token = TOKEN) {
  const res = await fetch(`${base}/api/agents/osh${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

const next = (wait = 0) => service('GET', `/next?household=${hh}&wait=${wait}`)
const answer = (id: string, body: Record<string, unknown>) =>
  service('POST', `/${id}`, { household: hh, status: 'done', usage: USAGE, ...body })
const say = (text: string) => call(owner, 'POST', '/turns', { kind: 'chat', text, lang: 'he' })

beforeAll(async () => {
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', () => resolve()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const people = { owner: await session('בעלים'), editor: await session('עורכת'), viewer: await session('צופה') }
  hh = `h_osh_${Math.random().toString(36).slice(2, 8)}`
  db.prepare(`INSERT INTO households (id, name) VALUES (?, 'בית לשיחה')`).run(hh)
  for (const [role, who] of Object.entries(people)) {
    db.prepare('INSERT INTO household_members (household_id, user_id, role) VALUES (?, ?, ?)').run(hh, who.id, role)
  }
  owner = people.owner.token
  editor = people.editor.token
  viewer = people.viewer.token
})

beforeEach(() => {
  process.env.AGENTS_TOKEN = TOKEN
})

afterEach(() => {
  delete process.env.AGENTS_TOKEN
  db.prepare('DELETE FROM osh_turns WHERE household_id = ?').run(hh)
  db.prepare('DELETE FROM agent_settings WHERE household_id = ?').run(hh)
  db.prepare('DELETE FROM agent_runs WHERE household_id = ?').run(hh)
})

afterAll(async () => {
  db.prepare('DELETE FROM households WHERE id = ?').run(hh)
  for (const id of users) db.prepare('DELETE FROM users WHERE id = ?').run(id)
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('הודעה ותשובה', () => {
  it('הודעה נאספת, נענית ומופיעה בשיחה', async () => {
    const sent = await say('החודש אנחנו משפצים את הסלון')
    expect(sent.status).toBe(202)
    expect(sent.body).toMatchObject({ kind: 'chat', status: 'waiting', prompt: 'החודש אנחנו משפצים את הסלון' })

    const job = await next()
    expect(job.status).toBe(200)
    expect(job.body.turn).toMatchObject({ id: sent.body.id, kind: 'chat', lang: 'he' })
    expect((await call(viewer, 'GET', '')).body.turns[0].status).toBe('working')

    expect((await answer(sent.body.id, { reply: 'רשמתי לי. להוסיף הערה?', missing: 'כמה זה יעלה' })).status).toBe(204)
    const snapshot = (await call(viewer, 'GET', '')).body
    expect(snapshot.turns).toHaveLength(1)
    expect(snapshot.turns[0]).toMatchObject({ status: 'done', reply: 'רשמתי לי. להוסיף הערה?', costUsd: 0.03, data: { proposals: [], missing: 'כמה זה יעלה' } })
  })

  it('השירות שמחכה מקבל את ההודעה ברגע שנכתבה', async () => {
    const waiting = next(20)
    await new Promise((r) => setTimeout(r, 150))
    const started = Date.now()
    await say('שלום')
    expect((await waiting).body.turn.prompt).toBe('שלום')
    expect(Date.now() - started).toBeLessThan(3000)
  })

  it('בלי הודעה חדשה מוחזר 204', async () => {
    expect((await next()).status).toBe(204)
  })

  it('הודעה אחת בכל פעם, ולא 409 ששמור להתנגשות גרסאות', async () => {
    await say('ראשונה')
    expect((await say('שנייה')).status).toBe(429)
    // בקשה להצעות חיסכון היא תור נפרד
    expect((await call(owner, 'POST', '/turns', { kind: 'savings', lang: 'he' })).status).toBe(202)
  })

  it('הודעה ריקה או ארוכה מדי נדחית', async () => {
    expect((await say('   ')).status).toBe(400)
    expect((await say('א'.repeat(2001))).status).toBe(400)
  })

  it('השיחה עד כה נשלחת עם ההודעה הבאה, כולל מה נעשה עם ההצעות', async () => {
    const first = await say('קנינו ספה')
    await next()
    await answer(first.body.id, {
      reply: 'להוסיף הערה?',
      proposals: [{ type: 'context_note', text: 'ספה חדשה', effect: 'one_time', fromMonth: '2026-12' }],
    })
    await call(editor, 'PUT', `/turns/${first.body.id}/proposals/0`, { status: 'applied' })
    await say('ומה עכשיו?')
    const { history } = (await next()).body
    expect(history).toHaveLength(2)
    expect(history[0]).toEqual({ role: 'user', text: 'קנינו ספה' })
    expect(history[1].role).toBe('assistant')
    expect(history[1].text).toContain('ספה חדשה (אושרה)')
  })

  it('תור שנאסף ולא נענה הופך לכישלון, ותשובה שאיחרה עדיין מתקבלת', async () => {
    const sent = await say('שלום')
    await next()
    db.prepare('UPDATE osh_turns SET claimed_at = ? WHERE id = ?').run(new Date(Date.now() - 10 * 60_000).toISOString(), sent.body.id)
    expect((await call(owner, 'GET', '')).body.turns[0].status).toBe('error')
    // לא נאסף שוב לבד — ייתכן שכבר חויב
    expect((await next()).status).toBe(204)
    expect((await answer(sent.body.id, { reply: 'הנה' })).status).toBe(204)
    expect((await call(owner, 'GET', '')).body.turns[0]).toMatchObject({ status: 'done', reply: 'הנה', error: null })
    // אבל לא פעמיים
    expect((await answer(sent.body.id, { reply: 'שוב' })).status).toBe(404)
  })

  it('תשובה ריקה היא כישלון, והעלות שלה נרשמת', async () => {
    const sent = await say('שלום')
    await next()
    await answer(sent.body.id, { reply: '' })
    expect((await call(owner, 'GET', '')).body.turns[0].status).toBe('error')
    expect(agentBudget(hh).spentUsd).toBe(0.03)
  })
})

describe('הצעות', () => {
  async function propose(proposals: unknown[]) {
    const sent = await say('שלום')
    await next()
    await answer(sent.body.id, { reply: 'בסדר', proposals })
    const turn = (await call(owner, 'GET', '')).body.turns[0]
    db.prepare('DELETE FROM osh_turns WHERE household_id = ?').run(hh)
    return turn.data.proposals
  }

  it('כל סוג נשמר עם מה שצריך כדי לאשר אותו', async () => {
    const kept = await propose([
      { type: 'context_note', text: 'שיפוץ', effect: 'one_time', fromMonth: '2026-12', toMonth: '2027-01', amount: 9000, category: 'בית' },
      { type: 'merchant_frequency', merchant: 'בורגר הפינה', frequency: 'oneoff' },
      { type: 'goal', name: 'ספה', amount: 6000, month: '2027-02' },
      { type: 'planned_change', name: 'גן', currentMonthly: 3000, futureMonthly: 0, fromMonth: '2027-09' },
      { type: 'income', name: 'החזר מס', amount: 1200, kind: 'oneoff', month: '2027-01' },
    ])
    expect(kept.map((p: { type: string }) => p.type)).toEqual(['context_note', 'merchant_frequency', 'goal', 'planned_change', 'income'])
    expect(kept.every((p: { status: string }) => p.status === 'open')).toBe(true)
    expect(kept[0]).toMatchObject({ effect: 'one_time', amount: 9000, category: 'בית', merchant: null })
    expect(kept[2]).toMatchObject({ emoji: '🎯', month: '2027-02' })
  })

  it('הצעה שחסר בה משהו, או מסוג שלא קיים, נזרקת', async () => {
    const kept = await propose([
      { type: 'transfer_money', amount: 500 },
      { type: 'context_note', text: '  ' },
      { type: 'goal', name: 'בלי סכום' },
      { type: 'planned_change', name: 'בלי חודש', currentMonthly: 1, futureMonthly: 2, fromMonth: 'מחר' },
      { type: 'income', name: 'חד-פעמי בלי חודש', amount: 100, kind: 'oneoff' },
      { type: 'budget', category: 'מסעדות', amount: -5 },
    ])
    expect(kept).toEqual([])
  })

  it('חודש לא תקין נשמט מההערה, וההערה נשארת', async () => {
    const [note] = await propose([{ type: 'context_note', text: 'חופשה', effect: 'משהו', fromMonth: '2026-13', amount: 'המון' }])
    expect(note).toMatchObject({ text: 'חופשה', effect: 'info', fromMonth: null, amount: null })
  })
})

describe('הצעות חיסכון', () => {
  it('הבקשה כוללת את מה שכבר הוצע, והמסך שומר את ההצעות הקודמות בזמן ההמתנה', async () => {
    const ask = () => call(owner, 'POST', '/turns', { kind: 'savings', lang: 'he' })
    const first = await ask()
    expect((await next()).body.suggested).toEqual([])
    await answer(first.body.id, { ideas: [{ title: 'קפה מהבית', detail: 'פעמיים בשבוע', category: 'קפה', percent: 30 }, { title: 'בלי פירוט' }] })
    const done = (await call(viewer, 'GET', '')).body
    expect(done.savings.done.data.ideas).toEqual([{ title: 'קפה מהבית', detail: 'פעמיים בשבוע', category: 'קפה', percent: 30 }])
    expect(done.turns).toEqual([])

    await ask()
    const job = (await next()).body
    expect(job.suggested).toEqual(['קפה מהבית'])
    expect(job.history).toEqual([])
    const during = (await call(viewer, 'GET', '')).body.savings
    expect(during.latest.status).toBe('working')
    expect(during.done.data.ideas).toHaveLength(1)
  })
})

describe('מי רשאי', () => {
  it('לשאול ולמחוק — הבעלים; לאשר הצעה — מי שעורך; לקרוא — כולם', async () => {
    for (const who of [editor, viewer]) {
      expect((await call(who, 'POST', '/turns', { kind: 'chat', text: 'שלום' })).status).toBe(403)
      expect((await call(who, 'DELETE', '/turns')).status).toBe(403)
      expect((await call(who, 'PUT', '/share', { plan: true })).status).toBe(403)
      expect((await call(who, 'GET', '')).status).toBe(200)
    }
    const sent = await say('שלום')
    await next()
    await answer(sent.body.id, { reply: 'כן', proposals: [{ type: 'budget', category: 'מסעדות', amount: 800 }] })
    expect((await call(viewer, 'PUT', `/turns/${sent.body.id}/proposals/0`, { status: 'applied' })).status).toBe(403)
    expect((await call(editor, 'PUT', `/turns/${sent.body.id}/proposals/0`, { status: 'applied' })).status).toBe(204)
    expect((await call(editor, 'PUT', `/turns/${sent.body.id}/proposals/7`, { status: 'applied' })).status).toBe(404)
  })

  it('נתיבי השירות נעולים בטוקן, ובלי סוכנים מוגדרים הם לא קיימים', async () => {
    expect((await service('GET', `/next?household=${hh}`, undefined, 'wrong')).status).toBe(401)
    delete process.env.AGENTS_TOKEN
    expect((await service('GET', `/next?household=${hh}`)).status).toBe(404)
    expect((await say('שלום')).status).toBe(503)
  })

  it('תשובה לא יכולה להיכתב על הודעה של משק בית אחר', async () => {
    const sent = await say('שלום')
    await next()
    db.prepare(`INSERT OR IGNORE INTO households (id, name) VALUES ('h_osh_other', 'אחר')`).run()
    expect((await service('POST', `/${sent.body.id}`, { household: 'h_osh_other', status: 'done', reply: 'לא שלי' })).status).toBe(404)
    db.prepare(`DELETE FROM households WHERE id = 'h_osh_other'`).run()
  })
})

describe('כסף', () => {
  it('השיחה נספרת בתקציב הסוכנים ונעצרת כשהוא נגמר', async () => {
    setAgentBudget(hh, 0.02)
    const sent = await say('שלום')
    await next()
    await answer(sent.body.id, { reply: 'כן' })
    const budget = agentBudget(hh)
    expect(budget.spentUsd).toBe(0.03)
    expect(budget.byAgent).toEqual([{ agent: 'osh:chat', usd: 0.03, runs: 1 }])
    expect((await say('עוד משהו')).status).toBe(400)
  })

  it('תקציב שנגמר בין השליחה לאיסוף עוצר את ההודעה לפני המודל', async () => {
    const sent = await say('שלום')
    setAgentBudget(hh, 0)
    expect((await next()).status).toBe(204)
    expect((await call(owner, 'GET', '')).body.turns.find((t: { id: string }) => t.id === sent.body.id).status).toBe('error')
  })

  it('מחיקת השיחה מוחקת את הטקסט ומשאירה את העלות', async () => {
    const sent = await say('משהו פרטי')
    await next()
    await answer(sent.body.id, { reply: 'תשובה פרטית' })
    expect((await call(owner, 'DELETE', '/turns')).status).toBe(204)
    expect((await call(owner, 'GET', '')).body.turns).toEqual([])
    expect(JSON.stringify(db.prepare('SELECT * FROM osh_turns WHERE household_id = ?').all(hh))).not.toContain('פרטי')
    expect(agentBudget(hh).spentUsd).toBe(0.03)
    // ומה שנמחק לא נשלח בהודעה הבאה
    await say('חדש')
    expect((await next()).body.history).toEqual([])
  })

  it('תשובה שמגיעה אחרי המחיקה לא מחזירה את השיחה', async () => {
    const sent = await say('משהו פרטי')
    await next()
    await call(owner, 'DELETE', '/turns')
    expect((await answer(sent.body.id, { reply: 'תשובה פרטית' })).status).toBe(204)
    expect((await call(owner, 'GET', '')).body.turns).toEqual([])
    expect(JSON.stringify(db.prepare('SELECT * FROM osh_turns WHERE household_id = ?').all(hh))).not.toContain('פרטית')
    expect(agentBudget(hh).spentUsd).toBe(0.03)
  })
})

describe('מה נשלח', () => {
  const seed = () =>
    writeState(hh, {
      categories: [{ id: 'food', name: 'מזון', emoji: '🛒', color: '#1baf7a', necessity: 'essential', keywords: [], sortOrder: 0 }],
      transactions: [
        { id: 'tx_secret_1', card: 'ויזה 9687', merchant: 'חנות שקטה', merchantKey: 'quietshop', date: '2026-11-05', chargeDate: '2026-11-10', amount: 40, originalAmount: 40, originalCurrency: 'ILS', country: 'ישראל', sector: '', source: 'visacal', sourceFile: 'x', dedupeKey: 'x', kind: 'regular', category: 'food', necessity: 'essential' },
      ],
      goals: [{ id: 'g_1', name: 'ספה חדשה', emoji: '🛋️', targetAmount: 6000, paidManual: 500, linkedCategory: undefined, done: false }],
      incomes: [{ id: 'i_1', name: 'משכורת', owner: 'דנה', amount: 15000, kind: 'recurring' }],
    })

  it('רשימת העסקאות לא יוצאת, ויעדים והכנסות רק אחרי שהבעלים הדליק', async () => {
    seed()
    await say('שלום')
    const before = (await next()).body
    const text = JSON.stringify(before)
    expect(text).not.toContain('חנות שקטה')
    expect(text).not.toContain('tx_secret')
    expect(text).not.toContain('quietshop')
    expect(before.plan).toBeNull()
    expect(text).not.toContain('ספה חדשה')
    // והסוכנים רואים בדיוק את אותו הדבר
    const forAgents = async () => (await fetch(`${base}/api/agents/context?household=${hh}`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json()
    expect(((await forAgents()) as { plan: unknown }).plan).toBeNull()
    expect(before.categories).toEqual([{ name: 'מזון', necessity: 'essential' }])
    db.prepare('DELETE FROM osh_turns WHERE household_id = ?').run(hh)

    expect((await call(owner, 'PUT', '/share', { plan: true })).body.sharePlan).toBe(true)
    await say('שלום')
    const after = (await next()).body
    expect(after.plan.goals).toEqual([{ name: 'ספה חדשה', target: 6000, paid: 500, due: null }])
    expect(after.plan.incomes).toEqual([{ name: 'משכורת', amount: 15000, kind: 'recurring', month: null }])
    expect(((await forAgents()) as { plan: unknown }).plan).toEqual(after.plan)
    // שם בן הבית לא יוצא גם אז
    expect(JSON.stringify(after)).not.toContain('דנה')
  })
})
