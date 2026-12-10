// 代码片段 / 常用对象优先 / 设置存储 回归：LegacySQL SqlSnippetEngine 与 SqlPaneSettingsStore 夹具。
import { SNIPPETS, instantiateSnippet, snippetCandidates } from '../src/client/snippets.js'
import { orderAndCap } from '../src/client/complete.js'
import { getSettings, updateSettings, editorFontStack, DEFAULT_SETTINGS } from '../src/client/settings.js'

let n = 0
function eq(got, want, label) {
  const g = JSON.stringify(got)
  const w = JSON.stringify(want)
  if (g !== w) throw new Error(`✗ ${label}\n  got:  ${g}\n  want: ${w}`)
  n++
}
function ok(cond, label) {
  if (!cond) throw new Error(`✗ ${label}`)
  n++
}

// ── 片段候选：长度 ≥2、与触发词精确相等（大小写不敏感、[ 前缀剥除）──
eq(snippetCandidates('ssf').map((d) => d.id), ['ssf'], 'ssf 命中')
eq(snippetCandidates('SSF').map((d) => d.id), ['ssf'], '大小写不敏感')
eq(snippetCandidates('[ssf').map((d) => d.id), ['ssf'], '[ 前缀剥除')
eq(snippetCandidates('s'), [], '单字符不弹')
eq(snippetCandidates('ssff'), [], '非精确不弹')
eq(snippetCandidates(''), [], '空前缀不弹')

// ── 实例化：${n:默认}/$n/$0；重复编号只在首个出现处停靠 ──
{
  const inst = instantiateSnippet(SNIPPETS.find((d) => d.id === 'ssf'))
  eq(inst.text, 'SELECT *\nFROM dbo.Table\nWHERE 1 = 1', 'ssf 文本')
  eq(inst.stops.length, 2, 'ssf 停靠位数')
  eq(inst.text.slice(inst.stops[0].from, inst.stops[0].to), 'dbo.Table', '停靠位 1=表名')
  eq(inst.text.slice(inst.stops[1].from, inst.stops[1].to), '1 = 1', '停靠位 2=条件')
  eq(inst.finalCaret, inst.text.length, '$0 落在文本末尾')
}
{
  const inst = instantiateSnippet(SNIPPETS.find((d) => d.id === 'cte'))
  eq(inst.stops.length, 3, 'cte：重复 $1 只建一个停靠位')
  eq(inst.text.split('cte').length - 1, 2, 'cte 文本保留两处引用')
}
{
  const inst = instantiateSnippet(SNIPPETS.find((d) => d.id === 'ssf'), '\r\n')
  ok(inst.text.includes('\r\n') && !/[^\r]\n/.test(inst.text), 'CRLF 归一')
  eq(inst.text.slice(inst.stops[0].from, inst.stops[0].to), 'dbo.Table', 'CRLF 下停靠位偏移仍准确')
}
for (const def of SNIPPETS) {
  const inst = instantiateSnippet(def)
  ok(inst.stops.every((s, i) => s.from <= s.to && (i === 0 || inst.stops[i - 1].to <= s.from)), `${def.id} 停靠位有序不重叠`)
  ok(inst.finalCaret >= 0 && inst.finalCaret <= inst.text.length, `${def.id} 最终光标合法`)
}

// ── 常用对象优先：历史频度只在对象组内加权，不压关键字档 ──
{
  const list = () => [
    { title: 'T_Order', kind: 'table' },
    { title: 'T_OrderLine', kind: 'table' },
    { title: 'T_Customer', kind: 'table' },
    { title: 'SELECT', kind: 'keyword' },
  ]
  const rank = (t) => ({ T_ORDERLINE: 9, T_ORDER: 5 }[String(t).toUpperCase()] ?? 0)
  const on = orderAndCap(list(), 'T_O', rank)
  eq(on[0].title, 'T_OrderLine', '频度高者排前')
  eq(on[1].title, 'T_Order', '频度次之')
  const off = orderAndCap(list(), 'T_O')
  eq(off[0].title, 'T_Order', '无频度=短名优先（旧顺序）')
}

// ── 设置存储：归一/边界/字体栈 ──
eq(getSettings().fontFamily, 'Cascadia Mono', '默认字体')
eq(getSettings().fontSize, 13, '默认字号')
ok(getSettings().echo && getSettings().completion && getSettings().rankByUsage && getSettings().hover && getSettings().snippets && getSettings().lint, '默认全开')
updateSettings({ fontSize: 100 })
eq(getSettings().fontSize, 28, '字号上限 28')
updateSettings({ fontSize: 7 })
eq(getSettings().fontSize, 9, '字号下限 9')
updateSettings({ fontSize: 13.26 })
eq(getSettings().fontSize, 13.5, '字号 0.5 步进')
updateSettings({ fontFamily: '  "" ;  ' })
eq(getSettings().fontFamily, 'Cascadia Mono', '非法字体名回落默认')
ok(!editorFontStack('Consolas').includes(`'Consolas'`), '字体栈去重')
eq(editorFontStack('微软雅黑').startsWith('"微软雅黑"'), true, '字体栈首选字体在首位')
updateSettings({ ...DEFAULT_SETTINGS })

console.log(`\n${n} 通过, 0 失败`)
