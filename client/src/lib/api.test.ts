import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ConflictError } from './api'
import { EMPTY_STATE } from './storage'

/** תשובה אחת מהשרת. body: null — הגוף נקטע בדרך ואי אפשר לקרוא אותו */
function serverAnswers(status: number, body: object | null) {
  const fetch = vi.fn(async () => new Response(body ? JSON.stringify(body) : '{"error":"הנת', { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => void vi.unstubAllGlobals())

const save = (signal?: AbortSignal) => api.putState('home', EMPTY_STATE, 7, signal).catch((error: Error) => error)

describe('תשובת 409', () => {
  it('עם גרסה היא התנגשות, ואומרת גם אם הגרסה הזו שלנו', async () => {
    serverAnswers(409, { error: 'הנתונים שונו ממכשיר אחר', currentVersion: 9, own: true })
    expect(await save()).toMatchObject({ currentVersion: 9, own: true })
    serverAnswers(409, { error: 'הנתונים שונו ממכשיר אחר', currentVersion: 9, own: false })
    expect(await save()).toMatchObject({ currentVersion: 9, own: false })
  })

  it('שנקטעה באמצע היא כישלון ככל הכישלונות: אולי הגרסה היא שלנו, ואסור לוותר על העריכה', async () => {
    serverAnswers(409, null)
    const error = await save()
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(ConflictError)
  })

  it('על דבר אחר לגמרי מציגה את מה שהשרת אמר', async () => {
    serverAnswers(409, { error: 'כבר קיים חשבון עם הדוא״ל הזה' })
    const signUp = api.register({ email: 'someone@example.test', name: 'בודקת', password: 'synthetic-pass-1' })
    await expect(signUp).rejects.toThrow('כבר קיים חשבון עם הדוא״ל הזה')
  })
})

describe('שמירת מצב', () => {
  it('אפשר לקטוע אותה באמצע', async () => {
    const fetch = serverAnswers(200, { ok: true, version: 8 })
    const request = new AbortController()
    await save(request.signal)
    expect(fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ method: 'PUT', signal: request.signal }),
    )
  })
})
