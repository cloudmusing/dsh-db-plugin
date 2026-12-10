// PostgreSQL 方言补全配置：函数表 + 子句组补丁 + 词法开关（嵌套块注释/美元引号）。

export const scan = {
  lineComments: ['--'],
  hashComments: false,
  dashCommentNeedsSpace: false,
  nestedBlockComments: true,
  backslashEscapes: false,
  doubleQuote: 'ident',
  backtick: false,
  dollarQuoted: true,
}

export const functions = [
  'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE', 'NULLIF', 'CAST', 'CONCAT', 'CONCAT_WS',
  'LENGTH', 'LOWER', 'UPPER', 'TRIM', 'SUBSTRING', 'REPLACE', 'ROUND', 'CEIL', 'FLOOR', 'ABS',
  'NOW', 'CURRENT_DATE', 'CURRENT_TIMESTAMP', 'DATE_TRUNC', 'EXTRACT', 'TO_CHAR', 'TO_DATE',
  'TO_TIMESTAMP', 'AGE', 'STRING_AGG', 'ARRAY_AGG', 'JSONB_EXTRACT_PATH_TEXT',
  'JSONB_BUILD_OBJECT', 'GENERATE_SERIES', 'GREATEST', 'LEAST', 'ROW_NUMBER', 'RANK',
  'DENSE_RANK', 'LAG', 'LEAD',
]

export const groupPatches = {
  stmtStart: ['DO', 'VACUUM', 'ANALYZE', 'COPY', 'GRANT', 'REVOKE', 'RESET'],
  afterTable: ['RETURNING', 'TABLESAMPLE'],
  afterDmlTarget: ['RETURNING'],
  afterValues: ['RETURNING', 'ON CONFLICT'],
  afterSet: ['RETURNING'],
}

export const extraKeywords = ['ILIKE', 'RETURNING', 'CONFLICT', 'LATERAL', 'MATERIALIZED', 'ONLY', 'DO']
