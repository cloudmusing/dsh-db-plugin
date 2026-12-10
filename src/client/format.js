// SQL 格式化：逐行移植 LegacySQL SqlFormatService.cs（ScriptDom 词法流 Printer）。
// 关键字/标识符分类与 ScriptDom 保留字表一致（非保留字如 int/count 原样保留大小写），
// 空白、注释、字符串、标识符原样保真；子句/逗号/AND-OR/子查询/CASE/BEGIN-END/CTE/
// MERGE/GO 按 LegacySQL 规则排版；幂等，语法有错也能排版。

export const INDENT = 4

// ScriptDom 保留关键字（GetTokenStream 非 Identifier 的词）——统一大写并参与子句排版
const KEYWORDS = new Set((
  'ADD ALL ALTER AND ANY AS ASC AUTHORIZATION BACKUP BEGIN BETWEEN BREAK BROWSE BULK BY CASCADE ' +
  'CASE CHECK CHECKPOINT CLOSE CLUSTERED COALESCE COLLATE COLUMN COMMIT COMPUTE CONSTRAINT CONTAINS ' +
  'CONTAINSTABLE CONTINUE CONVERT CREATE CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP ' +
  'CURRENT_USER CURSOR DATABASE DBCC DEALLOCATE DECLARE DEFAULT DELETE DENY DESC DISTINCT DISTRIBUTED ' +
  'DOUBLE DROP ELSE END ERRLVL ESCAPE EXCEPT EXEC EXECUTE EXISTS EXIT EXTERNAL FETCH FILE FILLFACTOR FOR ' +
  'FOREIGN FREETEXT FREETEXTTABLE FROM FULL FUNCTION GOTO GRANT GROUP HAVING HOLDLOCK IDENTITY IDENTITYCOL ' +
  'IDENTITY_INSERT IF IN INDEX INNER INSERT INTERSECT INTO IS JOIN KEY KILL LEFT LIKE LINENO MERGE NATIONAL ' +
  'NOCHECK NONCLUSTERED NOT NULL NULLIF OF OFF OFFSETS ON OPEN OPENDATASOURCE OPENQUERY OPENROWSET OPENXML ' +
  'OPTION OR ORDER OUTER OVER PERCENT PIVOT PLAN PRIMARY PRINT PROC PROCEDURE PUBLIC RAISERROR READ READTEXT ' +
  'RECONFIGURE REFERENCES REPLICATION RESTORE RESTRICT RETURN REVERT REVOKE RIGHT ROLLBACK ROWCOUNT ROWGUIDCOL ' +
  'RULE SAVE SCHEMA SELECT SESSION_USER SET SETUSER SHUTDOWN SOME STATISTICS SYSTEM_USER TABLE TABLESAMPLE ' +
  'TEXTSIZE THEN TO TOP TRAN TRANSACTION TRIGGER TRUNCATE TRY_CONVERT TSEQUAL UNION UNIQUE UNPIVOT UPDATE ' +
  'UPDATETEXT USE USER VALUES VARYING VIEW WAITFOR WHEN WHERE WHILE WITH WRITETEXT'
).split(' '))

// LegacySQL TSqlKeywords.Functions：这些词后的 "(" 紧贴，不留空格
const FUNCTIONS = new Set((
  'COUNT SUM AVG MIN MAX CAST CONVERT COALESCE NULLIF ISNULL GETDATE GETUTCDATE SYSDATETIME SYSUTCDATETIME ' +
  'DATEADD DATEDIFF DATEPART DATENAME YEAR MONTH DAY LEN DATALENGTH LEFT RIGHT SUBSTRING CHARINDEX PATINDEX ' +
  'REPLACE STUFF LTRIM RTRIM UPPER LOWER TRIM CONCAT STRING_AGG FORMAT ROW_NUMBER RANK DENSE_RANK NTILE LAG ' +
  'LEAD FIRST_VALUE LAST_VALUE NEWID ABS ROUND FLOOR CEILING POWER SQRT SIGN IIF CHOOSE TRY_CAST TRY_CONVERT ' +
  'OBJECT_ID OBJECT_NAME DB_ID DB_NAME SCHEMA_NAME COL_LENGTH COLUMNPROPERTY SERVERPROPERTY SESSION_USER ' +
  'SYSTEM_USER USER_NAME CURRENT_USER SUSER_SNAME IDENT_CURRENT SCOPE_IDENTITY @@IDENTITY @@ROWCOUNT ' +
  '@@ERROR @@VERSION'
).split(' '))

