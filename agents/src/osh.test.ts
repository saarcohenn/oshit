import Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it, vi } from 'vitest'
import { CHAT_SCHEMA, SAVINGS_SCHEMA, answer, explain, messagesFor, serveOsh, type OshJob } from './osh.js'
import type { Oshit } from './oshit.js'

/* אף בדיקה כאן לא פונה ל-Anthropic: הלקוח מזויף, והתשובות מומצאות */

const job = (over: Partial<OshJob> = {}): OshJob => ({
  turn: { id: 'osh_1', kind: 'chat', lang: 'he', prompt: 'קנינו ספה' },
  history: [],
  suggested: [],
  categories: [{ name: 'בית', necessity: 'semi' }],
  context: { months: [] },
  plan: null,
  ...over,
})

const reply = (body: unknown, over: Record<string, unknown> = {}) => ({
  model: 'claude-opus-5-5',
  stop_reason: 'end_turn',
  content: [
    { type: 'thinking', thinking: '' },
    { type: 'text', text: typeof body === 'string' ? body : JSON.stringify(body) },
  ],
  usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  ...over,
})

function fake(result: unknown) {
  const create = vi.fn(async (..._args: unknown[]) => {
    if (result instanceof Error) throw result
    return result
  })
  return { client: { beta: { messages: { create } } } as unknown as Anthropic, create }
}

describe('מה נשלח למודל', () => {
  it('השיחה עד כה, ואחריה ההודעה עם התאריך והשפה', () => {
    const messages = messagesFor(
      job({
        turn: { id: 'osh_2', kind: 'chat', lang: 'en', prompt: 'And now?' },
        history: [
          { role: 'user', text: 'קנינו ספה' },
          { role: 'assistant', text: 'להוסיף הערה?' },
        ],
      }),
      new Date('2026-12-13T08:00:00Z'),
    )
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(messages[2].content).toContain('And now?')
    expect(messages[2].content).toContain('2026-12-13')
    expect(messages[2].content).toContain('English')
  })

  it('בקשה לרעיונות חיסכון כוללת את מה שכבר הוצע', () => {
    const [message] = messagesFor(job({ turn: { id: 'x', kind: 'savings', lang: 'he', prompt: '' }, suggested: ['קפה מהבית'] }))
    expect(message.content).toContain('- קפה מהבית')
  })

  it('הנתונים בסוף החלק הקבוע, כדי שההודעה הבאה תקרא אותם מהמטמון', async () => {
    const { client, create } = fake(reply({ reply: 'כן', missing: null, proposals: [] }))
    await answer(client, job())
    const request = create.mock.calls[0][0] as Anthropic.Beta.MessageCreateParamsNonStreaming
    const system = request.system as Anthropic.Beta.BetaTextBlockParam[]
    expect(system[0].cache_control).toBeUndefined()
    expect(system[1].cache_control).toEqual({ type: 'ephemeral' })
    // משהו שמשתנה מהודעה להודעה לפני הנתונים היה מבטל את המטמון בשקט
    expect(JSON.stringify(system)).not.toContain(new Date().toISOString().slice(0, 10))
    expect(JSON.stringify(system)).not.toContain('קנינו ספה')
    // אין כלים: Osh לא יכול לעשות כלום חוץ מלענות
    expect(request.tools).toBeUndefined()
  })
})

