// 参数提示回归（LegacySQL ClassifyParamHint 移植）：词法窗口 / exec 与 call 定位 / 目标解析 / 签名模型。
// 运行：node scripts/test-paramhint.mjs

import { classifyParamHint, resolveParamTarget, buildParamHintModel } from '../src/client/paramhint.js'

let passed = 0
let failed = 0
function ok(cond, label) {
  if (cond) passed++
  else { failed++; console.error(`  ✗ ${label}`) }
}
function eq(a, b, label) {
  const good = JSON.stringify(a) === JSON.stringify(b)
  if (!good) { failed++; console.error(`  ✗ ${label}\n      got      ${JSON.stringify(a)}\n      expected ${JSON.stringify(b)}`) }
  else passed++
}

const at = (t) => {
  const pos = t.indexOf('|')
  return classifyParamHint(t.replace('|', ''), pos)
}
const brief = (c) => c && ({ mode: c.mode, db: c.dbPart, schema: c.schema, name: c.name, arg: c.argIndex, after: c.justAfterName })

console.log('■ exec 定位')
eq(brief(at('EXEC dbo.usp_save @id = 1, |')),
  { mode: 'exec', db: null, schema: 'dbo', name: 'usp_save', arg: 1, after: false }, '命名实参第一个逗号后 argIndex=1')
eq(brief(at('EXEC dbo.usp_save |')),
  { mode: 'exec', db: null, schema: 'dbo', name: 'usp_save', arg: 0, after: true }, '名字后空格 → justAfterName')
eq(brief(at('EXEC dbo.usp_save|')),
  { mode: 'exec', db: null, schema: 'dbo', name: 'usp_save', arg: 0, after: true }, '光标贴名字尾 → justAfterName')
eq(brief(at('EXEC @r = dbo.usp_save @id=1,|')),
  { mode: 'exec', db: null, schema: 'dbo', name: 'usp_save', arg: 1, after: false }, '@ret = 前缀跳过')
eq(brief(at('EXEC db.dbo.p 1,|')),
  { mode: 'exec', db: 'db', schema: 'dbo', name: 'p', arg: 1, after: false }, '三段名 db.schema.proc')
eq(brief(at('EXEC [dbo].[my proc] |')),
  { mode: 'exec', db: null, schema: 'dbo', name: 'my proc', arg: 0, after: true }, '括号名含空格')
eq(brief(at('EXEC [dbo].[p]]x] |')),
  { mode: 'exec', db: null, schema: 'dbo', name: 'p]x', arg: 0, after: true }, '括号名 ]] 转义')
eq(brief(at("EXEC p @a = 'x,y', |")),
  { mode: 'exec', db: null, schema: null, name: 'p', arg: 1, after: false }, "字符串内逗号不计")
eq(brief(at('EXEC p @a = (1, 2), |')),
  { mode: 'exec', db: null, schema: null, name: 'p', arg: 1, after: false }, '嵌套括号内逗号不计')
eq(brief(at('EXEC p @a = 1 -- note|')),
  { mode: 'exec', db: null, schema: null, name: 'p', arg: 0, after: false }, '行注释不截断实参区')
eq(brief(at('EXEC p -- note|')),
  { mode: 'exec', db: null, schema: null, name: 'p', arg: 0, after: true }, '名字后行注释 → justAfterName')
eq(brief(at('/* a /* b */ c */ EXEC p |')),
  { mode: 'exec', db: null, schema: null, name: 'p', arg: 0, after: true }, '嵌套块注释跳过')
eq(at('EXEC p 1,\n2|'), null, 'exec 实参跨行 → 不出提示')
eq(at('EXEC p (\n1|'), null, 'exec 括号实参跨行 → 不出提示')
eq(at("SELECT 'abc|"), null, '未闭合字符串内 → 不出提示')
eq(at('EXEC |'), null, '只有 EXEC 无名字 → 不出提示')
eq(at('EXEC @p |'), null, '@变量过程名不出提示')
eq(at('SELECT *|'), null, '普通语句不误报')

console.log('■ call 定位')
eq(brief(at('SELECT dbo.fn_goods(1, |')),
  { mode: 'call', db: null, schema: 'dbo', name: 'fn_goods', arg: 1, after: false }, '函数实参 argIndex')
eq(brief(at('SELECT dbo.fn_goods(|')),
  { mode: 'call', db: null, schema: 'dbo', name: 'fn_goods', arg: 0, after: false }, '刚开括号 argIndex=0')
eq(brief(at('SELECT dbo.fn_goods(\n  1,\n  |')),
  { mode: 'call', db: null, schema: 'dbo', name: 'fn_goods', arg: 1, after: false }, 'call 实参允许跨行')
eq(brief(at('EXEC p dbo.fn(1,|')),
  { mode: 'call', db: null, schema: 'dbo', name: 'fn', arg: 1, after: false }, '最内层调用优先')
