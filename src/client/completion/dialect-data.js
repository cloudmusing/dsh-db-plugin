// 统一补全数据（纯数据、零 import）：子句关键字组 + 方言片段。
// engine-entry.js 与 completion 引擎共用这里，避免两份片段漂移。

export const KEYWORD_GROUPS = {
  stmtStart: [
    'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'WITH', 'EXPLAIN', 'BEGIN', 'START TRANSACTION',
    'COMMIT', 'ROLLBACK', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'SHOW', 'DESCRIBE', 'USE',
    'UNION', 'UNION ALL',
  ],
  afterTable: [
    'WHERE', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'UNION ALL',
    'JOIN', 'INNER JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'FULL JOIN', 'CROSS JOIN', 'ON', 'USING', 'AS',
  ],
  afterDmlTarget: ['SET', 'VALUES', 'SELECT', 'FROM', 'WHERE', 'RETURNING'],
  selectListTail: ['FROM', 'INTO', 'AS', 'DISTINCT'],
  afterPredicate: ['AND', 'OR', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'UNION ALL'],
  afterGroup: ['HAVING', 'ORDER BY', 'LIMIT', 'OFFSET', 'UNION', 'UNION ALL'],
  afterOrder: ['ASC', 'DESC', 'LIMIT', 'OFFSET'],
  afterSet: ['WHERE', 'LIMIT', 'RETURNING'],
  afterValues: ['RETURNING', 'ON DUPLICATE KEY UPDATE', 'ON CONFLICT'],
  afterLimit: ['OFFSET'],
}

export const SNIPPETS = {
  mysql: [
    { prefix: 'ssf', description: 'SELECT * FROM', body: 'SELECT *\nFROM ${1:table}\nWHERE ${2:1 = 1}$0' },
    { prefix: 'join', description: 'JOIN 连接', body: 'SELECT ${1:a.*}\nFROM ${2:t1} a\nJOIN ${3:t2} b ON b.${4:id} = a.${5:id}$0' },
    { prefix: 'ins', description: 'INSERT', body: 'INSERT INTO ${1:table} (${2:columns})\nVALUES (${3:values})$0' },
    { prefix: 'upd', description: 'UPDATE', body: 'UPDATE ${1:table}\nSET ${2:col} = ${3:val}\nWHERE ${4:1 = 1}$0' },
    { prefix: 'cte', description: 'CTE', body: 'WITH ${1:cte} AS (\n  SELECT ${2:*}\n  FROM ${3:table}\n)\nSELECT *\nFROM ${1:cte}$0' },
  ],
  postgres: [
    { prefix: 'ssf', description: 'SELECT * FROM', body: 'SELECT *\nFROM ${1:public.table}\nWHERE ${2:1 = 1}$0' },
    { prefix: 'join', description: 'JOIN 连接', body: 'SELECT ${1:a.*}\nFROM ${2:t1} a\nJOIN ${3:t2} b ON b.${4:id} = a.${5:id}$0' },
    { prefix: 'ins', description: 'INSERT', body: 'INSERT INTO ${1:table} (${2:columns})\nVALUES (${3:values})$0' },
    { prefix: 'upd', description: 'UPDATE', body: 'UPDATE ${1:table}\nSET ${2:col} = ${3:val}\nWHERE ${4:1 = 1}$0' },
    { prefix: 'cte', description: 'CTE', body: 'WITH ${1:cte} AS (\n  SELECT ${2:*}\n  FROM ${3:table}\n)\nSELECT *\nFROM ${1:cte}$0' },
  ],
}
