import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { app } from './app.js'
import { createSession } from './auth.js'
import { db } from './db.js'
import { listHouseholds } from './households.js'
import { createUser } from './users.js'

/*
 * שמירה שנכתבה, והתשובה עליה אבדה בדרך. המכשיר לא יודע שהיא הצליחה ושולח שוב
 * על הגרסה שהוא מכיר, והשרת צריך להבדיל בין התנגשות שלו עם עצמו לבין התנגשות
 * עם מכשיר אחר.
 *
 * דרך HTTP אמיתי, עם נתונים סינתטיים בלבד. המסד זמני (vitest.config.ts).
 */

let server: Server
let base = ''
let userId = ''
let cookie = ''
/** משק בית חדש לכל בדיקה */
let hh = ''

async function call(method: string, path: string, body?: unknown, clientId?: string) {
  const headers: Record<string, string> = { Cookie: cookie, 'Content-Type': 'application/json' }
  if (clientId) headers['X-Client-Id'] = clientId
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

/** היום שבו נפתח המחזור הוא הסימן שמבדיל כאן בין שמירה לשמירה */
const save = (clientId: string | undefined, version: number, day: number) =>
  call('PUT', `/api/households/${hh}/state`, { version, settings: { cycleStartDay: day } }, clientId)

const load = async () => {
  const { body } = await call('GET', `/api/households/${hh}/state`)
  return { version: body.version as number, day: body.settings.cycleStartDay as number }
}

beforeAll(async () => {
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', () => resolve()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  userId = await createUser(`retry-${Math.random().toString(36).slice(2, 10)}@example.test`, 'בודקת', 'synthetic-pass-1')
  cookie = `oshit_session=${createSession(userId)}`
})

beforeEach(async () => {
  const created = await call('POST', '/api/households', { name: 'בית לבדיקה' })
  expect(created.status).toBe(201)
  hh = created.body.id
})

afterAll(async () => {
  for (const h of listHouseholds(userId)) db.prepare('DELETE FROM households WHERE id = ?').run(h.id)
  db.prepare('DELETE FROM users WHERE id = ?').run(userId)
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('התשובה לשמירה אבדה, והמכשיר שולח שוב', () => {
  it('השרת אומר לו שהגרסה הנוכחית היא שלו, ומשם הוא ממשיך', async () => {
    const { version } = await load()
    expect((await save('phone', version, 5)).status).toBe(200)

    const again = await save('phone', version, 6)
    expect(again).toMatchObject({ status: 409, body: { currentVersion: version + 1, own: true } })

    expect((await save('phone', again.body.currentVersion, 6)).status).toBe(200)
    expect(await load()).toEqual({ version: version + 2, day: 6 })
  })

  it('גם כשזה קורה כמה פעמים ברצף', async () => {
    let { version } = await load()
    for (const day of [5, 6, 7]) {
      expect((await save('phone', version, day)).status).toBe(200)
      const again = await save('phone', version, day)
      expect(again).toMatchObject({ status: 409, body: { currentVersion: version + 1, own: true } })
      version = again.body.currentVersion
    }
  })

  it('זה מידע בלבד: שמירה על גרסה ישנה לא נכתבת גם כשהיא של אותו מכשיר', async () => {
    const { version } = await load()
    await save('phone', version, 5)
    await save('phone', version + 1, 6)
    // הבקשה הראשונה התעכבה ברשת, ומגיעה שוב אחרי זו שהחליפה אותה
    const late = await save('phone', version, 5)
    expect(late).toMatchObject({ status: 409, body: { currentVersion: version + 2, own: false } })
    expect(await load()).toEqual({ version: version + 2, day: 6 })
  })
})

describe('התנגשות אמיתית נשארת התנגשות', () => {
  it('מכשיר אחר שמר על אותה גרסה לפנינו', async () => {
    const { version } = await load()
    await save('phone', version, 5)
    expect(await save('laptop', version, 9)).toMatchObject({ status: 409, body: { own: false } })
    expect((await load()).day).toBe(5)
  })

  it('השמירה שלנו נכתבה, ומכשיר אחר כבר שמר אחריה', async () => {
    const { version } = await load()
    await save('phone', version, 5)
    expect((await save('laptop', version + 1, 9)).status).toBe(200)
    expect(await save('phone', version, 6)).toMatchObject({
      status: 409,
      body: { currentVersion: version + 2, own: false },
    })
    expect((await load()).day).toBe(9)
  })

  it('השמירה שלנו נכתבה, ואחריה שוחזר גיבוי', async () => {
    const { version } = await load()
    await save('phone', version, 5)
    expect((await call('POST', `/api/households/${hh}/import`, { state: { settings: { cycleStartDay: 11 } } })).status).toBe(200)
    expect(await save('phone', version, 6)).toMatchObject({ status: 409, body: { own: false } })
    expect((await load()).day).toBe(11)
  })

  it('בלי מזהה מכשיר אין דרך לדעת, ולכן זו התנגשות', async () => {
    const { version } = await load()
    expect((await save(undefined, version, 5)).status).toBe(200)
    expect(await save(undefined, version, 6)).toMatchObject({ status: 409, body: { own: false } })
  })
})
