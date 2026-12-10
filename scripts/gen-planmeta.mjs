// 从 LegacySQL SqlPlanIconData.cs / SqlPlanGraph.cs 抽取执行计划元数据 → src/client/planmeta.js
// 一次性生成器：条目格式固定（见参考源），用正则抽取；产物入库，构建不依赖参考工程。
import { readFileSync, writeFileSync } from 'node:fs'

const ICO = '<内部参考>/src/plugins/sql/LegacySQL.Sql.Plugin/UI/SqlPlanIconData.cs'
const GRAPH = '<内部参考>/src/plugins/sql/LegacySQL.Sql.Plugin/Tools/SqlPlanGraph.cs'
const OUT = 'src/client/planmeta.js'

const iconSrc = readFileSync(ICO, 'utf8')
const graphSrc = readFileSync(GRAPH, 'utf8')

// ── 图标 ──
const icons = {}
const iconRe = /\{ "([a-z0-9_]+)", new IconEntry \{ ViewBox = (\d+), Layers = new\[\] \{ (.*?) \} \} \},/gs
for (const m of iconSrc.matchAll(iconRe)) {
  const layers = []
  const layerRe = /new IconLayer \{ Kind = "([a-z]+)", Path = "([^"]+)" \}/g
  for (const lm of m[3].matchAll(layerRe)) layers.push([lm[1], lm[2]])
  icons[m[1]] = { vb: Number(m[2]), layers }
}

// ── 算子目录 ──
const catalog = {}
const opRe = /\{ "([^"]+)", new Op\{ Name="([^"]*)", Description=(null|"[^"]*"), Image=(null|"[^"]*") \} \},/g
for (const m of graphSrc.matchAll(opRe)) {
  catalog[m[1]] = {
    n: m[2],
    d: m[3] === 'null' ? null : m[3].slice(1, -1),
    i: m[4] === 'null' ? null : m[4].slice(1, -1),
  }
}

// ── 逻辑算子显示名 ──
const logicalNames = {}
const lnBlock = graphSrc.slice(graphSrc.indexOf('LogicalNames = new Dictionary'), graphSrc.indexOf('public static string DisplayName'))
for (const m of lnBlock.matchAll(/\{ "([^"]+)", "([^"]+)" \}/g)) logicalNames[m[1]] = m[2]

// ── 属性模板 / 隐藏表 / 并列序 / 布尔表 ──
const propTemplates = {}
const ptBlock = graphSrc.slice(graphSrc.indexOf('PropTemplates = new Dictionary'), graphSrc.indexOf('// STS 隐藏表'))
for (const m of ptBlock.matchAll(/\{ "([^"]+)", new PropTemplate\("([^"]*)", (-?\d+), (true|false), (true|false)\) \},/g))
  propTemplates[m[1]] = { n: m[2], o: Number(m[3]), t: m[4] === 'true', l: m[5] === 'true' }

function quotedList(startMarker, endMarker) {
  const block = graphSrc.slice(graphSrc.indexOf(startMarker), graphSrc.indexOf(endMarker))
  return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1])
}
const hiddenProps = quotedList('HiddenProps = new HashSet', '// 同 DisplayOrder')
const boolProps = quotedList('BoolProps = new HashSet', '/// <summary>DataSizeTypeConverter')
const tieRanks = {}
const tieBlock = graphSrc.slice(graphSrc.indexOf('TieRanks = new Dictionary'), graphSrc.indexOf('// xsd 布尔属性集'))
for (const m of tieBlock.matchAll(/\{ "([^"]+)", (\d+) \}/g)) tieRanks[m[1]] = Number(m[2])

// 参考目录里的图标键是 mssql camelCase；绘制端按 snake_key 取数据。先转好映射，
// 运行时 Image() 直接用 snake 键（省去每次转换）。
const snake = (key) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
for (const op of Object.values(catalog)) if (op.i) op.i = snake(op.i)
const missingIcons = [...new Set(Object.values(catalog).map((o) => o.i).filter((k) => k && !icons[k]))]

const out = `// 自动生成（scripts/gen-planmeta.mjs）：执行计划图标向量 + 算子目录 + 属性模板。
// 数据源：LegacySQL SqlPlanIconData.cs / SqlPlanGraph.cs（vscode-mssql 移植）。
export const PLAN_ICONS = ${JSON.stringify(icons)}
export const OP_CATALOG = ${JSON.stringify(catalog)}
export const LOGICAL_NAMES = ${JSON.stringify(logicalNames)}
export const PROP_TEMPLATES = ${JSON.stringify(propTemplates)}
export const HIDDEN_PROPS = new Set(${JSON.stringify(hiddenProps)})
export const BOOL_PROPS = new Set(${JSON.stringify(boolProps)})
export const TIE_RANKS = ${JSON.stringify(tieRanks)}
`
writeFileSync(OUT, out)
console.log('icons:', Object.keys(icons).length,
  'catalog:', Object.keys(catalog).length,
  'logical:', Object.keys(logicalNames).length,
  'props:', Object.keys(propTemplates).length,
  'hidden:', hiddenProps.length,
  'bool:', boolProps.length,
  'ties:', Object.keys(tieRanks).length,
  'missing icon keys:', missingIcons)
