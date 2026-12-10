// 对象树方言化（flattenTree 纯函数，免库）：系统库集合/类型分组/对象标签按档案 engine 取。
// mssql：master 归系统库文件夹、六类分组、标签 schema.name；mysql：mysql/information_schema 归
// 系统库、四类分组（无 tvf/synonym）、标签不带库前缀（schema 段即库名）。
import assert from 'node:assert/strict'
import { flattenTree } from '../src/client/treemodel.js'

const expandAll = (rows, keys) => {
  const expanded = new Set(keys)
  const EXPANDABLE = ['server', 'dbfolder', 'sysdbfolder', 'db', 'group', 'object']
  for (let i = 0; i < 40; i++) {
    for (const r of flattenTree({ ...base, expanded })) {
      if (EXPANDABLE.includes(r.type) && !expanded.has(r.key)) expanded.add(r.key)
    }
  }
  return expanded
}

const profiles = [
  { id: 1, engine: 'mssql', name: 'sqlsrv' },
  { id: 2, engine: 'mysql', name: 'my' },
]
const databases = new Map([
  [1, ['master', 'mydb']],
  [2, ['mysql', 'information_schema', 'shop']],
])
const objects = new Map([
  ['1|mydb', [
    { schema_name: 'dbo', name: 'Users', kind: 'table' },
    { schema_name: 'dbo', name: 'GetUser', kind: 'proc' },
  ]],
  ['2|shop', [
    { schema_name: 'shop', name: 'orders', kind: 'table' },
    { schema_name: 'shop', name: 'calc', kind: 'func' },
  ]],
  ['2|mysql', [{ schema_name: 'mysql', name: 'user', kind: 'table' }]],
])
const columns = new Map([
  ['1|mydb|dbo.Users', [{ name: 'id' }, { name: 'name' }]],
  ['2|shop|shop.orders', [{ name: 'oid' }]],
])
const base = { profiles, databases, objects, columns, error: new Map(), filter: '' }

// 全展开：三轮自补（server → dbfolder → sysdbfolder → db → group → 对象）
const expanded = expandAll(base, [])
const rows = flattenTree({ ...base, expanded })

// ── mssql 档案 ──
assert.ok(rows.some((r) => r.type === 'server' && r.profile.id === 1))
assert.ok(rows.some((r) => r.type === 'db' && r.database === 'master' && r.system === true), 'master 归系统库')
assert.ok(rows.some((r) => r.type === 'db' && r.database === 'mydb' && r.system === false))
assert.ok(rows.some((r) => r.type === 'group' && r.profile.id === 1 && r.kind === 'proc'), 'mssql 有存储过程组')
const mssqlObj = rows.find((r) => r.type === 'object' && r.profile.id === 1 && r.object?.name === 'Users')
assert.equal(mssqlObj.schema, 'dbo')
assert.ok(rows.some((r) => r.type === 'column' && r.column?.name === 'id' && r.profile.id === 1))

// ── mysql 档案 ──
assert.ok(rows.some((r) => r.type === 'db' && r.profile.id === 2 && r.database === 'mysql' && r.system === true), 'mysql 系统库')
assert.ok(rows.some((r) => r.type === 'db' && r.profile.id === 2 && r.database === 'shop' && r.system === false))
// mysql 分组：表/视图/存储过程/函数——orders 表组与 func 组存在
assert.ok(rows.some((r) => r.type === 'group' && r.profile.id === 2 && r.kind === 'table'))
assert.ok(rows.some((r) => r.type === 'group' && r.profile.id === 2 && r.kind === 'func'))
// mysql 标签不带库前缀：渲染层用 ENGINES.objectLabel —— 这里断言对象行的 schema 字段语义可查列
const myObj = rows.find((r) => r.type === 'object' && r.profile.id === 2 && r.object?.name === 'orders')
assert.equal(myObj.schema, 'shop', 'mysql 对象 schema 段=库名（列查询契约）')

// 无 engine 字段的旧档案回落 mssql（零迁移）
{
  const legacy = flattenTree({
    profiles: [{ id: 9 }],
    expanded: new Set(['srv:9', 'dbs:9', 'sysdb:9']),
    databases: new Map([[9, ['master', 'x']]]),
    objects: new Map(),
    columns: new Map(),
    error: new Map(),
    filter: 'master',
  })
  assert.ok(legacy.some((r) => r.type === 'db' && r.database === 'master' && r.system === true), '旧档案按 mssql 分组')
}

console.log('test-treemodel-dialects: ok')
