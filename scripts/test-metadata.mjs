import assert from 'node:assert/strict'
import { normalizeMetadataArgs, searchMetadata, describeMetadata, definitionMetadata } from '../src/host/metadata.js'
import { clearCatalogCache } from '../src/host/drivers/cache.js'
import { listObjects } from '../src/host/catalog.js'

function tableRecordset(rows) {
  const columns = Object.fromEntries(rows.flatMap((row) => Object.keys(row).map((name) => [name, {}])))
  return Object.assign(rows, { columns })
}
function entryFor(engine, overrides = {}) {
  const rowsFor = (rowEngine) => [
    { schema_name: rowEngine === 'mssql' ? 'dbo' : 'public', name: 'Users', kind: 'table' },
    { schema_name: rowEngine === 'mssql' ? 'dbo' : 'public', name: 'us', kind: 'table' },
    { schema_name: rowEngine === 'mssql' ? 'dbo' : 'public', name: 'p', kind: 'proc' },
    { schema_name: rowEngine === 'mssql' ? 'other' : 'sales', name: 'Users', kind: 'view' },
  ]
  const queryRows = async (sql) => {
    if (/pg_class|pg_proc/i.test(sql)) return rowsFor(engine)
    if (/sys\.columns/i.test(sql)) return [{ name: 'id', type_name: 'int', max_length: 4, precision: 10, scale: 0, is_nullable: false, is_identity: false, is_computed: false, is_primary_key: true, type: 'int', default_definition: null }]
    if (/sys\.parameters/i.test(sql)) return []
    if (/sys\.sql_modules/i.test(sql)) return [{ definition: 'CREATE PROCEDURE [dbo].[p] AS SELECT 1', uses_ansi_nulls: true, uses_quoted_identifier: true }]
    throw new Error(`unexpected sql: ${sql}`)
  }
  return {
    tabId: `metadata-${engine}`,
    alive: true,
    cacheGeneration: 1,
    profile: { engine, database: 'app', schema: 'public', user: 'alice' },
    currentDatabase: 'app',
    runExclusive: (fn) => fn(),
    impl: { queryRows },
    request: async () => {
      const req = {
        input() { return req },
        async query(sql) {
          if (/sys\.sql_modules/i.test(sql) || /sys\.objects/i.test(sql) && /definition/i.test(sql)) return { recordset: Object.assign([{ definition: 'CREATE PROCEDURE [dbo].[p] AS SELECT 1', uses_ansi_nulls: true, uses_quoted_identifier: true }], { columns: { definition: {}, uses_ansi_nulls: {}, uses_quoted_identifier: {} } }) }
          if (/sys\.objects/i.test(sql)) return { recordset: Object.assign(rowsFor(engine), { columns: { schema_name: {}, name: {}, kind: {} } }) }
          if (/sys\.columns/i.test(sql)) return { recordset: Object.assign([{ name: 'id', type: 'int', is_primary_key: 1 }], { columns: { name: {}, type: {}, is_primary_key: {} } }) }
          if (/sys\.parameters/i.test(sql)) return { recordset: [] }
          if (/foreign_keys/i.test(sql)) return { recordset: [] }
          if (/sys\.dm_db_partition_stats/i.test(sql) || /sys\.partitions/i.test(sql)) return { recordset: tableRecordset([{ rows: 12 }]) }
          throw new Error(`unexpected sql: ${sql}`)
        },
      }
      return req
    },
    ...overrides,
  }
}

assert.throws(() => normalizeMetadataArgs({ operation: 'search', name: 'x' }), (error) => error?.code === 'invalid-input')
assert.throws(() => normalizeMetadataArgs({ operation: 'describe', name: 'x', kind: 'table', query: 'x' }), (error) => error?.code === 'invalid-input')
assert.throws(() => normalizeMetadataArgs({ operation: 'search', limit: 101 }), (error) => error?.code === 'invalid-input')
assert.throws(() => normalizeMetadataArgs({ operation: 'search', offset: -1 }), (error) => error?.code === 'invalid-input')

const mssql = entryFor('mssql')
let page = await searchMetadata(mssql, normalizeMetadataArgs({ operation: 'search', query: 'us', limit: 2 }))
assert.equal(page.total, 3)
assert.equal(page.items.length, 2)
assert.equal(page.nextOffset, 2)
assert.equal(page.items[0].name, 'us', '大小写不敏感字面子串')
const dboPage = await searchMetadata(mssql, normalizeMetadataArgs({ operation: 'search', schema: 'dbo' }))
assert.equal(dboPage.total, 3, 'MSSQL 默认 schema 为 dbo')
await assert.rejects(describeMetadata(mssql, normalizeMetadataArgs({ operation: 'describe', name: 'users', kind: 'table' })), (error) => error?.code === 'not-found')
const described = await describeMetadata(mssql, normalizeMetadataArgs({ operation: 'describe', name: 'Users', kind: 'table' }))
assert.equal(described.columns[0].name, 'id')
assert.equal(described.rowEstimate, 12)
const definition = await definitionMetadata(mssql, normalizeMetadataArgs({ operation: 'definition', name: 'p', kind: 'proc' }))
assert.match(definition.definition, /CREATE PROCEDURE/)
assert.equal(definition.source, 'driver-native-create')

