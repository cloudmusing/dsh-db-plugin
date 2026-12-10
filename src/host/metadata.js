import { familyOf } from '../shared/engines.js'
import {
  listObjects, listColumns, listParameters, listForeignKeys, listRowEstimate, listRoutineOverloads,
} from './catalog.js'
import { scriptObject } from './scripting.js'

export const INLINE_DEFINITION_BYTES = 32 * 1024
export const METADATA_SEARCH_LIMIT_MAX = 100

const CAPABILITIES = {
  mssql: {
    table: { describe: ['columns', 'foreignKeys', 'rowEstimate'], definition: 'partial' },
    view: { describe: ['columns'], definition: 'supported' },
    proc: { describe: ['parameters'], definition: 'supported' },
    func: { describe: ['parameters'], definition: 'supported' },
    tvf: { describe: ['parameters'], definition: 'supported' },
    synonym: { describe: [], definition: 'unsupported' },
  },
  mysql: {
    table: { describe: ['columns', 'foreignKeys', 'rowEstimate'], definition: 'supported' },
    view: { describe: ['columns'], definition: 'supported' },
    proc: { describe: ['parameters'], definition: 'supported' },
    func: { describe: ['parameters'], definition: 'supported' },
  },
  postgres: {
    table: { describe: ['columns', 'foreignKeys', 'rowEstimate'], definition: 'partial' },
    view: { describe: ['columns'], definition: 'supported' },
    matview: { describe: ['columns'], definition: 'supported' },
    proc: { describe: ['parameters'], definition: 'supported' },
    func: { describe: ['parameters'], definition: 'supported' },
    tvf: { describe: ['parameters'], definition: 'supported' },
    sequence: { describe: [], definition: 'unsupported' },
  },
  sqlite: {
    table: { describe: ['columns', 'foreignKeys'], definition: 'supported' },
    view: { describe: ['columns'], definition: 'supported' },
  },
  clickhouse: {
    table: { describe: ['columns', 'rowEstimate'], definition: 'supported' },
    view: { describe: ['columns'], definition: 'supported' },
  },
  trino: {
    table: { describe: ['columns'], definition: 'supported' },
    view: { describe: ['columns'], definition: 'supported' },
  },
  oracle: {
    table: { describe: ['columns', 'foreignKeys', 'rowEstimate'], definition: 'supported' },
    view: { describe: ['columns'], definition: 'supported' },
    proc: { describe: ['parameters'], definition: 'supported' },
    func: { describe: ['parameters'], definition: 'supported' },
  },
}

const ROUTINES = new Set(['proc', 'func', 'tvf'])
const RELATIONS = new Set(['table', 'view', 'matview'])
const COMMON_FIELDS = new Set(['operation', 'database', 'schema', 'fresh'])
const OP_FIELDS = {
  search: new Set(['query', 'kinds', 'offset', 'limit']),
  describe: new Set(['name', 'kind']),
  definition: new Set(['name', 'kind']),
}

export function metadataError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function textField(value, label, max = 512) {
  if (value == null) return ''
  const text = String(value)
  if (!text.trim()) throw metadataError('invalid-input', `${label} 不能为空。`)
  if (text.length > max) throw metadataError('invalid-input', `${label} 过长。`)
  return text
}

export function normalizeMetadataArgs(args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw metadataError('invalid-input', '参数必须是对象。')
  const operation = String(args.operation ?? '').toLowerCase()
  if (!OP_FIELDS[operation]) throw metadataError('invalid-input', 'operation 必须是 search、describe 或 definition。')
  const allowed = new Set([...COMMON_FIELDS, ...OP_FIELDS[operation]])
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) throw metadataError('invalid-input', `operation=${operation} 不接受参数 ${key}。`)
  }
  const out = {
    operation,
    database: args.database == null || String(args.database).trim() === '' ? '' : textField(args.database, 'database'),
    schema: args.schema == null || String(args.schema).trim() === '' ? '' : textField(args.schema, 'schema'),
    fresh: args.fresh === true,
  }
  if (operation === 'search') {
    out.query = args.query == null ? '' : String(args.query)
    if (out.query.length > 200) throw metadataError('invalid-input', 'query 过长。')
    out.offset = args.offset == null ? 0 : Number(args.offset)
    out.limit = args.limit == null ? 20 : Number(args.limit)
    if (!Number.isInteger(out.offset) || out.offset < 0) throw metadataError('invalid-input', 'offset 必须是非负整数。')
    if (!Number.isInteger(out.limit) || out.limit < 1 || out.limit > METADATA_SEARCH_LIMIT_MAX) {
      throw metadataError('invalid-input', `limit 必须是 1..${METADATA_SEARCH_LIMIT_MAX} 的整数。`)
    }
    if (args.kinds != null) {
      if (!Array.isArray(args.kinds) || !args.kinds.length) throw metadataError('invalid-input', 'kinds 必须是非空数组。')
      out.kinds = [...new Set(args.kinds.map((kind) => String(kind).toLowerCase()))]
      if (out.kinds.some((kind) => !/^[a-z]+$/.test(kind))) throw metadataError('invalid-input', 'kinds 含无效类型。')
    }
  } else {
    out.name = textField(args.name, 'name')
    out.kind = String(args.kind ?? '').toLowerCase()
    if (!/^[a-z]+$/.test(out.kind)) throw metadataError('invalid-input', 'kind 无效。')
  }
  return out
}

