// Lists translation keys used in t()/tr() calls and reports the ones missing from src/shared/i18n.en.ts.
// Usage: node scripts/i18n-check.cjs [--json]   (exit code 1 when something is missing)
const ts = require('typescript')
const fs = require('fs')
const path = require('path')
const root = path.resolve(__dirname, '..')
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !p.includes(`${path.sep}mock${path.sep}`) && !/i18n(\.en)?\.ts$/.test(e.name)) out.push(p)
  }
  return out
}
const keys = new Map()
for (const file of walk(path.join(root, 'src'))) {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && (n.expression.text === 't' || n.expression.text === 'tr') && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
      const k = n.arguments[0].text
      if (!keys.has(k)) keys.set(k, path.relative(root, file))
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
}
const enSrc = fs.readFileSync(path.join(root, 'src/shared/i18n.en.ts'), 'utf8')
const en = new Function(`${enSrc.replace(/export const EN: Record<string, string> =/, 'return')}`)()
const missing = [...keys.keys()].filter((k) => !(k in en))
const unused = Object.keys(en).filter((k) => !keys.has(k))
if (process.argv.includes('--json')) console.log(JSON.stringify(missing.map((k) => [keys.get(k), k]), null, 1))
else {
  console.log(`keys: ${keys.size}, translated: ${keys.size - missing.length}, missing: ${missing.length}, unused: ${unused.length}`)
  for (const k of missing.slice(0, 20)) console.log(`  missing: ${k}  (${keys.get(k)})`)
}
process.exit(missing.length ? 1 : 0)