const pg = entryFor('postgres')
const pgPage = await searchMetadata(pg, normalizeMetadataArgs({ operation: 'search', query: 'us', limit: 2 }))
assert.equal(pgPage.total, 3)
assert.equal(pgPage.nextOffset, 2, 'PG 未指定 schema 时搜索全部 schema 并正确翻页')
await assert.rejects(searchMetadata(pg, normalizeMetadataArgs({ operation: 'search', database: 'other' })), (error) => error?.code === 'cross-database-unsupported')
const trino = entryFor('trino', { profile: { engine: 'trino', database: '' }, currentDatabase: '' })
await assert.rejects(searchMetadata(trino, normalizeMetadataArgs({ operation: 'search' })), (error) => error?.code === 'namespace-required')
const mysql = entryFor('mysql')
await assert.rejects(searchMetadata(mysql, normalizeMetadataArgs({ operation: 'search', database: 'app', schema: 'other' })), (error) => error?.code === 'invalid-input')
const oracle = entryFor('oracle', {
  profile: { engine: 'oracle', database: 'svc', schema: 'App Owner', user: 'alice' },
  impl: { queryRows: async (sql, values) => {
    assert.ok(values?.includes('App Owner'), 'owner 原样作为绑定参数，不静默大写化')
    return [{ schema_name: 'App Owner', name: 'Users', kind: 'table' }]
  } },
})
const oraclePage = await searchMetadata(oracle, normalizeMetadataArgs({ operation: 'search' }))
assert.equal(oraclePage.namespace.schema, 'App Owner')
await assert.rejects(searchMetadata(oracle, normalizeMetadataArgs({ operation: 'search', database: 'svc' })), (error) => error?.code === 'invalid-input')

const oracleUser = entryFor('oracle', {
  profile: { engine: 'oracle', database: 'svc', user: 'alice' },
  impl: { queryRows: async (_sql, values) => {
    assert.ok(values?.includes('ALICE'), '未显式指定 owner 时按 Oracle 未引用用户名规则取大写')
    return [{ schema_name: 'ALICE', name: 'Users', kind: 'table' }]
  } },
})
assert.equal((await searchMetadata(oracleUser, normalizeMetadataArgs({ operation: 'search' }))).namespace.schema, 'ALICE')
assert.equal((await listObjects(oracleUser, null, undefined))[0].schema_name, 'ALICE', '驱动默认 owner 同样规范化登录用户名')

const pgDefaultSchema = entryFor('postgres', {
  tabId: 'pg-default-schema',
  impl: { queryRows: async (sql) => {
    if (/pg_class/i.test(sql)) return [
      { schema_name: 'sales', name: 'Users', kind: 'table' },
      { schema_name: 'public', name: 'Users', kind: 'table' },
    ]
    if (/pg_attribute/i.test(sql)) return [{ name: 'id', type_name: 'integer', is_nullable: false, is_primary_key: true }]
    if (/pg_constraint/i.test(sql)) return []
    throw new Error(`unexpected sql: ${sql}`)
  } },
})
assert.equal((await describeMetadata(pgDefaultSchema, normalizeMetadataArgs({ operation: 'describe', name: 'Users', kind: 'table' }))).object.schema, 'public', 'PG 精确对象默认 public，不取跨 schema 首行')

const trinoCurrent = entryFor('trino', {
  tabId: 'trino-current-catalog',
  profile: { engine: 'trino', database: '' },
  currentDatabase: 'iceberg',
  impl: { queryRows: async () => [{ schema_name: 'sales', name: 'Users', kind: 'table' }] },
})
assert.equal((await searchMetadata(trinoCurrent, normalizeMetadataArgs({ operation: 'search' }))).namespace.database, 'iceberg')
const trinoAmbiguous = entryFor('trino', {
  tabId: 'trino-ambiguous',
  profile: { engine: 'trino', database: 'iceberg' },
  impl: { queryRows: async () => [
    { schema_name: 'sales', name: 'Users', kind: 'table' },
    { schema_name: 'public', name: 'Users', kind: 'table' },
  ] },
})
await assert.rejects(describeMetadata(trinoAmbiguous, normalizeMetadataArgs({ operation: 'describe', name: 'Users', kind: 'table' })), (error) => error?.code === 'ambiguous-object')

const guarded = entryFor('mssql', { tabId: 'guarded-metadata', cacheGeneration: 77 })
let revoked = false
const originalRun = guarded.runExclusive
guarded.runExclusive = (fn) => originalRun(async () => {
  const result = await fn()
  revoked = true
  return result
})
await assert.rejects(searchMetadata(guarded, normalizeMetadataArgs({ operation: 'search' }), { check: () => { if (revoked) throw Object.assign(new Error('revoked'), { code: 'revoked' }) } }), (error) => error?.code === 'revoked')

clearCatalogCache()
console.log('test-metadata: ok')
