// SQLite 驱动（node:sqlite）：每页签一个 worker 线程持有 DatabaseSync。
// node:sqlite 全同步——执行放 worker，主线程 terminate 即取消；结果按 500 行批次回传并等 ack
// 形成背压（与流式共享层同频）。SQLite 无网络连接，ensure 只校验文件可打开。

import { Worker } from 'node:worker_threads'
import { splitStatementsSqlite } from './splitter.js'

const WORKER_URL = new URL('./worker.js', import.meta.url)
const BATCH = 500

function cancelledError(message = '已取消执行。') {
  const err = new Error(message)
  err.code = 'ECANCEL'
  return err
}

function filePathOf(profile) {
  const raw = String(profile?.filePath ?? profile?.server ?? '').trim()
  if (!raw) throw new Error('SQLite 需要数据库文件路径（选择 .db/.sqlite 文件，或填 :memory:）。')
  return raw
}

function workerError(m) {
  const err = new Error(m?.message || 'SQLite 执行失败。')
  if (m?.code != null) err.code = m.code
  return err
}

export function createImpl(profile, { logger } = {}, deps = {}) {
  const filePath = filePathOf(profile)
  const readOnly = profile.readOnly !== false
  const WorkerCtor = deps.Worker ?? Worker

  let worker = null
  let ready = false
  let version = null
  let seq = 0
  let pending = new Map()   // id → job（worker 命令，主线程侧）
  let tail = Promise.resolve()

  const cleanupJob = (job) => {
    if (job.timer) clearTimeout(job.timer)
    try { job.entry?._unregisterActive?.(job.cancelFn) } catch {}
  }

  const rejectAll = (err) => {
    const jobs = [...pending.values()]
    pending.clear()
    for (const job of jobs) {
      cleanupJob(job)
      job.reject(err)
    }
  }

  const handleExit = (w, err) => {
    if (worker !== w) return
    worker = null
    ready = false
    version = null
    const e = err ?? new Error('SQLite 执行线程已退出。')
    rejectAll(e)
  }

  const dispatch = (w, msg) => {
    if (worker !== w) return
    if (msg?.type === 'ack') return               // 仅 worker 侧等待
    const job = pending.get(msg?.id)
    if (!job) return
    if (msg.type === 'error') {
      pending.delete(msg.id)
      cleanupJob(job)
      const err = workerError(msg.error)
      try { job.hooks?.onError?.(err) } catch {}
      job.reject(err)
      return
    }
    if (msg.type === 'set') {
      const names = msg.names ?? []
      const cellTypes = msg.cellTypes ?? []
      const meta = names.map((name, i) => ({ name, type: cellTypes[i] || 'any' }))
      try { job.hooks?.onSet?.(meta, names, msg.dateTypes ?? names.map(() => null)) } catch (err) { job.reject(err) }
      return
    }
    if (msg.type === 'rows') {
      try {
        for (const row of msg.rows ?? []) job.hooks?.onRow?.(row)
      } catch (err) {
        pending.delete(msg.id)
        cleanupJob(job)
        job.reject(err)
        w.terminate().catch(() => {})
        return
      }
      w.postMessage({ type: 'ack', id: msg.id })
      return
    }
    if (msg.type === 'affected') {
      try { job.hooks?.onRowsAffected?.(Number(msg.rowsAffected ?? 0)) } catch {}
      return
    }
    if (msg.type === 'done' || msg.type === 'pong' || msg.type === 'query' || msg.type === 'closed') {
      pending.delete(msg.id)
      cleanupJob(job)
      if (msg.type === 'pong') {
        ready = true
        version = msg.version || null
        job.resolve(version)
      } else if (msg.type === 'query') {
        job.resolve({ rows: msg.rows ?? [], columns: msg.columns ?? null })
      } else {
        job.resolve(msg)
      }
    }
  }

  const spawn = () => {
    if (worker) return worker
    const w = new WorkerCtor(WORKER_URL, {
      workerData: { filePath, readOnly, timeout: 5000, engine: profile.engine || 'sqlite' },
    })
    worker = w
    w.on('message', (msg) => dispatch(w, msg))
    w.on('error', (err) => handleExit(w, err))
    w.on('exit', (code) => handleExit(w, code === 0 ? null : new Error(`SQLite 执行线程异常退出（code ${code}）。`)))
    return w
  }

  /** 命令串行 + 统一超时/取消。cmd=stream 时 hooks 接收结果；cmd=query 返回 {rows}。 */
  const enqueue = (cmd, payload, { hooks, entry, timeoutMs } = {}) => {
    const run = tail.then(() => new Promise((resolve, reject) => {
      let w
      try { w = spawn() } catch (err) { reject(err); return }
      const id = ++seq
      const job = { id, resolve, reject, hooks, entry, timer: null, cancelFn: null }
      if (entry) {
        job.cancelFn = () => {
          if (pending.get(id) !== job) return
          pending.delete(id)
          cleanupJob(job)
          reject(cancelledError())
          w.terminate().catch(() => {})
        }
        entry._registerActive?.(job.cancelFn)
      }
      if (timeoutMs) {
        job.timer = setTimeout(() => {
          if (pending.get(id) !== job) return
          pending.delete(id)
          cleanupJob(job)
          const err = new Error(`执行超时（${Math.round(timeoutMs / 1000)} 秒）。`)
          err.code = 'ETIMEDOUT'
          reject(err)
          w.terminate().catch(() => {})
        }, Math.min(600_000, Math.max(3_000, timeoutMs)))
        if (job.timer.unref) job.timer.unref()
      }
      pending.set(id, job)
      w.postMessage({ id, cmd, ...payload })
    }))
    tail = run.then(() => {}, () => {})
    return run
  }

  const ensure = async () => {
    if (ready && worker) return version
    await enqueue('ping', {})
    return version
  }

  const impl = {
    async ensure() { return ensure() },
    get serverVersion() { return version },
    get connected() { return !!(ready && worker) },
    get filePath() { return filePath },

    async queryRows(sql, values, options) {
      await ensure()
      const res = await enqueue('query', { sql, values, options })
      return res.rows ?? []
    },

    async infoRow() {
      await ensure()
      return { serverName: filePath, login: null, currentDb: 'main' }
    },

    /** 分析（/api/db/parse 的 sqlite 口径）：逐句 EXPLAIN 编译，不执行语句本体。 */
    async validate(sql) {
      const statements = splitStatementsSqlite(sql)
      if (!statements.length) throw new Error('没有可分析的 SQL 语句。')
      const started = Date.now()
      for (const stmt of statements) await this.queryRows(`EXPLAIN ${stmt}`)
      return { mode: 'explain', durationMs: Date.now() - started, duration: Date.now() - started }
    },

    async stream(entry, sql, opts, hooks) {
      const statements = splitStatementsSqlite(sql)
      if (!statements.length) throw new Error('没有可执行的 SQL 语句。')
      await ensure()
      await enqueue('stream', { statements }, { hooks, entry, timeoutMs: opts?.timeoutMs })
    },

    async close() {
      const w = worker
      worker = null
      ready = false
      version = null
      rejectAll(new Error('连接已关闭。'))
      if (w) {
        try { w.postMessage({ id: ++seq, cmd: 'close' }) } catch {}
        setTimeout(() => { w.terminate().catch(() => {}) }, 100).unref?.()
      }
      tail = Promise.resolve()
    },
  }

  return impl
}

export function disposeAll() {}
