// 新增引擎语句切分（免库）：SQLite/ClickHouse/Trino 的引号与注释；Oracle 的 PL/SQL 块、
// q-quote、独立 `/` 终止符与 normalize（PL/SQL 补分号 / SQL 去尾分号）。
import assert from 'node:assert/strict'
import { splitStatementsSqlite } from '../src/host/drivers/sqlite/splitter.js'
import { splitStatementsClickhouse } from '../src/host/drivers/clickhouse/splitter.js'
import { splitStatementsTrino } from '../src/host/drivers/trino/splitter.js'
import { splitStatementsOracle, normalizeOracleStatement, isPlsqlStatement } from '../src/host/drivers/oracle/splitter.js'

// ── SQLite ──
{
  const r = splitStatementsSqlite(`
    SELECT 'a;b' AS x;
    -- 注释里的 ; 不切
    SELECT "c;d", [e;f] FROM t; /* block ; */
  `)
  assert.deepEqual(r, [
    "SELECT 'a;b' AS x",
    '-- 注释里的 ; 不切\n    SELECT "c;d", [e;f] FROM t',
    '/* block ; */',
  ], 'SQLite 引号/注释内分号不切')
  assert.deepEqual(splitStatementsSqlite("INSERT INTO t VALUES ('it''s; ok');"), ["INSERT INTO t VALUES ('it''s; ok')"])
}

// ── ClickHouse ──
{
  const r = splitStatementsClickhouse(`
    # hash 注释里的 ; 不切
    SELECT 'a\\';b' AS s;
    SELECT \`c;d\` FROM t;
  `)
  assert.equal(r.length, 2, 'CH # 注释与反斜杠转义')
  assert.match(r[0], /SELECT 'a\\';b' AS s$/)
  assert.match(r[1], /SELECT `c;d` FROM t$/)
}

// ── Trino ──
{
  const r = splitStatementsTrino(`SELECT 'x;''y'; -- tail;\nSELECT "c;d" FROM t`)
  assert.deepEqual(r, ["SELECT 'x;''y'", '-- tail;\nSELECT "c;d" FROM t'])
}

// ── Oracle ──
{
  assert.deepEqual(splitStatementsOracle('SELECT 1 FROM dual; SELECT 2 FROM dual'),
    ['SELECT 1 FROM dual', 'SELECT 2 FROM dual'])
  const plsql = `BEGIN
  IF 1 = 1 THEN
    NULL;
  END IF;
END;
/
SELECT 1 FROM dual;`
  const r = splitStatementsOracle(plsql)
  assert.equal(r.length, 2, 'PL/SQL 块内分号不切，/ 终止')
  assert.match(r[0], /^BEGIN\b/)
  assert.match(r[0], /END$/)   // 终止分号由 normalizeOracleStatement 对 PL/SQL 补回
  assert.equal(r[1], 'SELECT 1 FROM dual')
}
{
  const r = splitStatementsOracle("SELECT q'[a;b]' AS x FROM dual; SELECT nq'{c;d}' FROM dual;")
  assert.equal(r.length, 2, 'q-quote 内的分号不切')
  assert.match(r[0], /q'\[a;b\]'/)
  assert.match(r[1], /nq'\{c;d\}'/)
}
{
  const pkg = `CREATE OR REPLACE PACKAGE pkg AS
  PROCEDURE p;
END pkg;
/
BEGIN pkg.p; END;
/
`
  const r = splitStatementsOracle(pkg)
  assert.equal(r.length, 2, '包体按 / 终止（不靠 END 配对）')
  assert.match(r[0], /^CREATE OR REPLACE PACKAGE/)
  assert.match(r[1], /^BEGIN pkg\.p; END$/)
}
{
  assert.ok(isPlsqlStatement('CREATE OR REPLACE NONEDITIONABLE TRIGGER t BEFORE INSERT ON x BEGIN NULL; END;'))
  assert.ok(!isPlsqlStatement('CREATE TABLE t (id int)'))
  assert.equal(normalizeOracleStatement('BEGIN NULL; END'), 'BEGIN NULL; END;')
  assert.equal(normalizeOracleStatement('BEGIN NULL; END;'), 'BEGIN NULL; END;')
  assert.equal(normalizeOracleStatement('SELECT 1 FROM dual;'), 'SELECT 1 FROM dual')
}

console.log('test-splitters-new: ok')
