#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
/**
 * Guard for the Supabase 2026-10-30 default-privilege change. Every new table needs RLS + explicit grants, every new
 * function a revoke from PUBLIC, every view security_invoker. Migrations created on/after 2026-10-22 are checked.
 * Rules + template: docs/MIGRATION_RULES.md
 */
const REPO_REL = '..'
const MIGRATION_DIRS = ["supabase/migrations"]
const NUMBERED_AFTER = null
const RULES_DOC = 'docs/MIGRATION_RULES.md'
/** Files created before this guard that already fail. Each needs a reason; stale entries fail the test. */
const ACKNOWLEDGED = {}
const REPO = path.join(__dirname, REPO_REL)

// ---- migration rules checker (shared logic; keep identical across repos) ----
const CUTOFF = 20261022 // files whose name starts with a date on/after this are checked; older are grandfathered

const ID = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)`
const QID = String.raw`${ID}(?:\s*\.\s*${ID})?`

function norm(raw) {
  const last = raw.split('.').pop() || raw
  return last.replace(/"/g, '').trim().toLowerCase()
}

/** Replace -- and block comments with a space; leave strings and dollar-quoted bodies intact. */
function stripComments(sql) {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const c = sql[i]
    const n = sql[i + 1]
    if (c === '-' && n === '-') {
      while (i < sql.length && sql[i] !== '\n') i++
      out += ' '
    } else if (c === '/' && n === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? sql.length : end + 2
      out += ' '
    } else if (c === "'") {
      let j = i + 1
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2
        else if (sql[j] === "'") break
        else j++
      }
      out += sql.slice(i, j + 1)
      i = j + 1
    } else if (c === '$') {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 40))
      if (m) {
        const end = sql.indexOf(m[0], i + m[0].length)
        const stop = end === -1 ? sql.length : end + m[0].length
        out += sql.slice(i, stop)
        i = stop
      } else {
        out += c
        i++
      }
    } else {
      out += c
      i++
    }
  }
  return out
}

/** Returns a list of human-readable violations for one migration file's SQL. */
function checkMigrationSql(raw) {
  const ignored = new Set([...raw.matchAll(/--\s*migration-rules:\s*ignore\s+(table|function|view|all)\b/gi)].map((m) => m[1].toLowerCase()))
  const skip = (k) => ignored.has('all') || ignored.has(k)
  const sql = stripComments(raw)
  const problems = []

  // ---- tables: RLS + service_role grant ----
  const rlsNames = new Set(
    [...sql.matchAll(new RegExp(String.raw`alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(${QID})\s+enable\s+row\s+level\s+security`, 'gi'))].map((m) => norm(m[1])),
  )
  const dynamicRls = /alter\s+table[^;]{0,160}?(%[IsL]|\|\|)[^;]{0,160}?enable\s+row\s+level\s+security/i.test(sql)
  let blanketGrant = false
  const grantNames = new Set()
  for (const m of sql.matchAll(/\bgrant\s+([^;]*?)\s+on\s+([^;]*?)\s+to\s+([^;]*)/gi)) {
    const roles = m[3].toLowerCase()
    if (!/\bservice_role\b/.test(roles) && !/%[IsL]/.test(roles)) continue
    const target = m[2].trim()
    if (/^all\s+tables\s+in\s+schema/i.test(target) || /^%|\|\|/.test(target) || /%[IsL]/.test(target)) {
      blanketGrant = true
      continue
    }
    if (/^(sequence|sequences|all\s+sequences|function|functions|all\s+functions|schema|database)\b/i.test(target)) continue
    const list = target.replace(/^(table|tables)\s+/i, '')
    for (const part of list.split(',')) {
      const mm = new RegExp(String.raw`^\s*(${QID})`).exec(part)
      if (mm) grantNames.add(norm(mm[1]))
    }
  }
  if (!skip('table')) {
    const tableRe = new RegExp(String.raw`\bcreate\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(${QID})`, 'gi')
    const seen = new Set()
    for (const m of sql.matchAll(tableRe)) {
      const name = norm(m[1])
      if (seen.has(name)) continue
      seen.add(name)
      if (!rlsNames.has(name) && !dynamicRls) problems.push(`create table ${name}: no "alter table ${name} enable row level security" in this file`)
      if (!grantNames.has(name) && !blanketGrant) problems.push(`create table ${name}: no "grant ... on ${name} to service_role" in this file`)
    }
  }

  // ---- functions: revoke execute from public ----
  if (!skip('function')) {
    const revoked = new Set()
    let blanketRevoke = /alter\s+default\s+privileges[^;]*revoke\s+(?:all|execute)[^;]*on\s+functions\s+from[^;]*\bpublic\b/i.test(sql)
    for (const m of sql.matchAll(/\brevoke\s+(?:all|execute)[^;]*?\bon\s+((?:all\s+)?(?:functions|function|routines|routine|procedures|procedure)\b[^;]*?)\s+from\s+([^;]*)/gi)) {
      if (!/\bpublic\b/i.test(m[2]) && !/%[IsL]/.test(m[2])) continue
      if (/^all\s+/i.test(m[1]) || /%[IsL]|\|\|/.test(m[1])) {
        blanketRevoke = true
        continue
      }
      for (const f of m[1].matchAll(new RegExp(String.raw`(${QID})\s*\(`, 'g'))) revoked.add(norm(f[1]))
    }
    const fnRe = new RegExp(String.raw`\bcreate\s+(?:or\s+replace\s+)?(?:function|procedure)\s+(${QID})\s*\(`, 'gi')
    const seen = new Set()
    for (const m of sql.matchAll(fnRe)) {
      const name = norm(m[1])
      if (seen.has(name)) continue
      seen.add(name)
      if (!revoked.has(name) && !blanketRevoke) problems.push(`create function ${name}: no "revoke execute on function ${name}(...) from public" in this file`)
    }
  }

  // ---- views: security_invoker ----
  if (!skip('view')) {
    const invoker = new Set(
      [...sql.matchAll(new RegExp(String.raw`alter\s+view\s+(?:if\s+exists\s+)?(${QID})\s+set\s*\([^)]*security_invoker\s*=?\s*'?(?:on|true)'?`, 'gi'))].map((m) => norm(m[1])),
    )
    const viewRe = new RegExp(String.raw`\bcreate\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:recursive\s+)?view\s+(${QID})([^;]*?)\bas\b`, 'gi')
    const seen = new Set()
    for (const m of sql.matchAll(viewRe)) {
      const name = norm(m[1])
      if (seen.has(name)) continue
      seen.add(name)
      if (/\btemp(orary)?\s+/i.test(m[0].slice(0, 40))) continue
      const inline = /security_invoker\s*=?\s*'?(on|true)'?/i.test(m[2])
      if (!inline && !invoker.has(name)) problems.push(`create view ${name}: no security_invoker = on (inline "with (security_invoker = on)" or "alter view ${name} set (security_invoker = on)")`)
    }
  }
  return problems
}

/** "20261022g_x.sql", "20261025130000_x.sql", "2026-10-22-x.sql" -> 20261022; null if no date. */
function fileDate(name) {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(name)
  return m ? Number(m[1] + m[2] + m[3]) : null
}

/**
 * Is this migration file subject to the rules? Dated names: on/after CUTOFF. Undated numbered names
 * ("0029_x.sql"): only when the repo passes numberedAfter and the number is above it. Anything else is grandfathered.
 */
function isChecked(name, numberedAfter) {
  const d = fileDate(name)
  if (d !== null) return d >= CUTOFF
  const n = /^(\d{1,6})_/.exec(name)
  return n !== null && typeof numberedAfter === 'number' && Number(n[1]) > numberedAfter
}
// ---- end shared logic ----

// ---- runner ----
function main() {
  const failures = []
  let count = 0
  for (const dir of MIGRATION_DIRS) {
    const abs = path.join(REPO, dir)
    if (!fs.existsSync(abs)) continue
    for (const name of fs.readdirSync(abs).sort()) {
      if (!name.toLowerCase().endsWith('.sql') || !isChecked(name, NUMBERED_AFTER)) continue
      count++
      const problems = checkMigrationSql(fs.readFileSync(path.join(abs, name), 'utf8'))
      if (problems.length && !Object.prototype.hasOwnProperty.call(ACKNOWLEDGED, name)) {
        failures.push(dir + '/' + name + '\n' + problems.map((p) => '   - ' + p).join('\n'))
      }
    }
  }
  if (failures.length) {
    console.error('Migration rules broken - see ' + RULES_DOC + '\n' + failures.join('\n'))
    process.exit(1)
  }
  console.log('migration rules: ' + count + ' migration(s) checked, all follow the rules')
}
main()
