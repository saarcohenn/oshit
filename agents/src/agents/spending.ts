import type { AgentTool } from '../claude.js'

/**
 * כלי ההוצאות.
 *
 * ההקשר מגיע מ-GET /api/agents/context, שמחזיר סיכומים בלבד — זו החלטה של
 * סער, והגבול נאכף ונבדק בשרת (server/src/agentContext.ts), לא כאן.
 */

/** הצורה שהשרת מחזיר. מוגדרת כאן במינימום שהסוכן צריך */
export interface SpendingContext {
  version: number
  latestMonth: string | null
  /** שם הקטגוריה של מה שעוד לא מוין */
  unsorted?: string | null
  months: unknown[]
  budgets: unknown[]
  flagged: unknown[]
  reconciliation: unknown[]
  /** מה שהמשפחה סיפרה ל-Osh, ומה שהיא החליטה לא לקצץ */
  context?: unknown[]
  keep?: unknown[]
  /** יעדים, הכנסות ושינויים מתוכננים. null כשהבעלים לא שיתף אותם */
  plan?: unknown
}

/**
 * שלושת הכלים הם פרוסות של אותה תשובה, כדי שהמודל יבקש רק את מה שהוא צריך.
 * ההקשר נמשך פעם אחת לריצה, בקריאה הראשונה לאחד מהם.
 */
export function spendingTools(context: () => Promise<SpendingContext>): AgentTool[] {
  return [
    {
      name: 'get_spending_summary',
      description:
        'סכומי הוצאה לפי חודש (עד שישה אחרונים): סך חיובי כרטיס, חד-פעמיים, פירוט לפי קטגוריה עם תקציב, והוצאות והכנסות מהעו"ש. partial אומר שהחודש עוד מצטבר או שחסר בו קובץ, ולכן לא משווים אליו. latestMonth הוא החודש המלא האחרון, ו-budgets הן הקטגוריות שעברו בו 90% מהתקציב; תקציב שנמוך בהרבה ממה שיוצא בכל חודש כנראה לא עודכן, וזה מה שכדאי לומר עליו. unsorted היא הקטגוריה של בתי עסק שעוד לא מוינו: ממליצים למיין אותה, לא לקצץ בה. context הוא מה שהמשפחה סיפרה: קרא אותו לפני שאתה מתריע. oneTime הוא אירוע ולא הרגל, planned הוא הסכום שתכננו ו-spent מה שיצא עליו עד כה. keep הוא מה שהם החליטו לא לקצץ. plan הוא יעדים, הכנסות ושינויים מתוכננים, או null כשהם לא שותפו; incomes שבו הוקלדו ביד ורובן כבר כלולות בהכנסות מהעו"ש, אז לא מחברים ביניהן.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      label: 'מסכם הוצאות לפי קטגוריה',
      labelEn: 'Summing spending by category',
      run: async () => {
        const c = await context()
        return {
          latestMonth: c.latestMonth,
          unsorted: c.unsorted ?? null,
          months: c.months,
          budgets: c.budgets,
          context: c.context ?? [],
          keep: c.keep ?? [],
          plan: c.plan ?? null,
        }
      },
    },
    {
      name: 'get_flagged_items',
      description:
        'פריטים חריגים משני החודשים המלאים האחרונים, וממה שכבר מצטבר אחריהם, לפי כללים קבועים: large (גדול פי 3 מהחציון של הקטגוריה ולפחות 1,000 ₪) או new_merchant (בית עסק שלא הופיע קודם, מעל 300 ₪). חיובים שסומנו חד-פעמיים, או ששייכים לאירוע שהמשפחה סיפרה עליו, אינם נכללים.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      label: 'מחפש חיובים חריגים',
      labelEn: 'Looking for unusual charges',
      run: async () => ({ flagged: (await context()).flagged }),
    },
    {
      name: 'get_reconciliation',
      description:
        'התאמה בין כל חיוב כרטיס בעו"ש (לפי ארבע ספרות אחרונות) לבין סכום העסקאות של אותו כרטיס סביב אותו תאריך. status: matched, mismatch, או no_card_data כשקובץ הכרטיס לא יובא.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      label: 'מתאים חיובי כרטיס מול העו"ש',
      labelEn: 'Matching card charges to the checking account',
      run: async () => ({ reconciliation: (await context()).reconciliation }),
    },
  ]
}
