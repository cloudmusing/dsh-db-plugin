// 单元格值规整（mssql 原始值 → 可 JSON 化的预览值）：字符串截断、Date→SSMS 风格钟点串、
// bigint→串、Buffer→hex 前缀。结果集网格的物化统一走 streamquery.streamCapped（流式限额，
// 防宿主 OOM），此处只保留 clip 供其复用。

const DEFAULT_MAX_CELL = 2000   // 单元格默认截断（同原插件预览口径）

// 日期/时间列的 tedious 类型名 → metadata.scale 缺失时的小数位兜底：datetime 钟点精度
// 1/300s→毫秒 3 位（DateTimeN 为其可空变体）、smalldatetime 分钟精度无小数；datetime2/
// time/datetimeoffset(n) 按声明位，但 Date 只存毫秒，显示封顶 3 位。
const DATE_TYPES = { DateTime: 3, DateTimeN: 3, SmallDateTime: 0, DateTime2: 3, Time: 3, DateTimeOffset: 3, Date: 0 }

/** 列描述 → 日期列格式化信息 {name, scale}（非日期列 null），按位置传给 clip。 */
export function dateTypeInfo(c) {
  const name = c?.type?.name
  if (!name || !Object.hasOwn(DATE_TYPES, name)) return null
  return { name, scale: typeof c.scale === 'number' ? c.scale : DATE_TYPES[name] }
}

const p2 = (n) => String(n).padStart(2, '0')

function fracOf(d, scale) {
  const s = Math.min(typeof scale === 'number' ? scale : 3, 3)
  return s > 0 ? '.' + String(d.getUTCMilliseconds()).padStart(3, '0').slice(0, s) : ''
}

/** Date → 人类可读钟点串（SSMS/vscode-mssql 口径，替代 toISOString 的 T/Z 机器标记）：
 *  date 'YYYY-MM-DD'、time 'HH:mm:ss[.fff]'、smalldatetime 'YYYY-MM-DD HH:mm'、其余
 *  （datetime/datetime2/datetimeoffset 及类型未知）'YYYY-MM-DD HH:mm:ss[.fff]'，小数位
 *  min(scale,3)、scale≤0 无小数。tedious 默认 useUTC=true，钟点组件按 UTC 装载——必须取
 *  UTC getter，本地 getter 会被宿主机器时区平移；datetimeoffset 的偏移在驱动解析时已丢，
 *  只能出钟点串。 */
export function formatDate(d, info) {
  if (Number.isNaN(d.getTime())) return 'Invalid Date'
  // 默认 UTC getter（mssql/tedious useUTC）；info.local=true 的驱动（Oracle 等）按本地钟点取。
  const local = info?.local === true
  const getYear = local ? d.getFullYear.bind(d) : d.getUTCFullYear.bind(d)
  const getMonth = local ? d.getMonth.bind(d) : d.getUTCMonth.bind(d)
  const getDate = local ? d.getDate.bind(d) : d.getUTCDate.bind(d)
  const getHours = local ? d.getHours.bind(d) : d.getUTCHours.bind(d)
  const getMinutes = local ? d.getMinutes.bind(d) : d.getUTCMinutes.bind(d)
  const getSeconds = local ? d.getSeconds.bind(d) : d.getUTCSeconds.bind(d)
  const date = `${String(getYear()).padStart(4, '0')}-${p2(getMonth() + 1)}-${p2(getDate())}`
  const hm = `${p2(getHours())}:${p2(getMinutes())}`
  const frac = local ? fracOfLocal(d, info?.scale) : fracOf(d, info?.scale)
  switch (info?.name) {
    case 'Date': return date
    case 'Time': return `${hm}:${p2(getSeconds())}${frac}`
    case 'SmallDateTime': return `${date} ${hm}`
    default: return `${date} ${hm}:${p2(getSeconds())}${frac}`
  }
}

function fracOfLocal(d, scale) {
  const s = Math.min(Number(scale) || 0, 3)
  return s > 0 ? '.' + String(d.getMilliseconds()).padStart(3, '0').slice(0, s) : ''
}

export function clip(value, maxCell = DEFAULT_MAX_CELL, dateInfo = null) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value.length > maxCell ? value.slice(0, maxCell) + `…(+${value.length - maxCell} 字符)` : value
  if (value instanceof Date) return formatDate(value, dateInfo)
  if (typeof value === 'bigint') return value.toString()
  // Buffer / SQLite BLOB / ClickHouse FixedString 等二进制：hex 前缀（64 字节以上截断）
  if (value instanceof Uint8Array || value?.constructor?.name === 'Buffer') {
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value)
    return `0x${bytes.subarray(0, 64).toString('hex')}${bytes.length > 64 ? '…' : ''}`
  }
  // 复杂值（ClickHouse Array/Map/JSON、Trino ROW/ARRAY/MAP、SQLite JSON 扩展）：JSON 文本，
  // 网格/落盘/序列化只认字符串；超长仍按单元格上限截断。
  if (typeof value === 'object' && !(value instanceof Date)) {
    let text
    try {
      text = JSON.stringify(value instanceof Map ? Object.fromEntries(value) : value)
    } catch {
      text = String(value)
    }
    return text.length > maxCell ? text.slice(0, maxCell) + `…(+${text.length - maxCell} 字符)` : text
  }
  return value
}
