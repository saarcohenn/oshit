import { useCallback, useEffect, useState } from 'react'
import type { OshSnapshot, OshTurn, ProposalStatus } from '../types'
import { api } from './api'
import { getLang } from './i18n'

/** השירות מחכה להודעות בבקשה פתוחה של עד 25 שניות. שתיקה ארוכה מזה אומרת שהוא לא רץ */
const ALIVE_MS = 90_000

const RANK: Record<OshTurn['status'], number> = { waiting: 0, working: 1, done: 2, error: 2 }

export const isPending = (turn: OshTurn | null | undefined) => turn?.status === 'waiting' || turn?.status === 'working'

/**
 * מכניס הודעה שהתעדכנה. אותה הודעה מגיעה גם בזרם וגם כתשובה לשליחה, ולא תמיד
 * בסדר הזה: "נשלחה" שאיחרה לא מחזירה אחורה הודעה שכבר נענתה.
 */
export function mergeTurn(snapshot: OshSnapshot, turn: OshTurn): OshSnapshot {
  const behind = (known: OshTurn | null | undefined) => !!known && known.id === turn.id && RANK[turn.status] < RANK[known.status]
  if (turn.kind === 'savings') {
    const { latest, done } = snapshot.savings
    if (behind(latest)) return snapshot
    const newer = (known: OshTurn | null) => !known || turn.createdAt >= known.createdAt
    return {
      ...snapshot,
      savings: {
        latest: newer(latest) ? turn : latest,
        done: turn.status === 'done' && newer(done) ? turn : done,
      },
    }
  }
  const known = snapshot.turns.find((t) => t.id === turn.id)
  if (behind(known)) return snapshot
  return {
    ...snapshot,
    turns: known ? snapshot.turns.map((t) => (t.id === turn.id ? turn : t)) : [...snapshot.turns, turn],
  }
}

/**
 * השיחה עם Osh, והצעות החיסכון שלו.
 *
 * התשובה לא חוזרת מהשליחה אלא בזרם העדכונים, ולכן היא מופיעה בכל המכשירים יחד.
 * כל עוד מחכים לה נשאל גם השרת: זרם שנפל (טלפון ברקע) לא ישאיר את המסך מחכה.
 */
export function useOsh(householdId: string, subscribe: (listener: (turn: OshTurn) => void) => () => void) {
  const [snapshot, setSnapshot] = useState<OshSnapshot | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const waiting = !!snapshot && (snapshot.turns.some(isPending) || isPending(snapshot.savings.latest))

  const load = useCallback(async () => {
    try {
      setSnapshot(await api.osh(householdId))
    } catch (err) {
      setError((err as Error).message)
    }
  }, [householdId])

  // כשההמתנה נגמרת נטען הכול שוב, ואיתו העלות שנוספה לתקציב
  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), waiting ? 8_000 : 60_000)
    return () => clearInterval(timer)
  }, [load, waiting])

  useEffect(() => subscribe((turn) => setSnapshot((prev) => prev && mergeTurn(prev, turn))), [subscribe])

  const run = useCallback(async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true)
    setError('')
    try {
      await action()
      return true
    } catch (err) {
      setError((err as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  return {
    snapshot,
    error,
    busy,
    alive: !!snapshot?.seenAt && Date.now() - Date.parse(snapshot.seenAt) < ALIVE_MS,
    ask: (kind: OshTurn['kind'], text = '') =>
      run(async () => {
        const turn = await api.askOsh(householdId, { kind, text, lang: getLang() })
        setSnapshot((prev) => prev && mergeTurn(prev, turn))
      }),
    cancel: (turn: string) =>
      run(async () => {
        await api.cancelOsh(householdId, turn)
        await load()
      }),
    clear: () =>
      run(async () => {
        await api.clearOsh(householdId)
        await load()
      }),
    share: (plan: boolean) => run(async () => setSnapshot(await api.shareOshPlan(householdId, plan))),
    resolve: (turn: string, index: number, status: ProposalStatus) =>
      run(async () => {
        await api.resolveOshProposal(householdId, turn, index, status)
        await load()
      }),
  }
}

export type Osh = ReturnType<typeof useOsh>
