// 索引定义文本（执行计划悬停索引 → CREATE INDEX）：键列排序/包含列/筛选/唯一性/列存口径。
import assert from 'node:assert/strict'
import { indexDefinitionText } from '../src/host/catalog.js'

const mk = (over) => ({
  index_name: 'IX_Users_Name', type_desc: 'NONCLUSTERED', is_unique: false, is_primary_key: false,
  is_unique_constraint: false, is_disabled: false, filter_definition: null,
  key_ordinal: 1, index_column_id: 1, is_descending_key: false, is_included_column: false,
  column_name: 'Name', ...over,
})

// 行序即 SQL ORDER BY 口径：键列（key_ordinal）在前，包含列在后
const rows = [
  mk({ column_name: 'Name' }),
  mk({ key_ordinal: 2, index_column_id: 2, column_name: 'Age', is_descending_key: true }),
  mk({ key_ordinal: 0, index_column_id: 3, is_included_column: true, column_name: 'Email' }),
]
const r = indexDefinitionText(rows, 'dbo', 'Users')
assert.equal(r.definition,
  'CREATE NONCLUSTERED INDEX [IX_Users_Name] ON [dbo].[Users]\n'
  + '(\n'
  + '    [Name] ASC,\n'
  + '    [Age] DESC\n'
  + ')\n'
  + 'INCLUDE ([Email])')
assert.equal(r.type, 'NONCLUSTERED')
assert.equal(r.unique, false)
assert.equal(r.primaryKey, false)
assert.equal(r.disabled, false)

// 唯一 + 筛选条件
const u = indexDefinitionText(rows.map((x) => ({ ...x, is_unique: true, filter_definition: '[Age]>(18)' })), 'dbo', 'Users')
assert.ok(u.definition.startsWith('CREATE UNIQUE NONCLUSTERED INDEX '))
assert.ok(u.definition.endsWith('\nWHERE [Age]>(18)'))
assert.equal(u.unique, true)

// 主键/唯一约束/禁用标记透传给调用方
const pk = indexDefinitionText([mk({ is_unique: true, is_primary_key: true, is_disabled: true })], 'dbo', 'Users')
assert.equal(pk.primaryKey, true)
assert.equal(pk.disabled, true)
const uc = indexDefinitionText([mk({ is_unique: true, is_unique_constraint: true })], 'dbo', 'Users')
assert.equal(uc.uniqueConstraint, true)

// 单键列也按 SSMS 风格换行
const single = indexDefinitionText([mk({})], 'dbo', 'Users')
assert.equal(single.definition,
  'CREATE NONCLUSTERED INDEX [IX_Users_Name] ON [dbo].[Users]\n'
  + '(\n'
  + '    [Name] ASC\n'
  + ')')

// 列存索引不拼键列清单（sys.index_columns 的键序对列存无意义）
const cs = indexDefinitionText([mk({ type_desc: 'NONCLUSTERED COLUMNSTORE' })], 'dbo', 'Users')
assert.equal(cs.definition, 'CREATE NONCLUSTERED COLUMNSTORE INDEX [IX_Users_Name] ON [dbo].[Users]')

// 空行 = 索引不存在/已删除
assert.equal(indexDefinitionText([], 'dbo', 'Users'), null)

console.log('test-indexdef: ok')
