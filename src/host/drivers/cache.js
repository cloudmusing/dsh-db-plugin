// 目录快照缓存：60s TTL + 15s 负缓存 + 单飞；键含连接目标与代次，旧连接在途结果禁止回填。

const CACHE_TTL = 60_000
const MISS_TTL = 15_000
const objCache = new Map()
const inflight = new Map()

function staleError() {
  const error = new Error('目录缓存所属连接已失效。')
  error.code = 'catalog-stale'
  return error
}

function cloneError(value) {
  const error = new Error(value?.message ?? String(value))
  if (value?.code) error.code = value.code
  return error
}

export async function cached(key, fetcher, isValid = () => true, flights = inflight) {
  const hit = objCache.get(key)
  if (hit) {
    if (hit.error !== undefined) {
      if (Date.now() - hit.at < MISS_TTL) throw cloneError(hit.error)
    } else if (Date.now() - hit.at < CACHE_TTL) {
      return hit.data
    }
  }
  const flying = flights.get(key)
  if (flying) return flying.promise
  const flight = { promise: null }
  const p = (async () => {
    try {
      const data = await fetcher()
      if (!isValid() || flights.get(key) !== flight) throw staleError()
      objCache.set(key, { data, at: Date.now() })
      return data
    } catch (e) {
      if (!isValid() || flights.get(key) !== flight) throw staleError()
      objCache.set(key, { error: { code: e?.code, message: e?.message ?? String(e) }, at: Date.now() })
      throw e
    } finally {
      if (flights.get(key) === flight) flights.delete(key)
    }
  })()
  flight.promise = p
  flights.set(key, flight)
  return p
}

export function catalogCached(entry, key, fetcher) {
  const generation = entry.cacheGeneration ?? 0
  const targetHash = entry.targetHash ?? entry.profile?.targetHash ?? ''
  const tabId = String(entry.tabId ?? '')
  const namespace = entry.currentDatabase ?? entry.profile?.database ?? ''
  const scoped = `tab:${encodeURIComponent(tabId)}:${[targetHash, generation, namespace, key].map(encodeURIComponent).join(':')}`
  const context = entry._exclusiveContext?.getStore()
  const flightContext = context?.active ? context : null
  const flights = flightContext?.flights ?? inflight
  return cached(scoped, fetcher, () => (!flightContext || flightContext.active)
    && entry.alive !== false && (entry.cacheGeneration ?? 0) === generation, flights)
}

export function clearCatalogCache(tabId) {
  const prefix = tabId == null ? null : `tab:${encodeURIComponent(String(tabId))}:`
  for (const key of [...objCache.keys()]) {
    if (prefix === null || key.startsWith(prefix)) objCache.delete(key)
  }
  for (const key of [...inflight.keys()]) {
    if (prefix === null || key.startsWith(prefix)) inflight.delete(key)
  }
}
