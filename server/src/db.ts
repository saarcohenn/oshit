import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_HOUSEHOLD_COLOR, HOUSEHOLD_COLORS } from './palette.js'

const DATA_DIR = process.env.DATA_DIR ?? join(process.cwd(), 'data')
mkdirSync(DATA_DIR, { recursive: true })

export const db = new Database(join(DATA_DIR, 'oshit.db'))

db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

/**
 * הסכימה.
 *
 * משק בית הוא יחידת הבידוד של הנתונים: כל טבלת תוכן תלויה בו, וכל מחיקה
 * מדורדרת. משתמש אינו הבעלים של נתונים במישרין אלא חבר במשק בית, ולכן
 * שיתוף בין בני זוג הוא שורה בטבלת החברויות ולא העתקה של שום דבר, ולכן גם
 * אין "נתונים אישיים" שצריך למזג כששניים מצטרפים לאותו משק בית.
 *
 * קטגוריות הן שורות ולא קבועים בקוד, כדי שכל משק בית יוכל לערוך אותן במלואן.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  -- נשמר תמיד באותיות קטנות; ההשוואה נעשית על הערך המנורמל בלבד
  email          TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  password_hash  TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

/*
 * הטוקן עצמו לעולם אינו נשמר — רק גיבוב שלו. מי שמשיג עותק של קובץ
 * המסד אינו מקבל איתו חיבורים חיים לחשבונות.
 */
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  seen_at     TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS households (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  emoji       TEXT NOT NULL DEFAULT '🏡',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  -- מונה גרסה לבקרת מקביליות: עולה בכל כתיבה, ומאפשר לדחות כתיבה
  -- שנשענת על מצב ישן במקום לתת לה לדרוס נתונים של מכשיר אחר
  version     INTEGER NOT NULL DEFAULT 0,
  -- 'home' או 'business'. עסק קטן מתחיל עם קטגוריות עסקיות
  kind        TEXT NOT NULL DEFAULT 'home',
  color       TEXT NOT NULL DEFAULT '${DEFAULT_HOUSEHOLD_COLOR}'
);

