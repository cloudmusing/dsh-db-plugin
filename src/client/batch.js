// 批切分执行支持：宿主执行整篇/选区时按 T-SQL 批界（GO/;）切分逐批执行。
// scanBoundaries 语义：GO 词与 ; 是批界，空行是排版（treescope 同口径）。
// 执行语义对齐 SSMS：GO 分隔的批次各自独立执行（服务端逐批发）；同批内的 ; 只是
// 语句分隔不切执行单元。故切分只用 GO 边界（; 不切），保持与 SSMS 行为一致。
//
// ⚠ 执行路径**已不在这里**（2026-12-03）：宿主侧 src/shared/gobatch.js 才是权威实现
// （词法掩码含 "…"、嵌套块注释，批起始行回填错误行号，逐批 execSqlBatch）。本模块目前无
// 任何调用点，仅保留给客户端批界提示类功能复用；新增执行相关逻辑请直接引 shared 版本。

/**
 * 按执行单元切分：GO 分批（返回 [{text, isGo}]——isGo=true 表示 GO 自身行）。
 * 选区模式：只切选区内的 GO；选区外不管。
 */
export function splitBatches(sql) {
  if (!sql || !sql.trim()) return []
  const units = []
  const n = sql.length
  let i = 0
  let depth = 0
  let start = 0
  const isWordChar = (c) => /[A-Za-z0-9_@#$]/.test(c)

  while (i < n) {
    const c = sql[i]
    // 跳串/注释/括号名（不计深度——GO 在字符串里不是批界）
    if (c === '-' && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n') i++; continue }
    if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue }
    if (c === "'") { i++; while (i < n) { if (sql[i] === "'") { if (sql[i + 1] === "'") i += 2; else { i++; break } } else i++ } continue }
    if (c === '[') { i++; while (i < n) { if (sql[i] === ']') { if (sql[i + 1] === ']') i += 2; else { i++; break } } else i++ } continue }
    if (c === '(') { depth++; i++; continue }
    if (c === ')') { if (depth > 0) depth--; i++; continue }
    if (depth > 0) { i++; continue }
    // GO 词（前后词边界；GO 后到行尾可有整数参数——GO 5——一并吃进 GO 单元）
    if ((c === 'G' || c === 'g') && sql.slice(i, i + 2).toUpperCase() === 'GO'
      && (i === 0 || !isWordChar(sql[i - 1])) && (i + 2 >= n || !isWordChar(sql[i + 2]))) {
      let j = i + 2
      // GO 后随整数参数
      let k = j
      while (k < n && /[ \t]/.test(sql[k])) k++
      let m = k
      while (m < n && /[0-9]/.test(sql[m])) m++
      if (m > k) j = m
      // 吃掉 GO 后行内空白
      while (j < n && /[ \t\r]/.test(sql[j])) j++
      if (j < n && sql[j] === '\n') j++
      const before = sql.slice(start, i)
      if (before.trim()) units.push({ text: before, isGo: false })
      units.push({ text: sql.slice(i, j).trim(), isGo: true })
      start = j
      i = j
      continue
    }
    i++
  }
  const tail = sql.slice(start)
  if (tail.trim()) units.push({ text: tail, isGo: false })
  return units
}

/**
 * 执行计划展开：units → 执行序列 [{sql, batchIndex, isGo}]——GO 单元不产生执行语句，
 * 但递增 batchIndex（影响 @@ERROR/行数重置语义由服务端处理，这里只编号）。
 * dropGoSeparator=true 时返回不含 GO 行的纯语句列表（宿主逐条发执行）。
 */
export function executableStatements(sql, { dropGoSeparator = true } = {}) {
  const units = splitBatches(sql)
  const out = []
  let batchIndex = 0
  for (const u of units) {
    if (u.isGo) {
      if (!dropGoSeparator) out.push({ sql: u.text, batchIndex, isGo: true })
      batchIndex++
      continue
    }
    out.push({ sql: u.text, batchIndex, isGo: false })
  }
  return out
}
