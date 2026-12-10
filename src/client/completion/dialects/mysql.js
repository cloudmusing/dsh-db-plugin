// MySQL 方言补全配置：函数表 + 子句组补丁 + 词法开关。

export const scan = {
  lineComments: ['--'],
  hashComments: true,
  dashCommentNeedsSpace: true,
  nestedBlockComments: false,
  backslashEscapes: true,
  doubleQuote: 'string',
  backtick: true,
  dollarQuoted: false,
}

export const functions = [
  'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE', 'IFNULL', 'NULLIF', 'CAST', 'CONVERT',
  'CONCAT', 'CONCAT_WS', 'LENGTH', 'CHAR_LENGTH', 'LOWER', 'UPPER', 'TRIM', 'SUBSTRING',
  'SUBSTRING_INDEX', 'REPLACE', 'ROUND', 'CEIL', 'FLOOR', 'ABS', 'NOW', 'CURDATE', 'CURTIME',
  'DATE_FORMAT', 'STR_TO_DATE', 'DATE_ADD', 'DATE_SUB', 'DATEDIFF', 'UNIX_TIMESTAMP',
  'FROM_UNIXTIME', 'JSON_EXTRACT', 'JSON_UNQUOTE', 'GROUP_CONCAT', 'IF', 'GREATEST', 'LEAST',
  'ROW_NUMBER', 'RANK', 'DENSE_RANK', 'LAG', 'LEAD',
]

export const groupPatches = {
  stmtStart: ['REPLACE', 'RENAME', 'ANALYZE', 'OPTIMIZE', 'LOCK', 'UNLOCK'],
  afterTable: ['STRAIGHT_JOIN', 'SQL_CALC_FOUND_ROWS'],
  afterDmlTarget: ['IGNORE', 'LOW_PRIORITY', 'HIGH_PRIORITY', 'DELAYED'],
  afterValues: ['ON DUPLICATE KEY UPDATE'],
}

export const extraKeywords = ['DUPLICATE', 'IGNORE', 'STRAIGHT_JOIN', 'SQL_CALC_FOUND_ROWS']