CREATE TABLE IF NOT EXISTS household_members (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- owner: הכול, כולל סוכנים, שחזור גיבוי ומחיקה. editor: ייבוא, קטגוריות
  -- ותקציבים. viewer: קריאה בלבד. 'member' הוא השם הישן של editor
  role          TEXT NOT NULL DEFAULT 'editor',
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (household_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON household_members(user_id);

/*
 * הזמנה לשיתוף. הקוד הוא סוד לשימוש חד-פעמי עם תפוגה — קישור שדלף
 * שבוע אחרי ששימש אינו פותח דבר.
 */
CREATE TABLE IF NOT EXISTS invites (
  code          TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  role          TEXT NOT NULL DEFAULT 'editor',
  created_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at    TEXT NOT NULL,
  accepted_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  accepted_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_invites_household ON invites(household_id);

CREATE TABLE IF NOT EXISTS categories (
  id            TEXT NOT NULL,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  emoji         TEXT NOT NULL DEFAULT '❓',
  color         TEXT NOT NULL DEFAULT '#9aa0a6',
  necessity     TEXT NOT NULL DEFAULT 'semi',
  sort_order    INTEGER NOT NULL DEFAULT 0,
  -- כללי זיהוי אוטומטי לפי שם בית עסק, מופרדים בפסיק
  keywords      TEXT NOT NULL DEFAULT '',
  -- קטגוריה מובנית שאסור למחוק אותה נשארת כעוגן ל"שונות"
  is_fallback   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (household_id, id)
);

CREATE TABLE IF NOT EXISTS transactions (
  id               TEXT NOT NULL,
  household_id     TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  card             TEXT NOT NULL DEFAULT '',
  merchant         TEXT NOT NULL,
  merchant_key     TEXT NOT NULL,
  date             TEXT NOT NULL,
  charge_date      TEXT NOT NULL,
  amount           REAL NOT NULL,
  original_amount  REAL NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'ILS',
  kind             TEXT NOT NULL DEFAULT '',
  installment_current INTEGER,
  installment_total   INTEGER,
  category         TEXT NOT NULL DEFAULT 'other',
  necessity        TEXT NOT NULL DEFAULT 'semi',
  source           TEXT NOT NULL DEFAULT '',
  manual           INTEGER NOT NULL DEFAULT 0,
  paid_via         TEXT,
  PRIMARY KEY (household_id, id)
);
CREATE INDEX IF NOT EXISTS idx_tx_household_charge ON transactions(household_id, charge_date);
CREATE INDEX IF NOT EXISTS idx_tx_household_merchant ON transactions(household_id, merchant_key);

CREATE TABLE IF NOT EXISTS merchant_rules (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  merchant_key  TEXT NOT NULL,
  category      TEXT,
  necessity     TEXT,
  alias         TEXT,
  frequency     TEXT,
  -- לאיזה בית עסק השם שייך, כשהמשתמש איחד או הפריד שמות ביד
  store         TEXT,
  PRIMARY KEY (household_id, merchant_key)
);

CREATE TABLE IF NOT EXISTS annotations (
  household_id    TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  transaction_id  TEXT NOT NULL,
  reference       TEXT,
  note            TEXT,
  goal_id         TEXT,
  PRIMARY KEY (household_id, transaction_id)
);

CREATE TABLE IF NOT EXISTS budgets (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  category      TEXT NOT NULL,
  limit_amount  REAL NOT NULL,
  PRIMARY KEY (household_id, category)
);

CREATE TABLE IF NOT EXISTS incomes (
  id            TEXT NOT NULL,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  amount        REAL NOT NULL DEFAULT 0,
  kind          TEXT NOT NULL DEFAULT 'recurring',
  month         TEXT,
  -- מאיזה חודש ועד איזה חודש הכנסה קבועה קיימת. ריק = בלי גבול
  from_month    TEXT,
  to_month      TEXT,
  owner         TEXT,
  PRIMARY KEY (household_id, id)
);

CREATE TABLE IF NOT EXISTS goals (
  id              TEXT NOT NULL,
  household_id    TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  emoji           TEXT NOT NULL DEFAULT '🎁',
  target_amount   REAL NOT NULL DEFAULT 0,
  paid_manual     REAL NOT NULL DEFAULT 0,
  linked_category TEXT,
  target_month    TEXT,
  -- תאריך מדויק כשהוא ידוע. חודש היעד נשאר לצד זה עבור יעדים שאין להם יום
  target_date     TEXT,
  note            TEXT,
  done            INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (household_id, id)
);

CREATE TABLE IF NOT EXISTS planned_changes (
  id               TEXT NOT NULL,
  household_id     TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  current_monthly  REAL NOT NULL DEFAULT 0,
  future_monthly   REAL NOT NULL DEFAULT 0,
  from_month       TEXT NOT NULL,
  note             TEXT,
  PRIMARY KEY (household_id, id)
);

/*
 * הקשר: מה שהמספרים לבדם לא מספרים ("קנינו ספה"), ומה שהמשתמש החליט.
 * effect קובע מה האפליקציה עושה עם זה — ראו ContextEffect ב-client/src/types.ts.
 */
CREATE TABLE IF NOT EXISTS context_notes (
  id            TEXT NOT NULL,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  text          TEXT NOT NULL DEFAULT '',
  effect        TEXT NOT NULL DEFAULT 'info',
  from_month    TEXT,
  to_month      TEXT,
  amount        REAL,
  category      TEXT,
  merchant_key  TEXT,
  ref           TEXT,
  source        TEXT NOT NULL DEFAULT 'manual',
  created_at    TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (household_id, id)
);

CREATE TABLE IF NOT EXISTS imported_files (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  file_name     TEXT NOT NULL,
  imported_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (household_id, file_name)
);

CREATE TABLE IF NOT EXISTS settings (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  key           TEXT NOT NULL,
  value         TEXT NOT NULL,
  PRIMARY KEY (household_id, key)
);

/*
 * תנועות עובר ושב. טבלה נפרדת מ-transactions במתכוון: לתנועת בנק אין
 * כרטיס, בית עסק או תשלומים, והחישובים מתייחסים לכל שורה ב-transactions
 * כהוצאה — ערבוב היה מעוות כל חישוב קיים.
 *
 * kind הוא הסיווג שקובע אם התנועה נספרת כהוצאה, ו-one_off מוציא אותה
 * מהמגמה בלי לטעון שהיא לא קרתה.
 */
CREATE TABLE IF NOT EXISTS account_movements (
  id            TEXT NOT NULL,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  date          TEXT NOT NULL,
  value_date    TEXT NOT NULL DEFAULT '',
  description   TEXT NOT NULL,
  amount        REAL NOT NULL,
  balance       REAL,
  reference     TEXT NOT NULL DEFAULT '',
  channel       TEXT NOT NULL DEFAULT '',
  kind          TEXT NOT NULL DEFAULT 'expense',
  pending       INTEGER NOT NULL DEFAULT 0,
  one_off       INTEGER NOT NULL DEFAULT 0,
  person        TEXT,
  imported_at   TEXT NOT NULL DEFAULT '',
  source_file   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (household_id, id)
);
CREATE INDEX IF NOT EXISTS idx_mv_household_date ON account_movements(household_id, date);

/*
 * סוכני Claude שרצים בקונטיינר נפרד ומדווחים לכאן על כל צעד.
 *
 * זמנים נשמרים כ-ISO ולא בפורמט של sqlTime: הם מוצגים ללקוח כמו שהם
 * וממוינים כמחרוזת, ואינם מושווים מול datetime('now') של SQLite.
 */
CREATE TABLE IF NOT EXISTS agent_runs (
  id            TEXT NOT NULL,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  agent         TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'running',
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  summary       TEXT,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  -- ריצת הדגמה מהממשק: עוברת באותו צינור, אבל בלי מודל ובלי עלות
  demo          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (household_id, id)
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_recent ON agent_runs(household_id, agent, started_at);

CREATE TABLE IF NOT EXISTS agent_events (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  run_id        TEXT NOT NULL,
  agent         TEXT NOT NULL,
  type          TEXT NOT NULL,
  at            TEXT NOT NULL,
  text          TEXT,
  tool          TEXT,
  data          TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_events_run ON agent_events(household_id, run_id);

/*
 * השיחה עם Osh: שורה לכל תור — מה שנכתב, ומה שהוחזר.
 *
 * המפתח של Anthropic נמצא רק בקונטיינר של הסוכנים, ואין לו פורט פתוח. לכן ההודעה
 * נשמרת כאן, השירות אוסף אותה ועונה (osh.ts), והדפדפן מתעדכן בזרם האירועים.
 *
 * kind = 'savings' הוא בקשה להצעות חיסכון חדשות, באותו תור ובאותו תקציב.
 * מחיקת שיחה מרוקנת את הטקסט ומשאירה את העלות: הכסף כבר הוצא.
 */
CREATE TABLE IF NOT EXISTS osh_turns (
  id            TEXT NOT NULL PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL DEFAULT 'chat',
  lang          TEXT NOT NULL DEFAULT 'he',
  prompt        TEXT NOT NULL DEFAULT '',
  -- waiting, working, done, error
  status        TEXT NOT NULL DEFAULT 'waiting',
  reply         TEXT,
  -- JSON: הצעות לעדכון שמחכות לאישור, או רעיונות לחיסכון
  data          TEXT,
  error         TEXT,
  created_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL,
  claimed_at    TEXT,
  finished_at   TEXT,
  cleared_at    TEXT,
  model         TEXT,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  cost_usd      REAL
);
CREATE INDEX IF NOT EXISTS idx_osh_turns ON osh_turns(household_id, kind, created_at);

/* בקשות "הרץ עכשיו" מהממשק. שירות הסוכנים מושך אותן — אין לו פורט פתוח */
CREATE TABLE IF NOT EXISTS agent_requests (
  id            TEXT NOT NULL PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  agent         TEXT NOT NULL,
  requested_at  TEXT NOT NULL,
  requested_by  TEXT,
  taken_at      TEXT
);
`

db.exec(SCHEMA)

/*
 * הגירות לעמודות שנוספו אחרי שכבר היו מסדים בשטח.
 * CREATE TABLE IF NOT EXISTS לא נוגע בטבלה קיימת, ולכן עמודה חדשה חייבת
 * ALTER מפורש — אחרת שדרוג של שרת פעיל נופל על "no such column".
 */
function addColumnIfMissing(table: string, column: string, definition: string): boolean {
  const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (c) => c.name,
  )
  if (columns.includes(column)) return false
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  return true
}

addColumnIfMissing('households', 'version', 'INTEGER NOT NULL DEFAULT 0')

/*
 * v3: סוג וצבע לכל משק בית. בשרת קיים כל הבתים היו מקבלים את אותו צבע
 * ברירת מחדל, ולכן בהגירה הם מקבלים את צבעי הפלטה לפי סדר היצירה.
 */
addColumnIfMissing('households', 'kind', "TEXT NOT NULL DEFAULT 'home'")
if (addColumnIfMissing('households', 'color', `TEXT NOT NULL DEFAULT '${DEFAULT_HOUSEHOLD_COLOR}'`)) {
  const ids = db.prepare('SELECT id FROM households ORDER BY created_at, id').all() as Array<{ id: string }>
  const paint = db.prepare('UPDATE households SET color = ? WHERE id = ?')
  ids.forEach(({ id }, i) => paint.run(HOUSEHOLD_COLORS[i % HOUSEHOLD_COLORS.length], id))
}

/**
 * v3 מחליף את 'member' ב-editor, ומוסיף viewer. ברירת המחדל של העמודה
 * בטבלה ישנה נשארת 'member' (SQLite לא משנה ברירת מחדל בלי לבנות טבלה
 * מחדש), ולכן כל הכנסה מציינת תפקיד במפורש, ו-roleOf מתרגם שורה ישנה
 * גם אם ההגירה הזו לא רצה עליה.
 */
export function migrateRoles() {
  db.prepare("UPDATE household_members SET role = 'editor' WHERE role = 'member'").run()
  db.prepare("UPDATE invites SET role = 'editor' WHERE role = 'member'").run()
}
migrateRoles()
addColumnIfMissing('goals', 'target_date', 'TEXT')
// מאיפה הגיעה עסקה. JSON, כי זו רשימה שגדלה עם כל מקור נוסף
addColumnIfMissing('transactions', 'sightings', 'TEXT')
/*
 * אירוע חד-פעמי, ומי מבני הבית שייך לו.
 *
 * הסימון חייב לחול גם על עסקאות כרטיס ולא רק על תנועות חשבון: חתונה
 * משולמת מהחשבון, אבל טיסות ומלונות עוברים בכרטיס. סימון בצד אחד בלבד
 * היה מותיר מחצית מהאירוע בתוך המגמה.
 */
addColumnIfMissing('transactions', 'one_off', 'INTEGER NOT NULL DEFAULT 0')
addColumnIfMissing('transactions', 'person', 'TEXT')
/*
 * גבולות ההכנסה הקבועה. הלקוח שלח fromMonth ו-toMonth, אבל לטבלה לא היו
 * עמודות, וכל שמירה מחקה אותם בשקט — הכנסה שהוגבלה בזמן חזרה לחול תמיד.
 */
addColumnIfMissing('incomes', 'from_month', 'TEXT')
addColumnIfMissing('incomes', 'to_month', 'TEXT')
// לאיזה מקור בקובץ העו"ש ההכנסה שייכת, כשהמשתמש בחר אותו בעצמו
addColumnIfMissing('incomes', 'bank_key', 'TEXT')
// לאיזה בית עסק השם שייך, כשהמשתמש איחד או הפריד שמות ביד
addColumnIfMissing('merchant_rules', 'store', 'TEXT')

/*
 * סוכנים: טקסט באנגלית לצד העברית, ועלות מדויקת לכל ריצה.
 * העלות מחושבת בשירות הסוכנים לפי המודל שענה בפועל, כולל מטמון וחיפושים.
 */
addColumnIfMissing('agent_events', 'text_en', 'TEXT')
addColumnIfMissing('agent_runs', 'summary_en', 'TEXT')
addColumnIfMissing('agent_runs', 'cost_usd', 'REAL')
addColumnIfMissing('agent_runs', 'model', 'TEXT')
addColumnIfMissing('agent_runs', 'searches', 'INTEGER')

/*
 * הגדרות הסוכנים — לא בטבלת settings: ‏writeState מוחק ובונה אותה מחדש
 * מהמצב שהלקוח שולח, ותקציב שנשמר שם היה נמחק בשמירה הבאה של משק הבית.
 */
db.exec(`
CREATE TABLE IF NOT EXISTS agent_settings (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  key           TEXT NOT NULL,
  value         TEXT NOT NULL,
  PRIMARY KEY (household_id, key)
);

-- הגדרת סוכן כ-JSON אחד: נבדקת בשלמותה בכל שמירה (agentDefs.ts), ונשמרת כגרסה
CREATE TABLE IF NOT EXISTS agent_defs (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  id            TEXT NOT NULL,
  def           TEXT NOT NULL,
  builtin       INTEGER NOT NULL DEFAULT 0,
  position      INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (household_id, id)
);
CREATE TABLE IF NOT EXISTS agent_def_versions (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  agent_id      TEXT NOT NULL,
  def           TEXT NOT NULL,
  saved_at      TEXT NOT NULL,
  saved_by      TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_def_versions ON agent_def_versions(household_id, agent_id, seq);

-- הזיכרון של כל סוכן: טקסט חופשי שהוא כותב לעצמו, וכל שינוי נשמר עם סיבה
CREATE TABLE IF NOT EXISTS agent_memory (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  agent_id      TEXT NOT NULL,
  notes         TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (household_id, agent_id)
);
CREATE TABLE IF NOT EXISTS agent_memory_versions (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  agent_id      TEXT NOT NULL,
  notes         TEXT NOT NULL,
  reason        TEXT,
  saved_at      TEXT NOT NULL,
  saved_by      TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_memory_versions ON agent_memory_versions(household_id, agent_id, seq);

-- התיק: נכסים, סטופים, רשימת מעקב וכללים. לא במאגר הציבורי — כאן, במסד של סער
CREATE TABLE IF NOT EXISTS agent_portfolio (
  household_id  TEXT NOT NULL PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
  doc           TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_portfolio_versions (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  doc           TEXT NOT NULL,
  saved_at      TEXT NOT NULL,
  saved_by      TEXT
);
`)

// "הרץ עכשיו" או "בדוק סמלים" — שני סוגי בקשות באותו תור
addColumnIfMissing('agent_requests', 'kind', "TEXT NOT NULL DEFAULT 'run'")

/**
 * חותמת זמן בפורמט של SQLite עצמו: 'YYYY-MM-DD HH:MM:SS' ב-UTC.
 *
 * toISOString מחזיר 'YYYY-MM-DDTHH:MM:SS.sssZ', והשוואה מול datetime('now')
 * היא השוואת מחרוזות — התו 'T' גדול מרווח, ולכן כל תפוגה באותו יום הייתה
 * נראית עתידית. תוקף היה פג רק במעבר התאריך, עד יממה באיחור.
 */
export function sqlTime(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ')
}

export function uid(prefix = ''): string {
  return prefix + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
}
