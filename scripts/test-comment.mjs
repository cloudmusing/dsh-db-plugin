// 行注释回归：LegacySQL SqlLineCommentTests 夹具 + 工具栏 comment/uncomment 独立模式。
import { planLineComments, applyLineCommentEdits } from '../src/client/linecomment.js'

let n = 0
function run(text, from, to, mode = 'toggle') {
  const p = planLineComments(text, from, to, mode)
  return p ? applyLineCommentEdits(text, p.edits) : null
}
function eq(got, want, label) {
  if (got !== want) throw new Error(`✗ ${label}\n  got:  ${JSON.stringify(got)}\n  want: ${JSON.stringify(want)}`)
  n++
}

const t1 = '    SELECT 1;\r\nSELECT 2;'
eq(run(t1, 10, 10), '    --SELECT 1;\r\nSELECT 2;', '光标行：缩进后插 --，其他行不动')
{
  const p = planLineComments(t1, 10, 10)
  if (p.from !== 12 || p.to !== 12) throw new Error(`✗ 光标映射：${p.from},${p.to}`)
  n++
}

{
  const once = planLineComments('\tSELECT 1;', 5, 5)
  const onceText = applyLineCommentEdits('\tSELECT 1;', once.edits)
  eq(onceText, '\t--SELECT 1;', '单行注释')
  const twice = planLineComments(onceText, once.from, once.to)
  eq(applyLineCommentEdits(onceText, twice.edits), '\tSELECT 1;', '再切换=还原文本')
  eq(twice.from, 5, '再切换=还原光标')
}

eq(run('SELECT 1;\r\n\r\n  SELECT 2;', 0, 24), '--SELECT 1;\r\n\r\n  --SELECT 2;', '多行选区：空行不碰')
eq(run('SELECT 1;\r\nSELECT 2;', 3, 20), '--SELECT 1;\r\n--SELECT 2;', '跨行选区整行注释')

{
  const p = planLineComments('SELECT 1;\r\nSELECT 2;', 3, 20)
  if (p.from !== 5 || p.to !== 24) throw new Error(`✗ 选区映射：${p.from},${p.to}`)
  n++
}

eq(run('-- SELECT 1;\r\n--SELECT 2;', 0, 23), 'SELECT 1;\r\nSELECT 2;', '全已注释：去掉 -- 和一个空格')
eq(run('--SELECT 1;\r\nSELECT 2;', 0, 23), '----SELECT 1;\r\n--SELECT 2;', '混排=全当未注释，逐行补 --')
eq(run('SELECT 1;\r\nSELECT 2;', 0, 11), '--SELECT 1;\r\nSELECT 2;', '选区终点恰在行首：不含下一行')
eq(run('  \r\n\t\r\n', 0, 0), null, '全空行无可注释内容')
eq(run('', 0, 0), null, '空文本')
eq(run('   ', 1, 1), null, '纯空白')
eq(run('SELECT 1;\nSELECT 2;', 0, 19), '--SELECT 1;\n--SELECT 2;', 'LF 换行保留')

eq(run('--SELECT 1;\r\nSELECT 2;', 0, 23, 'comment'), '----SELECT 1;\r\n--SELECT 2;', '注释按钮：已注释行再加一层')
eq(run('-- SELECT 1;\r\nSELECT 2;\r\n  --SELECT 3;', 0, 38, 'uncomment'), 'SELECT 1;\r\nSELECT 2;\r\n  SELECT 3;', '反注释按钮：只取消已注释行，缩进保留')
eq(run('SELECT 1;\r\nSELECT 2;', 0, 19, 'uncomment'), null, '反注释按钮：无 -- 时不动')
eq(run('-- SELECT 1;', 0, 12, 'uncomment'), 'SELECT 1;', '反注释：吃掉 -- 后一个空格')


// ── 方言注释符（P3）：mysql='#'（MySQL 的 -- 必须后跟空格才算注释，--xxx 是表达式）；
//    postgres 与 mssql 同为 '--' ──
{
  const runD = (text, from, to, mode, dialect) => {
    const p = planLineComments(text, from, to, mode, dialect)
    return p ? applyLineCommentEdits(text, p.edits) : null
  }
  const t = '    SELECT 1;\nSELECT 2;'
  eq(runD(t, 4, 4, 'toggle', 'mysql'), '    #SELECT 1;\nSELECT 2;', 'mysql：插 #（缩进后）')
  eq(runD(t, 4, 4, 'toggle', 'postgres'), '    --SELECT 1;\nSELECT 2;', 'postgres：与 mssql 同 --')
  eq(runD('    #SELECT 1;', 4, 4, 'toggle', 'mysql'), '    SELECT 1;', 'mysql：# 剥离')
  eq(runD('    # SELECT 1;', 4, 4, 'toggle', 'mysql'), '    SELECT 1;', 'mysql：# + 空格一并剥')
  eq(runD('#a\n#b', 0, 6, 'toggle', 'mysql'), 'a\nb', 'mysql：整块 toggle 反注释')
  eq(runD('--a\n--b', 0, 8, 'toggle', 'postgres'), 'a\nb', 'postgres：整块 toggle 反注释')
  // mssql 缺省 dialect 参数（旧调用点零迁移）由上方既有用例锁定
}

console.log(`test-comment: ${n} 项全部通过`)
