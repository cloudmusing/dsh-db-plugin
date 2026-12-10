// 大文档 lint 降载：>128KB 只查视口覆盖的批（仅语法层）；小文档三层口径不变。
import assert from 'node:assert/strict'
import { syntaxDiagnostics, makeLintSource } from '../src/client/lint.js'

// 两个带语法错误的批（GO 分界）：只给某段视口范围时，只应报与该范围相交的批
const b1 = 'SELECT * FROM t WHERE 1 = ;\nGO\n'
const b2 = 'SELECT * FROM u WHERE 1 = ;\n'
const text = b1 + b2
const all = syntaxDiagnostics(text, -1)
assert.equal(all.length, 2, '两批各一条语法错误')
assert.ok(all[0].from < 27 && all[1].from >= 30, '错误分属两批')

const only2 = syntaxDiagnostics(text, -1, [{ from: 30, to: text.length }])
assert.deepEqual(only2.map((d) => d.from), [all[1].from], '视口只覆盖第二段：只报第二段')

const only1 = syntaxDiagnostics(text, -1, [{ from: 0, to: 27 }])
assert.deepEqual(only1.map((d) => d.from), [all[0].from], '视口只覆盖第一段：只报第一段')

// makeLintSource：小文档走全篇三层（含语义层）
const src = makeLintSource(null)
const mkView = (doc, ranges) => ({
  state: { doc: { toString: () => doc }, selection: { main: { head: 0 } } },
  visibleRanges: ranges,
})
const semText = 'SELECT a.id FROM dbo.t a WHERE zz.id = 1;'
const smallDiags = await src(mkView(semText, [{ from: 0, to: semText.length }]))
assert.ok(smallDiags.some((d) => d.message.includes('未知别名')), '小文档语义层生效')

// makeLintSource：>128KB 视口级——可视批的语法错仍报，语义层不跑
const pad = 'SELECT 1;\n'.repeat(20_000)   // ~200KB
const errText = 'SELECT * FROM u WHERE 1 = ;'
const bigText = pad + errText + '\nGO\n' + semText + '\nGO\n' + pad
assert.ok(bigText.length > 128 * 1024)
const errAt = bigText.indexOf(errText)
const semAt = bigText.indexOf(semText)
const errDiags = await src(mkView(bigText, [{ from: errAt, to: errAt + errText.length }]))
assert.ok(errDiags.length >= 1 && errDiags.every((d) => d.from >= errAt && d.to <= errAt + errText.length), '大文档可视批的语法错仍报')
const semDiags = await src(mkView(bigText, [{ from: semAt, to: semAt + semText.length }]))
assert.ok(!semDiags.some((d) => d.message.includes('未知别名')), '大文档不跑语义层')
const outside = await src(mkView(bigText, [{ from: 0, to: 10 }]))
assert.ok(!outside.some((d) => d.from > 10), '大文档视口外的批不解析')

// >MAX_TREE_DOC（512KB）：完全不 lint
const huge = pad.repeat(4) + semText
assert.ok(huge.length > 512 * 1024)
assert.deepEqual(await src(mkView(huge, [{ from: 0, to: huge.length }])), [])

console.log('test-lint-large: ok')