eq(brief(at('SELECT [dbo].[fn x](1,|')),
  { mode: 'call', db: null, schema: 'dbo', name: 'fn x', arg: 1, after: false }, '括号名调用')
eq(brief(at('SELECT db.dbo.fn(1,|')),
  { mode: 'call', db: 'db', schema: 'dbo', name: 'fn', arg: 1, after: false }, '三段函数名')
eq(at('SELECT dbo.fn(1)|'), null, '调用已闭括号 → 不出提示')
eq(at('SELECT COUNT(|'), null, '系统函数（关键字）不出提示')
eq(at('SELECT * FROM t WHERE (a = 1|'), null, '普通括号前是关键字 → 不出提示')
eq(at('SELECT 1.5 (|'), null, '点前不是名字 → 不出提示')
eq(at('SELECT a.b.c.d(|'), null, '超过三段名 → 不出提示')
eq(brief(at('SELECT fn(1); EXEC p |')),
  { mode: 'exec', db: null, schema: null, name: 'p', arg: 0, after: true }, '分号后 exec 正常')

console.log('■ 窗口与前缀')
{
  const prefixed = ' '.repeat(3000) + 'EXEC p '
  eq(brief(classifyParamHint(prefixed, prefixed.length)), { mode: 'exec', db: null, schema: null, name: 'p', arg: 0, after: true }, '2048 窗口外内容不影响')
  const longArgs = 'EXEC p ' + Array.from({ length: 40 }, (_, i) => `@p${i} = ${i}`).join(', ') + ', '
  eq(classifyParamHint(longArgs, longArgs.length)?.argIndex, 40, '多参数逗号计数')
}

console.log('■ 目标解析')
{
  const catalog = {
    database: 'dc_system',
    connected: true,
    objects: [
      { schema_name: 'dbo', name: 'usp_save', kind: 'proc' },
      { schema_name: 'dbo', name: 'fn_total', kind: 'func' },
      { schema_name: 'dbo', name: 'fn_goods', kind: 'tvf' },
      { schema_name: 'dbo', name: 'Orders', kind: 'table' },
    ],
  }
  const ctx = (over) => ({ mode: 'call', dbPart: null, schema: null, name: 'usp_save', nameStart: 0, argIndex: 0, justAfterName: false, ...over })
  eq(resolveParamTarget(ctx(), catalog), { schema: 'dbo', name: 'usp_save', kind: 'proc' }, '无 schema 按名命中')
  eq(resolveParamTarget(ctx({ schema: 'dbo' }), catalog), { schema: 'dbo', name: 'usp_save', kind: 'proc' }, 'schema 限定命中')
  eq(resolveParamTarget(ctx({ schema: 'x' }), catalog), null, 'schema 不符 → null')
  eq(resolveParamTarget(ctx({ name: 'Orders' }), catalog), null, '表不是例程 → null')
  eq(resolveParamTarget(ctx({ dbPart: 'other' }), catalog), null, '跨库 → null')
  eq(resolveParamTarget(ctx({ dbPart: 'DC_SYSTEM' }), catalog), { schema: 'dbo', name: 'usp_save', kind: 'proc' }, '同库大小写不敏感')
  eq(resolveParamTarget(ctx(), { ...catalog, connected: false }), null, '未连接 → null')
  eq(resolveParamTarget(ctx({ name: 'fn_goods' }), catalog).kind, 'tvf', 'TVF 可解析')
}

console.log('■ 签名模型')
{
  const target = { schema: 'dbo', name: 'fn_total', kind: 'func' }
  const params = [
    { name: '@qty', type: 'int' },
    { name: '@price', type: 'decimal(18,2)', out: true },
    { name: '', type: 'decimal(18,2)', ret: true },
  ]
  const m = buildParamHintModel({ mode: 'call', argIndex: 1 }, target, params)
  eq(m.name, 'dbo.fn_total', '模型名 schema.name')
  eq(m.labels, ['@qty int', '@price decimal(18,2) OUT'], '标签：类型 + OUT，过滤 ret')
  eq(m.index, 1, '当前参数 index')
  eq(m.meta, '函数 · dbo · 2 参数 · → 返回 decimal(18,2)', 'call 模式带返回类型')
  eq(m.empty, false, '非空')
  const me = buildParamHintModel({ mode: 'exec', argIndex: 0 }, { schema: 'dbo', name: 'p', kind: 'proc' }, [{ name: '', type: 'int', ret: true }])
  eq([me.meta, me.empty, me.index], ['存储过程 · dbo · 0 参数', true, -1], '零参过程：exec 不显示返回')
  const clamp = buildParamHintModel({ mode: 'call', argIndex: 9 }, target, params)
  eq(clamp.index, 1, 'argIndex 越界钳到末参')
  const early = buildParamHintModel({ mode: 'call', argIndex: 0 }, { schema: null, name: 'p', kind: 'tvf' }, [])
  eq(early.name, 'p', '无 schema 名称不前缀')
}

console.log(`\n${failed === 0 ? '✓' : '✗'} paramhint: ${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