function currentDatabase(entry) {
  return entry.currentDatabase ?? entry.profile?.database ?? ''
}

function namespaceOf(entry, args) {
  const family = familyOf(entry)
  const profile = entry.profile ?? {}
  if (family === 'oracle') {
    if (args.database) throw metadataError('invalid-input', 'Oracle 请用 schema 指定 owner；database 不是服务名。')
    return { database: null, schema: args.schema || profile.schema || String(profile.user ?? '').toUpperCase() }
  }
  if (family === 'postgres' || family === 'sqlite') {
    const current = String(currentDatabase(entry) || (family === 'sqlite' ? 'main' : ''))
    if (!current) throw metadataError('namespace-required', '当前连接没有可用的数据库名。')
    if (args.database && args.database !== current) {
      throw metadataError('cross-database-unsupported', `${family} 元数据仅允许访问当前数据库。`)
    }
    return { database: current, schema: family === 'sqlite' ? current : (args.schema || (args.operation === 'search' ? '' : (profile.schema || 'public'))) }
  }
  if (family === 'trino') {
    const database = args.database || String(currentDatabase(entry) || profile.database || '')
    if (!database) throw metadataError('namespace-required', 'Trino 必须显式提供 catalog 或当前连接 catalog。')
    return { database, schema: args.schema || '' }
  }
  if (family === 'mysql' || family === 'clickhouse') {
    const database = args.database || args.schema || String(currentDatabase(entry) || profile.database || '')
    if (!database) throw metadataError('namespace-required', '当前连接没有可用的数据库名。')
    if (args.schema && args.database && args.schema !== args.database) {
      throw metadataError('invalid-input', '该引擎的 database 与 schema 必须相同。')
    }
    return { database, schema: database }
  }
  const database = args.database || String(currentDatabase(entry) || profile.database || '')
  return { database, schema: args.schema || (family === 'mssql' ? 'dbo' : '') }
}

function capabilitiesOf(entry, kind) {
  return CAPABILITIES[familyOf(entry)]?.[kind] ?? { describe: [], definition: 'unsupported' }
}

function identityOf(entry, namespace, row) {
  return {
    database: namespace.database,
    schema: String(row.schema_name ?? namespace.schema ?? ''),
    name: String(row.name ?? ''),
    kind: String(row.kind ?? ''),
    capabilities: capabilitiesOf(entry, String(row.kind ?? '')),
  }
}

async function checked(check, fn) {
  await check?.()
  const result = await fn()
  await check?.()
  return result
}

function objectRows(entry, namespace, check) {
  return checked(check, () => listObjects(entry, namespace.database, namespace.schema))
}

function matchingRows(rows, namespace, args) {
  return rows.filter((row) => {
    if (namespace.schema && String(row.schema_name ?? '') !== namespace.schema) return false
    if (args.kinds?.length && !args.kinds.includes(String(row.kind))) return false
    return true
  })
}

