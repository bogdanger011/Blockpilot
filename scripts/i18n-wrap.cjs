// Wraps Russian string literals / JSX text in t('...') calls (TypeScript AST, text edits keep formatting).
// Usage: node scripts/i18n-wrap.cjs [--dry] <files...>   → prints keys as JSON when --dry.
const ts = require('typescript')
const fs = require('fs')
const path = require('path')
const CYR = /[А-Яа-яЁё]/
const dry = process.argv.includes('--dry')
const files = process.argv.slice(2).filter((a) => a !== '--dry')
const allKeys = new Map()

function importPathFor(file) {
  const shared = path.resolve(__dirname, '../src/shared')
  if (path.resolve(file).startsWith(shared)) return './i18n'
  return '@shared/i18n'
}

for (const file of files) {
  const src = fs.readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const edits = []
  const addKey = (k) => allKeys.set(k, (allKeys.get(k) || 0) + 1)

  function isInsideT(node) {
    const p = node.parent
    return p && ts.isCallExpression(p) && ts.isIdentifier(p.expression) && (p.expression.text === 't' || p.expression.text === 'tr')
  }
  function skip(node) {
    const p = node.parent
    if (!p) return true
    if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p)) return true
    if (ts.isPropertyAssignment(p) && p.name === node) return true
    if (ts.isLiteralTypeNode(p)) return true
    if (ts.isElementAccessExpression(p) && p.argumentExpression === node) return true
    if (isInsideT(node)) return true
    return false
  }

  function visit(node) {
    if (ts.isJsxText(node) && CYR.test(node.text)) {
      const raw = node.getFullText()
      const lead = raw.match(/^\s*/)[0]
      const trail = raw.match(/\s*$/)[0]
      const core = raw
        .trim()
        .replace(/\s*\n\s*/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, '\u00a0')
        .replace(/&amp;/g, '&')
      addKey(core)
      edits.push({ start: node.getFullStart(), end: node.getEnd(), text: `${lead}{t(${JSON.stringify(core)})}${trail}` })
      return
    }
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && CYR.test(node.text) && !skip(node)) {
      addKey(node.text)
      const call = `t(${JSON.stringify(node.text)})`
      const inAttr = node.parent && ts.isJsxAttribute(node.parent)
      edits.push({ start: node.getStart(), end: node.getEnd(), text: inAttr ? `{${call}}` : call })
      return
    }
    if (ts.isTemplateExpression(node) && (CYR.test(node.head.text) || node.templateSpans.some((s) => CYR.test(s.literal.text))) && !skip(node)) {
      let key = node.head.text
      const args = []
      node.templateSpans.forEach((s, i) => {
        key += `{${i}}` + s.literal.text
        args.push(s.expression.getText(sf))
      })
      addKey(key)
      edits.push({ start: node.getStart(), end: node.getEnd(), text: `t(${JSON.stringify(key)}, ${args.join(', ')})` })
      return // nested templates inside expressions are left as they are
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  if (dry || edits.length === 0) continue
  edits.sort((a, b) => b.start - a.start)
  let out = src
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end)
  if (!/import \{[^}]*\bt\b[^}]*\} from '(@shared\/i18n|\.\/i18n)'/.test(out)) {
    // insert after the last top-level import
    const lines = out.split('\n')
    let last = -1
    for (let i = 0; i < lines.length; i++) if (/^import /.test(lines[i])) last = i
    let j = last
    while (j >= 0 && j < lines.length && !/from ['"][^'"]+['"]\s*;?\s*$/.test(lines[j]) && !/^import ['"]/.test(lines[j])) j++
    lines.splice(j + 1, 0, `import { t } from '${importPathFor(file)}'`)
    out = lines.join('\n')
  }
  fs.writeFileSync(file, out)
  console.error(`${file}: ${edits.length} strings`)
}
if (dry) console.log(JSON.stringify([...allKeys.keys()], null, 1))
