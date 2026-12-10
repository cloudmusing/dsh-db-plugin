// 树行模型（对齐 VS Code MSSQL Object Explorer）：
//   服务器 → 数据库文件夹 → 系统数据库文件夹 / 用户库 → 类型文件夹 → 对象（schema.name）→ 列。
//   没有架构层——对象直属类型文件夹，标签自带架构；depth 供 UI 缩进。
//   按展开状态扁平化成虚拟列表行，万级对象只渲染视口内的行。
// 引擎方言化（方案 §3）：系统库集合/类型分组/对象标签按档案 engine 取（engines.js 字典）；
// mysql 无 tvf/synonym 组、对象标签不带库前缀（schema 段即库名，树已在库层）。

import { ENGINES, engineOf } from './engines.js'

export const ROW_H = 22
export const OVERSCAN = 10

const kindCache = new WeakMap()

function objectsByKind(objects) {
  let byKind = kindCache.get(objects)
  if (byKind) return byKind
  byKind = new Map()
  for (const o of objects) {
    let arr = byKind.get(o.kind)
    if (!arr) { arr = []; byKind.set(o.kind, arr) }
    arr.push(o)
  }
  kindCache.set(objects, byKind)
  return byKind
}

function hintRow(key, text, depth, error = false) {
  return { type: 'hint', key, text, depth, error }
}

export function flattenTree({ profiles, expanded, databases, objects, columns, error, filter, currentDbs }) {
  const f = String(filter ?? '').trim().toLowerCase()
  const hit = (s) => !f || String(s ?? '').toLowerCase().includes(f)
  const rows = []
  const curDb = (p) => currentDbs?.get?.(p.id) ?? p.database ?? null

  const pushDatabase = (p, eng, systemDbs, db, depth) => {
    // PG 跨库不可查（单连接只见本库）：非当前库渲染提示行（点击提示不隐藏，不展开拉对象）
    const blocked = eng.crossDb === 'blocked' && db !== curDb(p)
    const dbObjects = blocked ? undefined : objects.get(`${p.id}|${db}`)
    const dbHit = hit(db)
    // 库名命中，或库内已有对象命中（筛选对象名时保留其所在库）
    const labelOf = (o) => eng.objectLabel(o)
    if (!dbHit && !(dbObjects?.some((o) => hit(labelOf(o))))) return

    const dbKey = `db:${p.id}:${db}`
    rows.push({ type: 'db', key: dbKey, depth, profile: p, database: db, system: systemDbs.has(String(db).toLowerCase()), blocked })
    const dbErr = error.get(dbKey)
    if (dbErr) rows.push(hintRow(`${dbKey}#err`, dbErr, depth + 1, true))
    if (blocked) {
      rows.push(hintRow(`${dbKey}#crossdb`, '跨库不可查——新建连接档案直达该库', depth + 1))
      return
    }
    if (!expanded.has(dbKey)) return
    if (!dbObjects) { rows.push(hintRow(`${dbKey}#loading`, '加载对象…', depth + 1)); return }

    const byKind = objectsByKind(dbObjects)
    for (const g of eng.groups) {
      const all = byKind.get(g.kind)
      if (!all?.length) continue
      const arr = dbHit ? all : all.filter((o) => hit(labelOf(o)))
      if (!arr.length) continue
      const gkey = `g:${p.id}:${db}:${g.kind}`
      rows.push({ type: 'group', key: gkey, depth: depth + 1, profile: p, database: db, kind: g.kind, label: g.label, count: arr.length })
      if (!expanded.has(gkey)) continue

      for (const o of arr) {
        const okey = `obj:${p.id}:${db}:${o.schema_name}.${o.name}`
        rows.push({ type: 'object', key: okey, depth: depth + 2, profile: p, database: db, schema: o.schema_name, object: o })
        if (!expanded.has(okey)) continue
        const cols = columns.get(`${p.id}|${db}|${o.schema_name}.${o.name}`)
        if (!cols) continue
        for (const c of cols) {
          rows.push({ type: 'column', key: `${okey}#${c.name}`, depth: depth + 3, profile: p, database: db, schema: o.schema_name, table: o.name, column: c })
        }
      }
    }
  }

  for (const p of profiles) {
    const eng = ENGINES[engineOf(p)]
    const systemDbs = new Set(eng.systemDbs.map((d) => d.toLowerCase()))
    const srvKey = `srv:${p.id}`
    rows.push({ type: 'server', key: srvKey, depth: 0, profile: p })
    if (!expanded.has(srvKey)) continue

    const dbsKey = `dbs:${p.id}`
    rows.push({ type: 'dbfolder', key: dbsKey, depth: 1, profile: p })
    if (!expanded.has(dbsKey)) continue

    const dbs = databases.get(p.id)
    const dbsErr = error.get(dbsKey)
    if (dbsErr) rows.push(hintRow(`${dbsKey}#err`, dbsErr, 2, true))
    if (!dbs) { if (!dbsErr) rows.push(hintRow(`${dbsKey}#loading`, '加载库列表…', 2)); continue }

    const sysDbs = dbs.filter((db) => systemDbs.has(String(db).toLowerCase()))
    const userDbs = dbs.filter((db) => !systemDbs.has(String(db).toLowerCase()))

    const sysHit = !f || sysDbs.some((db) => hit(db)
      || objects.get(`${p.id}|${db}`)?.some((o) => hit(eng.objectLabel(o))))
    if (sysDbs.length && sysHit) {
      const sysKey = `sysdb:${p.id}`
      rows.push({ type: 'sysdbfolder', key: sysKey, depth: 2, profile: p })
      if (expanded.has(sysKey)) for (const db of sysDbs) pushDatabase(p, eng, systemDbs, db, 3)
    }
    for (const db of userDbs) pushDatabase(p, eng, systemDbs, db, 2)
  }
  return rows
}