export async function searchMetadata(entry, args, { check } = {}) {
  const { schema: requestedSchema, ...rest } = args
  const namespace = namespaceOf(entry, args)
  const resultNamespace = familyOf(entry) === 'mssql' && requestedSchema === '' && namespace.schema === 'dbo'
    ? { ...namespace, schema: '' }
    : namespace
  const rows = matchingRows(await objectRows(entry, resultNamespace, check), resultNamespace, rest)
  const query = args.query.toLocaleLowerCase()
  const grouped = new Map()
  for (const row of rows) {
    const object = identityOf(entry, resultNamespace, row)
    if (query && !`${object.schema}.${object.name}`.toLocaleLowerCase().includes(query)) continue
    const key = JSON.stringify([object.database, object.schema, object.name, object.kind])
    if (!grouped.has(key)) grouped.set(key, object)
  }
  const all = [...grouped.values()].sort((a, b) =>
    a.schema.localeCompare(b.schema) || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind))
  const total = all.length
  const items = all.slice(args.offset, args.offset + args.limit)
  const nextOffset = args.offset + items.length < total ? args.offset + items.length : null
  return { operation: 'search', namespace: resultNamespace, total, offset: args.offset, limit: args.limit, nextOffset, items }
}

async function resolveObject(entry, args, check) {
  const namespace = namespaceOf(entry, args)
  const capability = capabilitiesOf(entry, args.kind)
  if (capability.definition === 'unsupported' && !capability.describe.length) {
    throw metadataError('unsupported', `当前引擎不支持 ${args.kind} 元数据。`)
  }
  const rows = matchingRows(await objectRows(entry, namespace, check), namespace, { kinds: [args.kind] })
  const matches = rows.filter((row) => String(row.name ?? '') === args.name)
  if (new Set(matches.map((row) => String(row.schema_name ?? ''))).size > 1) {
    throw metadataError('ambiguous-object', '同名对象存在于多个 schema，请显式指定 schema。')
  }
  const exact = matches[0]
  if (!exact) throw metadataError('not-found', '未找到精确对象；请先用 search 获取规范名与大小写。')
  return { object: identityOf(entry, namespace, exact), namespace }
}

async function ensureSingleRoutine(entry, object, check) {
  if (!ROUTINES.has(object.kind) || (familyOf(entry) !== 'postgres' && familyOf(entry) !== 'oracle')) return
  const count = Number(await checked(check, () => listRoutineOverloads(entry, object.schema, object.name, object.database, object.kind)))
  if (!Number.isFinite(count) || count < 1) throw metadataError('not-found', '例程已不存在或类型不匹配。')
  if (count > 1) throw metadataError('overloaded-routine', '该例程存在多个重载；当前接口不猜测定义，请使用数据库专用签名查询。')
}

export async function describeMetadata(entry, args, { check } = {}) {
  const { object } = await resolveObject(entry, args, check)
  const result = { operation: 'describe', object }
  if (RELATIONS.has(object.kind) && object.capabilities.describe.includes('columns')) {
    result.columns = await checked(check, () => listColumns(entry, object.schema, object.name, object.database))
  }
  if (ROUTINES.has(object.kind) && object.capabilities.describe.includes('parameters')) {
    await ensureSingleRoutine(entry, object, check)
    result.parameters = await checked(check, () => listParameters(entry, object.schema, object.name, object.database, object.kind))
  }
  if (object.kind === 'table' && object.capabilities.describe.includes('foreignKeys')) {
    const rows = await checked(check, () => listForeignKeys(entry, object.database))
    result.foreignKeys = rows.filter((row) => String(row.schema_name ?? '') === object.schema
      && String(row.table_name ?? '') === object.name)
  }
  if (object.kind === 'table' && object.capabilities.describe.includes('rowEstimate')) {
    result.rowEstimate = await checked(check, () => listRowEstimate(entry, object.schema, object.name, object.database))
  }
  if (!object.capabilities.describe.length) result.notes = ['该引擎没有额外的结构化详情能力。']
  return result
}

export async function definitionMetadata(entry, args, { check } = {}) {
  const { object } = await resolveObject(entry, args, check)
  if (object.capabilities.definition === 'unsupported') {
    throw metadataError('unsupported', `当前引擎不支持生成 ${object.kind} 的 CREATE 定义。`)
  }
  await ensureSingleRoutine(entry, object, check)
  const scripted = await checked(check, () => scriptObject(entry, {
    database: object.database,
    schema: object.schema,
    name: object.name,
    kind: object.kind,
    mode: 'create',
  }))
  const definition = String(scripted?.text ?? scripted?.definition ?? '')
  if (!definition) throw metadataError('upstream', '驱动没有返回定义文本。')
  return {
    operation: 'definition',
    object,
    definition,
    bytes: Buffer.byteLength(definition, 'utf8'),
    partial: object.capabilities.definition === 'partial',
    source: 'driver-native-create',
  }
}