// LegacySQL TSqlKeywords.Set：一元 +/- 上下文判定用（OrdinalIgnoreCase）
const KEYWORD_SET = new Set((
  'SELECT FROM WHERE GROUP BY HAVING ORDER INSERT INTO VALUES UPDATE SET DELETE MERGE OUTPUT TOP DISTINCT ' +
  'ALL AS WITH UNION EXCEPT INTERSECT CROSS OUTER APPLY PIVOT UNPIVOT OVER PARTITION ROWS RANGE CURRENT ROW ' +
  'FETCH OFFSET ONLY DECLARE EXECUTE EXEC IF ELSE WHILE BEGIN END TRY CATCH THROW RETURN BREAK CONTINUE ' +
  'WAITFOR DELAY GOTO PRINT RAISERROR CREATE ALTER DROP TABLE VIEW INDEX PROCEDURE PROC FUNCTION TRIGGER ' +
  'SCHEMA DATABASE SEQUENCE TYPE SYNONYM CONSTRAINT PRIMARY KEY UNIQUE FOREIGN REFERENCES CHECK DEFAULT ' +
  'IDENTITY COLLATE ON OFF ADD COLUMN GO JOIN INNER LEFT RIGHT FULL OUTER AND OR NOT NULL IS IN LIKE BETWEEN ' +
  'EXISTS CASE WHEN THEN ANY SOME INT INTEGER BIGINT SMALLINT TINYINT BIT DECIMAL NUMERIC FLOAT REAL MONEY ' +
  'SMALLMONEY CHAR VARCHAR NCHAR NVARCHAR TEXT NTEXT DATE TIME DATETIME DATETIME2 SMALLDATETIME ' +
  'DATETIMEOFFSET BINARY VARBINARY IMAGE UNIQUEIDENTIFIER XML SQL_VARIANT ROWVERSION TIMESTAMP CURSOR COUNT ' +
  'SUM AVG MIN MAX CAST CONVERT COALESCE NULLIF ISNULL GETDATE GETUTCDATE SYSDATETIME SYSUTCDATETIME DATEADD ' +
  'DATEDIFF DATEPART DATENAME YEAR MONTH DAY LEN DATALENGTH LEFT RIGHT SUBSTRING CHARINDEX PATINDEX REPLACE ' +
  'STUFF LTRIM RTRIM UPPER LOWER TRIM CONCAT STRING_AGG FORMAT ROW_NUMBER RANK DENSE_RANK NTILE LAG LEAD ' +
  'FIRST_VALUE LAST_VALUE NEWID ABS ROUND FLOOR CEILING POWER SQRT SIGN IIF CHOOSE TRY_CAST TRY_CONVERT ' +
  'OBJECT_ID OBJECT_NAME DB_ID DB_NAME SCHEMA_NAME COL_LENGTH COLUMNPROPERTY SERVERPROPERTY SESSION_USER ' +
  'SYSTEM_USER USER_NAME CURRENT_USER SUSER_SNAME IDENT_CURRENT SCOPE_IDENTITY @@IDENTITY @@ROWCOUNT ' +
  '@@ERROR @@VERSION ASC DESC OPTION RECOMPILE NOLOCK READUNCOMMITTED READCOMMITTED REPEATABLEREAD ' +
  'SERIALIZABLE SNAPSHOT ROWGUID NOCOUNT NOCOMPRESS STATISTICS GRANT REVOKE DENY TRUNCATE USE OPENROWSET ' +
  'OPENQUERY OPENDATASOURCE OPENXML OPENJSON FOR PATH AUTO RAW EXPLICIT JSON TIES PERCENT COMPUTE ROLLUP ' +
  'CUBE GROUPING SETS SPARSE FILESTREAM TRUNCATE_TABLE NATIONAL QUOTED_IDENTIFIER ANSI_NULLS TRANSACTION ' +
  'COMMIT ROLLBACK SAVE WORK TRAN'
).split(' '))