describe('מה חוזר', () => {
  it('התשובה, ההצעות והעלות', async () => {
    const proposals = [{ type: 'context_note', text: 'ספה חדשה' }]
    const { client } = fake(reply({ reply: 'להוסיף הערה?', missing: null, proposals }))
    const result = await answer(client, job())
    expect(result).toMatchObject({ status: 'done', reply: 'להוסיף הערה?', proposals })
    // ‎1000 × 4$ + 500 × 20$ למיליון
    expect(result.usage).toMatchObject({ input: 1000, output: 500, costUsd: 0.014, model: 'claude-opus-5-5' })
  })

  it('תשובה שנקטעה, סורבה או נשברה היא כישלון עם הסבר — והעלות עדיין נרשמת', async () => {
    for (const bad of [
      reply('{"reply": "חצי', { stop_reason: 'max_tokens' }),
      reply('', { stop_reason: 'refusal' }),
      reply('{"reply": "חצי'),
    ]) {
      const result = await answer(fake(bad).client, job())
      expect(result.status).toBe('error')
      expect(result.error).toMatch(/[א-ת]/)
      expect(result.usage?.costUsd).toBe(0.014)
    }
  })

  it('בלי מפתח — הסבר, בלי קריאה', async () => {
    expect(await answer(null, job())).toMatchObject({ status: 'error', error: expect.stringContaining('docs/agents-setup.md') })
  })

  it('כשל שלא הגיע למודל לא נרשם כעלות', async () => {
    const result = await answer(fake(new Anthropic.APIConnectionError({ message: 'down' })).client, job())
    expect(result).toEqual({ status: 'error', error: 'השירות של Anthropic לא ענה כרגע. אפשר לשלוח שוב בעוד דקה' })
  })

  it('יתרה שנגמרה מוסברת, ולא מוצגת כשגיאת API גולמית', () => {
    expect(explain(new Error('Your credit balance is too low to access the Anthropic API'))).toContain('היתרה')
  })
})

/*
 * בקשה עם סכמה שה-API לא מקבל נכשלת כולה ב-400, ובלי קריאה אמיתית אין מה שיתפוס
 * את זה. המגבלות: platform.claude.com/docs/en/build-with-claude/structured-outputs
 */
describe('הסכמות עומדות במגבלות של structured outputs', () => {
  const nodes = (schema: unknown): Record<string, unknown>[] =>
    !schema || typeof schema !== 'object'
      ? []
      : [schema as Record<string, unknown>, ...Object.values(schema).flatMap((v) => (Array.isArray(v) ? v.flatMap(nodes) : nodes(v)))]

  it.each([
    ['שיחה', CHAT_SCHEMA],
    ['חיסכון', SAVINGS_SCHEMA],
  ])('%s', (_name, schema) => {
    const all = nodes(schema)
    for (const node of all.filter((n) => n.type === 'object' && n.properties)) {
      expect(node.additionalProperties).toBe(false)
      expect(node.required).toEqual(Object.keys(node.properties as object))
    }
    const unions = all.filter((n) => Array.isArray(n.anyOf) || (Array.isArray(n.type) && n.type.length > 1))
    expect(unions.length).toBeLessThanOrEqual(16)
    expect(JSON.stringify(schema)).not.toMatch(/"(oneOf|not|minimum|maximum|minLength|maxLength|maxItems|pattern)"/)
  })
})

describe('הלולאה', () => {
  it('עונה על כל הודעה, ומתעקשת על מסירת התשובה', async () => {
    vi.useFakeTimers()
    const { client } = fake(reply({ reply: 'כן', missing: null, proposals: [] }))
    const jobs: Array<OshJob | null> = [null, job()]
    const answerTurn = vi.fn().mockRejectedValueOnce(new Error('HTTP 502')).mockResolvedValue(undefined)
    const oshit = { nextTurn: async () => jobs.shift() ?? null, answerTurn } as unknown as Oshit
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    let rounds = 0
    const done = serveOsh(oshit, client, () => rounds++ < 2)
    await vi.runAllTimersAsync()
    await done
    expect(answerTurn).toHaveBeenCalledTimes(2)
    expect(answerTurn.mock.calls[1]).toEqual(['osh_1', expect.objectContaining({ status: 'done', reply: 'כן' })])
    quiet.mockRestore()
    vi.useRealTimers()
  })

  it('שרת שעוד לא מכיר את השיחה נרשם ביומן פעם אחת', async () => {
    vi.useFakeTimers()
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const oshit = {
      nextTurn: async () => {
        throw new Error('HTTP 404')
      },
    } as unknown as Oshit
    let rounds = 0
    const done = serveOsh(oshit, null, () => rounds++ < 5)
    await vi.runAllTimersAsync()
    await done
    expect(quiet).toHaveBeenCalledTimes(1)
    quiet.mockRestore()
    vi.useRealTimers()
  })
})
