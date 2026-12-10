import assert from 'node:assert/strict'
import { createConnectionManager } from '../src/host/connections.js'
import { catalogCached, clearCatalogCache } from '../src/host/drivers/cache.js'
import { disposeDrivers } from '../src/host/drivers/index.js'

const ctx = { logger: { warn() {} } }
const manager = createConnectionManager(ctx)
manager.connect('reentrant', { engine: 'mssql', server: 'localhost', database: 'master' })
const entry = manager.get('reentrant')
const events = []

await entry.runExclusive(async () => {
  events.push('outer:start')
  await entry.runExclusive(async () => {
    await Promise.resolve()
    events.push('inner')
  })
  events.push('outer:end')
})
assert.deepEqual(events, ['outer:start', 'inner', 'outer:end'])

let waitingOutside
await entry.runExclusive(async () => {
  clearCatalogCache(entry.tabId)
  waitingOutside = entry._exclusiveContext.exit(() => catalogCached(entry, 'lock-scope', () =>
    entry.runExclusive(async () => 'outside')))
  const inside = await Promise.race([
    catalogCached(entry, 'lock-scope', async () => 'inside'),
    new Promise((_, reject) => setTimeout(() => reject(new Error('持锁单飞不得等待外层排队请求')), 500)),
  ])
  assert.equal(inside, 'inside')
})
assert.equal(await waitingOutside, 'outside')

let release
const blocked = new Promise((resolve) => { release = resolve })
let entered = false
const first = entry.runExclusive(async () => {
  entered = true
  await blocked
  events.push('first')
})
const second = entry.runExclusive(async () => { events.push('second') })
await new Promise((resolve) => setImmediate(resolve))
assert.equal(entered, true)
assert.equal(events.includes('second'), false)
assert.equal(events.at(-1), 'outer:end')
release()
await Promise.all([first, second])
assert.deepEqual(events.slice(-2), ['first', 'second'])

let releaseOuter
const outerBlocked = new Promise((resolve) => { releaseOuter = resolve })
let lateRan = false
const outer = entry.runExclusive(async () => {
  setTimeout(() => {
    entry.runExclusive(async () => { lateRan = true }).catch(() => {})
  }, 20)
  await outerBlocked
})
await new Promise((resolve) => setImmediate(resolve))
releaseOuter()
await outer
assert.equal(lateRan, false, '外层锁释放后继承的定时器不得重入第二把锁')
await new Promise((resolve) => setTimeout(resolve, 30))
assert.equal(lateRan, true, '后续操作正常获得锁')

let releaseFlight
const flightRequest = new Promise((resolve) => { releaseFlight = resolve })
let flightCalls = 0
const firstFlight = catalogCached(entry, 'single-flight', async () => {
  flightCalls++
  return flightRequest
})
const secondFlight = catalogCached(entry, 'single-flight', async () => {
  flightCalls++
  return 'duplicate'
})
releaseFlight('shared')
assert.deepEqual(await Promise.all([firstFlight, secondFlight]), ['shared', 'shared'])
assert.equal(flightCalls, 1, '相同目录键必须复用单飞请求')

let resolveOld
const oldRequest = new Promise((resolve) => { resolveOld = resolve })
const old = catalogCached(entry, 'old', () => oldRequest)
const current = catalogCached(entry, 'current', async () => 'old-value')
assert.equal(await current, 'old-value')
clearCatalogCache(entry.tabId)
const refreshed = catalogCached(entry, 'current', async () => 'fresh-value')
assert.equal(await refreshed, 'fresh-value')
resolveOld(['stale'])
await assert.rejects(old, (error) => error?.code === 'catalog-stale')
entry.alive = false
await assert.rejects(catalogCached(entry, 'closed', async () => 'no'), (error) => error?.code === 'catalog-stale')
entry.alive = true
clearCatalogCache()
assert.equal(await catalogCached(entry, 'current', async () => 'after-clear'), 'after-clear')

const exactTab = { ...entry, tabId: 'tab:exact', cacheGeneration: 90 }
const otherTab = { ...entry, tabId: 'tab:exact:other', cacheGeneration: 91 }
await catalogCached(exactTab, 'objects', async () => 'exact')
await catalogCached(otherTab, 'objects', async () => 'other')
clearCatalogCache('tab:exact')
assert.equal(await catalogCached(exactTab, 'objects', async () => 'refetched'), 'refetched')
assert.equal(await catalogCached(otherTab, 'objects', async () => 'refetched'), 'other', '清缓存不得误删名称相近的页签')

const namespaceA = { ...entry, tabId: 'namespace-key', cacheGeneration: 92, currentDatabase: 'a:b' }
const namespaceB = { ...entry, tabId: 'namespace-key', cacheGeneration: 92, currentDatabase: 'a' }
assert.equal(await catalogCached(namespaceA, 'c', async () => 'namespace-a'), 'namespace-a')
assert.equal(await catalogCached(namespaceB, 'b:c', async () => 'namespace-b'), 'namespace-b', '命名空间与键必须无歧义编码')

manager.connect('reentrant', { engine: 'mssql', server: 'other', database: 'master' })
assert.notEqual(manager.get('reentrant').cacheGeneration, entry.cacheGeneration)
await manager.disposeAll()
disposeDrivers()
console.log('test-connection-cache: ok')