function countNl(text) {
  let n = 0
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') n++
  return n
}

// ScriptDom 行号：\r、\n、\r\n 都算一行（C# _prevLine 只数 \n，两处语义分开）
function countBreaks(text) {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\n') n++
    else if (ch === '\r') { n++; if (text[i + 1] === '\n') i++ }
  }
  return n
}

function isWord(text) {
  if (!text) return false
  if (!/[\p{L}_]/u.test(text[0])) return false
  for (let i = 1; i < text.length; i++) if (!/[\p{L}\p{N}_$#]/u.test(text[i])) return false
  return true
}

function isWordStart(ch) { return /[\p{L}_#]/u.test(ch) }
function isWordPart(ch) { return /[\p{L}\p{N}_$#]/u.test(ch) }

// ── 词法器（对齐 ScriptDom GetTokenStream 的 token 形态与行号） ──

// 未闭合返回 -1：ScriptDom 遇未闭合串/括号/引号会丢弃该 token 并终止 token 流
function scanDelimited(sql, start, close) {
  const n = sql.length
  let j = start + 1
  while (j < n) {
    if (sql[j] === close) {
      if (sql[j + 1] === close) { j += 2; continue }
      return j + 1
    }
    j++
  }
  return -1
}

function atLineStart(sql, i) {
  const ls = sql.lastIndexOf('\n', i - 1) + 1
  for (let k = ls; k < i; k++) if (!/\s/.test(sql[k])) return false
  return true
}

function lex(sql) {
  const toks = []
  const n = sql.length
  let i = 0
  let line = 1
  while (i < n) {
    const c = sql[i]
    if (c === '\r') { line++; i++; if (sql[i] === '\n') i++; continue }
    if (c === '\n') { line++; i++; continue }
    if (/\s/.test(c)) { i++; continue }
    const ln = line

    if (c === '-' && sql[i + 1] === '-') {
      let j = i
      while (j < n && sql[j] !== '\n' && sql[j] !== '\r') j++
      toks.push({ kind: 'comment', text: sql.slice(i, j), line: ln })
      i = j
      continue
    }
    if (c === '/' && sql[i + 1] === '*') {
      let j = i + 2
      let depth = 1
      while (j < n) {
        if (sql[j] === '/' && sql[j + 1] === '*') { depth++; j += 2; continue }
        if (sql[j] === '*' && sql[j + 1] === '/') { depth--; j += 2; if (depth === 0) break; continue }
        j++
      }
      if (depth > 0) break   // 未闭合块注释：ScriptDom 丢弃并终止 token 流
      const text = sql.slice(i, j)
      toks.push({ kind: 'comment', text, line: ln })
      line += countBreaks(text)
      i = j
      continue
    }
    if ((c === 'N' || c === 'n') && sql[i + 1] === "'") {
      const j = scanDelimited(sql, i + 1, "'")
      if (j < 0) break
      const text = sql.slice(i, j)
      toks.push({ kind: 'str', text, line: ln })
      line += countBreaks(text)
      i = j
      continue
    }
    if (c === "'") {
      const j = scanDelimited(sql, i, "'")
      if (j < 0) break
      const text = sql.slice(i, j)
      toks.push({ kind: 'str', text, line: ln })
      line += countBreaks(text)
      i = j
      continue
    }
    if (c === '[') {
      const j = scanDelimited(sql, i, ']')
      if (j < 0) break
      const text = sql.slice(i, j)
      toks.push({ kind: 'quoted', text, line: ln })
      line += countBreaks(text)
      i = j
      continue
    }
    if (c === '"') {
      const j = scanDelimited(sql, i, '"')
      if (j < 0) break
      const text = sql.slice(i, j)
      toks.push({ kind: 'raw', text, line: ln })
      line += countBreaks(text)
      i = j
      continue
    }
    if (c === '@') {
      let j = i + 1
      if (sql[j] === '@') j++
      const start = j
      while (j < n && /[A-Za-z0-9_$#@]/.test(sql[j])) j++
      if (j > start) { toks.push({ kind: 'var', text: sql.slice(i, j), line: ln }); i = j; continue }
      toks.push({ kind: 'op', text: '@', line: ln })
      i++
      continue
    }
    if (c === '$') {
      if (/[0-9]/.test(sql[i + 1] || '')) {
        // ScriptDom Money：$digits[.digits][e[+-]digits]——逗号不做千分位
        let j = i + 1
        while (j < n && /[0-9]/.test(sql[j])) j++
        if (sql[j] === '.') { j++; while (j < n && /[0-9]/.test(sql[j])) j++ }
        if (sql[j] === 'e' || sql[j] === 'E') {
          j++
          if (sql[j] === '+' || sql[j] === '-') j++
          while (j < n && /[0-9]/.test(sql[j])) j++
        }
        toks.push({ kind: 'num', text: sql.slice(i, j), line: ln })
        i = j
        continue
      }
      if (isWordStart(sql[i + 1] || '')) {
        let j = i + 1
        while (j < n && isWordPart(sql[j])) j++
        toks.push({ kind: 'raw', text: sql.slice(i, j), line: ln })
        i = j
        continue
      }
      break   // 裸 $：ScriptDom 中断 token 流
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] || ''))) {
      let j = i
      if (c === '0' && (sql[j + 1] === 'x' || sql[j + 1] === 'X')) {
        j += 2
        while (j < n && /[0-9a-fA-F]/.test(sql[j])) j++
      } else {
        if (sql[j] === '.') j++
        while (j < n && /[0-9]/.test(sql[j])) j++
        if (sql[j] === '.') { j++; while (j < n && /[0-9]/.test(sql[j])) j++ }
        if (sql[j] === 'e' || sql[j] === 'E') {
          let k = j + 1
          if (sql[k] === '+' || sql[k] === '-') k++
          if (/[0-9]/.test(sql[k] || '')) {
            j = k
            while (j < n && /[0-9]/.test(sql[j])) j++
          }
        }
      }
      toks.push({ kind: 'num', text: sql.slice(i, j), line: ln })
      i = j
      continue
    }
    if (isWordStart(c)) {
      let j = i + 1
      while (j < n && isWordPart(sql[j])) j++
      const w = sql.slice(i, j)
      const up = w.toUpperCase()
      if (sql[j] === ':' && sql[j + 1] !== ':' && !KEYWORDS.has(up)) {
        toks.push({ kind: 'raw', text: w + ':', line: ln })   // ScriptDom Label：词后紧跟冒号合成一个 token
        i = j + 1
        continue
      }
      if (up === 'GO' && atLineStart(sql, i)) toks.push({ kind: 'go', text: w, line: ln })
      else toks.push({ kind: KEYWORDS.has(up) ? 'word' : 'ident', text: w, line: ln })
      i = j
      continue
    }
    const two = sql.slice(i, i + 2)
    if (two === '::' || ['+=', '-=', '*=', '/=', '%=', '&=', '|=', '^='].includes(two)) {
      toks.push({ kind: 'op', text: two, line: ln })
      i += 2
      continue
    }
    toks.push({ kind: 'op', text: c, line: ln })
    i++
  }
  return toks
}

// ── 打印器（LegacySQL Printer 逐行对照） ──

function Frame() {
  return { isSub: false, baseIndent: 0, indent: 0, clauseIndent: 0, stmt: '', clause: '', plain: 0, between: false, union: false }
}

const STATEMENT_WORDS = new Set([
  'IF', 'WHILE', 'PRINT', 'RETURN', 'BREAK', 'CONTINUE', 'GOTO', 'WAITFOR', 'THROW', 'RAISERROR',
  'DECLARE', 'EXEC', 'EXECUTE', 'USE', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'GRANT', 'REVOKE',
  'DENY', 'COMMIT', 'ROLLBACK', 'SAVE',
])

class Printer {
  constructor(nl) {
    this.nl = nl
    this.lines = []
    this.line = ''
    this.frames = [Frame()]
    this.blockIndents = []
    this.blockClauseIndents = []
    this.cases = []
    this.indent = 0
    this.needBreak = -1
    this.prevLine = -1
    this.prevText = ''
    this.prevIdentLike = false
    this.lastUnary = false
    this.beginSpecial = false
    this.curTok = null
  }

  get cur() { return this.frames[this.frames.length - 1] }

  print(toks) {
    for (let i = 0; i < toks.length; i++) {
      this.process(toks, i)
      this.prevLine = toks[i].line + countNl(toks[i].text)
    }
    this.flushLine()
    while (this.lines.length > 0 && this.lines[this.lines.length - 1].length === 0) this.lines.pop()
    return this.lines.join(this.nl)
  }

  process(sig, i) {
    const t = sig[i]
    this.curTok = t
    const text = t.text || ''
    const up = text.toUpperCase()

    if (this.needBreak >= 0) { this.break_(this.needBreak); this.needBreak = -1 }

    if (t.kind === 'comment') { this.comment(t); return }
    if (t.kind === 'go') { this.go(t); return }
    if (text === ';') {
      this.emit(';', false, false)
      this.needBreak = this.cur.indent
      this.cur.stmt = ''; this.cur.clause = ''; this.cur.between = false; this.cur.union = false
      this.cases.length = 0
      return
    }
    if (text === '(') { this.openParen(sig, i); return }
    if (text === ')') { this.closeParen(); return }
    if (text === ',') {
      this.emit(',', false, false)
      this.commaBreak()
      return
    }

    if (this.cur.plain === 0 && isWord(text) && this.tryKeyword(up, sig, i)) return
    this.emitDefault(t)
  }

  tryKeyword(up, sig, i) {
    const f = this.cur
    switch (up) {
      case 'SELECT':
        this.break_(f.indent)
        this.emit('SELECT', false, false)
        f.stmt = 'select'; f.clause = 'select'; f.clauseIndent = f.indent
        f.between = false; f.union = false
        return true
      case 'FROM':
        if (f.stmt === 'delete' && f.clause === 'delete') this.emit('FROM', true, false)
        else { this.break_(f.indent); this.emit('FROM', false, false) }
        f.clause = 'from'; f.clauseIndent = f.indent; f.between = false
        return true
      case 'WHERE':
        this.break_(f.indent); this.emit('WHERE', false, false)
        f.clause = 'where'; f.clauseIndent = f.indent; f.between = false
        return true
      case 'HAVING':
        this.break_(f.indent); this.emit('HAVING', false, false)
        f.clause = 'having'; f.clauseIndent = f.indent; f.between = false
        return true
      case 'GROUP':
      case 'ORDER':
        this.break_(f.indent); this.emit(up, false, false)
        f.clause = up === 'GROUP' ? 'group' : 'order'
        f.clauseIndent = f.indent; f.between = false
        return true
      case 'UNION':
      case 'EXCEPT':
      case 'INTERSECT':
        this.break_(f.indent); this.emit(up, false, false)
        f.clause = 'union'; f.clauseIndent = f.indent
        f.between = false; f.union = true
        return true
      case 'JOIN':
        if (isJoinQualifier(this.prevText)) this.emit('JOIN', true, false)
        else { this.break_(f.indent); this.emit('JOIN', false, false) }
        f.clause = 'join'; f.clauseIndent = f.indent; f.between = false
        return true
      case 'INNER':
      case 'LEFT':
      case 'RIGHT':
      case 'FULL':
      case 'CROSS':
        if (isJoinContext(f)) {
          this.break_(f.indent)
          this.emit(up, false, false)
          f.clause = 'from'; f.clauseIndent = f.indent
          return true
        }
        return false
      case 'OUTER':
        this.emit('OUTER', true, false)
        return true
      case 'APPLY':
        if (this.prevText === 'OUTER' || this.prevText === 'CROSS') this.emit('APPLY', true, false)
        else { this.break_(f.indent); this.emit('APPLY', false, false) }
        f.clause = 'join'; f.clauseIndent = f.indent
        return true
      case 'ON':
        if (f.clause === 'from' || f.clause === 'join' || f.stmt === 'merge') {
          this.break_(f.indent + INDENT)
          this.emit('ON', false, false)
          f.clause = 'on'; f.clauseIndent = f.indent + INDENT; f.between = false
          return true
        }
        return false
      case 'AND':
      case 'OR':
        if (f.between) {
          f.between = false
          this.emit(up, true, false)
          return true
        }
        if ((f.clause === 'where' || f.clause === 'having' || f.clause === 'on') && this.cases.length === 0) {
          this.break_(f.clauseIndent + INDENT)
          this.emit(up, false, false)
        } else this.emit(up, true, false)
        return true
      case 'BETWEEN':
        f.between = true
        this.emit('BETWEEN', true, false)
        return true
      case 'CASE':
        this.cases.push({ whenIndent: f.clauseIndent + INDENT * 2, endIndent: f.clauseIndent + INDENT })
        this.emit('CASE', true, false)
        return true
      case 'WHEN':
        if (this.cases.length > 0) {
          this.break_(this.cases[this.cases.length - 1].whenIndent)
          this.emit('WHEN', false, false)
        } else {
          this.break_(f.indent)
          this.emit('WHEN', false, false)
          f.clause = 'when'; f.clauseIndent = f.indent
        }
        return true
      case 'THEN':
        this.emit('THEN', true, false)
        return true
      case 'ELSE':
        if (this.cases.length > 0) {
          this.break_(this.cases[this.cases.length - 1].whenIndent)
          this.emit('ELSE', false, false)
        } else {
          this.break_(f.indent)
          this.emit('ELSE', false, false)
        }
        return true
      case 'END':
        if (this.cases.length > 0) {
          const indent = this.cases.pop().endIndent
          this.break_(indent)
          this.emit('END', false, false)
        } else {
          if (this.blockIndents.length > 0) {
            f.indent = this.blockIndents.pop()
            f.clauseIndent = this.blockClauseIndents.pop()
          }
          this.break_(f.indent)
          this.emit('END', false, false)
          f.clause = ''; f.between = false
        }
        return true
      case 'BEGIN':
        return this.begin(sig, i)
      case 'INSERT':
      case 'UPDATE':
      case 'DELETE':
      case 'MERGE':
        if (f.stmt === 'merge' && up !== 'MERGE') {
          this.break_(f.indent + INDENT)
          this.emit(up, false, false)
          f.clause = up.toLowerCase()
          f.clauseIndent = f.indent + INDENT
          f.between = false
          return true
        }
        this.break_(f.indent); this.emit(up, false, false)
        f.stmt = up.toLowerCase(); f.clause = f.stmt
        f.clauseIndent = f.indent; f.between = false; f.union = false
        return true
      case 'INTO':
        if ((f.stmt === 'insert' || f.stmt === 'merge') && (f.clause === 'insert' || f.clause === 'merge')) {
          this.emit('INTO', true, false)
          f.clause = 'into'
          f.clauseIndent = f.indent
        } else if (f.stmt === 'select') {
          this.break_(f.indent); this.emit('INTO', false, false)
          f.clause = 'into'; f.clauseIndent = f.indent
        } else this.emit('INTO', true, false)
        return true
      case 'VALUES':
        this.break_(f.clauseIndent)
        this.emit('VALUES', false, false)
        f.clause = 'values'; f.between = false
        return true
      case 'SET':
        if (f.stmt === 'merge' && (f.clause === 'update' || f.clause === 'set')) {
          if (f.clause === 'update') {
            this.emit('SET', true, false)
            f.clause = 'set'
          } else {
            this.break_(f.clauseIndent + INDENT)
            this.emit('SET', false, false)
          }
          f.between = false
          return true
        }
        this.break_(f.indent)
        this.emit('SET', false, false)
        if (f.stmt !== 'update' && f.stmt !== 'merge') f.stmt = 'set'
        f.clause = 'set'; f.clauseIndent = f.indent; f.between = false
        return true
      case 'OUTPUT':
        this.break_(f.indent); this.emit('OUTPUT', false, false)
        f.clause = 'output'; f.clauseIndent = f.indent; f.between = false
        return true
      case 'OPTION':
        this.break_(f.indent); this.emit('OPTION', false, false)
        f.clause = 'option'; f.clauseIndent = f.indent
        return true
      case 'FOR':
        if (f.stmt === 'select') {
          this.break_(f.indent); this.emit('FOR', false, false)
          f.clause = 'for'; f.clauseIndent = f.indent
          return true
        }
        return false
      case 'USING':
        if (f.stmt === 'merge') {
          this.break_(f.indent); this.emit('USING', false, false)
          f.clause = 'using'; f.clauseIndent = f.indent
          return true
        }
        return false
      case 'WITH': {
        const next = this.nextCodeIndex(sig, i)
        if (next >= 0 && (sig[next].text || '') === '(') {
          this.emit('WITH', true, false)
          return true
        }
        this.break_(f.indent); this.emit('WITH', false, false)
        f.stmt = 'with'; f.clause = 'with'
        f.clauseIndent = f.indent; f.between = false
        return true
      }
      case 'TRY':
      case 'CATCH':
        if (this.beginSpecial) {
          this.beginSpecial = false
          this.emit(up, true, false)
          this.needBreak = f.indent
          return true
        }
        if (this.prevText === 'END') { this.emit(up, true, false); return true }
        return false
      default:
        if (STATEMENT_WORDS.has(up)) {
          this.break_(f.indent); this.emit(up, false, false)
          f.stmt = up.toLowerCase(); f.clause = f.stmt
          f.clauseIndent = f.indent; f.between = false
          return true
        }
        return false
    }
  }

  begin(sig, i) {
    const f = this.cur
    const next = this.nextWord(sig, i)
    const tran = next === 'TRAN' || next === 'TRANSACTION' || next === 'DISTRIBUTED'
      || next === 'DIALOG' || next === 'CONVERSATION'
    this.break_(f.indent)
    this.emit('BEGIN', false, false)
    if (tran) return true
    this.blockIndents.push(f.indent)
    this.blockClauseIndents.push(f.clauseIndent)
    f.indent += INDENT
    f.clauseIndent = f.indent
    f.clause = ''
    f.stmt = ''
    if (next === 'TRY' || next === 'CATCH') this.beginSpecial = true
    else this.needBreak = f.indent
    return true
  }

  go(t) {
    this.break_(0, t)
    this.emit('GO', false, false)
    this.frames = [Frame()]
    this.blockIndents.length = 0
    this.blockClauseIndents.length = 0
    this.cases.length = 0
    this.beginSpecial = false
    this.needBreak = 0
  }

  openParen(sig, i) {
    const next = this.nextCodeIndex(sig, i)
    const nextUp = next >= 0 ? (sig[next].text || '').toUpperCase() : ''
    let space = this.line.length > 0
      && !(this.prevIdentLike || FUNCTIONS.has(this.prevText.toUpperCase())
        || this.prevText === 'PATH' || this.prevText === 'OPENJSON' || this.prevText === 'OPENXML')
      && this.prevText !== '(' && this.prevText !== '.'
    if (this.cur.stmt === 'insert' && this.cur.clause === 'into' && this.cur.plain === 0) space = true

    if (nextUp === 'SELECT' || nextUp === 'WITH') {
      const outer = this.cur
      this.emit('(', space, false)
      this.frames.push({
        isSub: true, baseIndent: outer.clauseIndent,
        indent: outer.clauseIndent + INDENT, clauseIndent: outer.clauseIndent + INDENT,
        stmt: '', clause: '', plain: 0, between: false, union: false,
      })
      this.needBreak = this.cur.indent
      return
    }
    this.cur.plain++
    this.emit('(', space, false)
  }

  closeParen() {
    const f = this.cur
    if (f.isSub && f.plain === 0 && this.frames.length > 1) {
      const back = f.baseIndent
      this.frames.pop()
      this.break_(back)
      this.emit(')', false, true)
      return
    }
    if (f.plain > 0) f.plain--
    this.emit(')', false, true)
  }

  commaBreak() {
    const f = this.cur
    if (f.plain !== 0) return
    switch (f.clause) {
      case 'select':
      case 'from':
      case 'group':
      case 'order':
      case 'set':
      case 'output':
        this.needBreak = f.clauseIndent + INDENT
        break
      case 'with':
      case 'when':
        this.needBreak = f.clauseIndent
        break
    }
  }

  comment(t) {
    const f = this.cur
    const text = t.text || ''
    const inline = this.line.length > 0 && t.line === this.prevLine
    const indent = f.clause === '' ? f.indent : f.clauseIndent + INDENT
    const parts = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
    const strip = commonIndent(parts)
    if (!inline) this.break_(indent, t)
    for (let i = 0; i < parts.length; i++) {
      if (i > 0 || !inline) this.break_(indent)
      let part = parts[i].replace(/\s+$/, '')
      if (i > 0 && strip > 0 && part.length >= strip) part = part.slice(strip)
      if (i === 0 && inline && this.line.length > 0) this.emit(part, true, false)
      else this.emit(part, false, false)
    }
    this.needBreak = indent
  }

  emitDefault(t) {
    const text = t.text || ''
    const identLike = t.kind === 'ident' || t.kind === 'quoted'
    const unary = (text === '+' || text === '-') && this.isUnaryContext()
    const emit = identLike ? text : (isWord(text) ? text.toUpperCase() : text)
    this.emit(emit, this.needSpace(text), identLike)
    if (text === '+' || text === '-') this.lastUnary = unary
  }

  needSpace(text) {
    if (this.line.length === 0) return false
    if (text === ',' || text === ';' || text === ')' || text === '.') return false
    if (this.prevText === '(' || this.prevText === '.') return false
    if (noSpaceBetween(this.prevText, text)) return false
    if (this.lastUnary) return false
    return true
  }

  isUnaryContext() {
    if (this.line.length === 0) return true
    if (this.prevText === '(' || this.prevText === ',') return true
    if (['=', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', '~', '!'].includes(this.prevText)) return true
    return KEYWORD_SET.has(this.prevText.toUpperCase())
  }

  emit(text, space, identLike) {
    if (!text) return
    if (this.line.length === 0) this.line = ' '.repeat(this.indent)
    else if (space) this.line += ' '
    this.line += text
    this.prevText = text
    this.prevIdentLike = identLike
    this.lastUnary = false
  }

  break_(indent, tok) {
    const hadContent = this.line.length > 0
    this.flushLine()
    tok = tok || this.curTok
    if (hadContent && tok && this.prevLine >= 0 && tok.line > this.prevLine + 1
      && this.lines.length > 0 && this.lines[this.lines.length - 1].length > 0) {
      this.lines.push('')
    }
    this.indent = indent
  }

  flushLine() {
    if (this.line.length === 0) return
    this.lines.push(this.line.replace(/\s+$/, ''))
    this.line = ''
  }

  nextCodeIndex(sig, i) {
    for (let k = i + 1; k < sig.length; k++) if (sig[k].kind !== 'comment') return k
    return -1
  }

  nextWord(sig, i) {
    const k = this.nextCodeIndex(sig, i)
    return k >= 0 ? (sig[k].text || '').toUpperCase() : ''
  }
}

function commonIndent(parts) {
  let min = -1
  for (let i = 1; i < parts.length; i++) {
    if (!parts[i].trim()) continue
    let n = 0
    while (n < parts[i].length && parts[i][n] === ' ') n++
    if (min < 0 || n < min) min = n
  }
  return min < 0 ? 0 : min
}

function isJoinQualifier(text) {
  return text === 'INNER' || text === 'LEFT' || text === 'RIGHT' || text === 'FULL'
    || text === 'CROSS' || text === 'OUTER'
}

function isJoinContext(f) {
  return f.clause === 'from' || f.clause === 'join' || f.clause === 'into'
    || f.clause === 'update' || f.clause === 'delete' || f.clause === 'merge'
}

function noSpaceBetween(a, b) {
  if ((a === '<' || a === '>' || a === '!') && b === '=') return true
  if (a === '!' && (b === '<' || b === '>' || b === '=')) return true
  if (a === '<' && b === '>') return true
  if ((a === '<' && b === '<') || (a === '>' && b === '>')) return true
  if ((a === '|' && b === '|') || (a === '&' && b === '&')) return true
  if (a === '::' || b === '::') return true
  return false
}

/** 格式化入口：排版结果（异常时=原文）。defaultNewLine：片段无换行时的换行风格。 */
export function formatSql(sql, defaultNewLine) {
  sql = sql ?? ''
  if (!sql.trim()) return sql
  const nl = sql.includes('\r\n') ? '\r\n' : sql.includes('\n') ? '\n' : defaultNewLine || '\n'
  try {
    return new Printer(nl).print(lex(sql))
  } catch {
    return sql
  }
}
