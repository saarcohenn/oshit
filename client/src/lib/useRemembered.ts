import { useState } from 'react'

/**
 * בחירת תצוגה שנשמרת במכשיר: איך להציג רשימה, על כמה חודשים להסתכל.
 *
 * זו העדפה ולא נתון של משק הבית, ולכן היא לא עוברת לשרת. בדפדפן שחוסם אחסון מקומי
 * הבחירה תקפה עד הרענון הבא. ערך שמור שכבר לא קיים ברשימה חוזר לברירת המחדל.
 */
export function useRemembered<T extends string | number>(key: string, options: readonly T[], fallback: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(key)
      return options.find((o) => String(o) === saved) ?? fallback
    } catch {
      return fallback
    }
  })
  const choose = (next: T) => {
    setValue(next)
    try {
      localStorage.setItem(key, String(next))
    } catch {
      /* אין אחסון — לא נזכרים בבחירה, והמסך ממשיך לעבוד */
    }
  }
  return [value, choose] as const
}
