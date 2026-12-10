// 浏览器面板 API 客户端：文档相对 fetch（宿主经 ctx.connection.fetch 提供 /api/db/*）。

async function call(method, path, body) {
  const res = await fetch(path.slice(1), {   // "/api/db/x" → "api/db/x"（文档相对，随载体挂载点）
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
  if (!res.ok) {
    const err = new Error(data?.error ?? `HTTP ${res.status}`)
    for (const k of ['number', 'lineNumber', 'class', 'state', 'code', 'errors']) {
      if (data?.[k] !== undefined) err[k] = data[k]
    }
    throw err
  }
  return data
}

export const api = {
  state: () => call('GET', '/api/db/state'),
  connect: (tabId, profile) => call('POST', '/api/db/connect', {
    tabId,
    ...profile,
    // 档案身份用于宿主侧凭据保险库/AI 访问授权；旧宿主忽略未知字段。
    profileUid: profile?.profileUid ?? profile?.uid ?? undefined,
    profileLabel: profile?.profileLabel ?? profile?.name ?? undefined,
  }),
  disconnect: (tabId, opts) => call('POST', '/api/db/disconnect', { tabId, closing: !!(opts && opts.closing) }),
  databases: (tabId) => call('GET', `/api/db/databases?tab=${encodeURIComponent(tabId)}`),
  objects: (tabId, database) => call('POST', '/api/db/objects', { tabId, database }),
  columns: (tabId, schema, table, database) => call('POST', '/api/db/columns', { tabId, schema, table, database }),
  parameters: (tabId, schema, name, database) => call('POST', '/api/db/parameters', { tabId, schema, name, database }),
  foreignKeys: (tabId, database) => call('POST', '/api/db/foreignkeys', { tabId, database }),
  rowEstimate: (tabId, schema, table, database) => call('POST', '/api/db/row-estimate', { tabId, schema, table, database }),
  indexDefinition: (tabId, database, schema, table, index) => call('POST', '/api/db/index-definition', { tabId, database, schema, table, index }),
  refreshCatalog: (tabId) => call('POST', '/api/db/catalog/refresh', { tabId }),
  script: (tabId, database, schema, name, kind, mode) => call('POST', '/api/db/script', { tabId, database, schema, name, kind, mode }),
  query: (tabId, sql, timeoutMs) => call('POST', '/api/db/query', { tabId, sql, timeoutMs }),
  readQuery: (tabId, sql, timeoutMs) => call('POST', '/api/db/read-query', { tabId, sql, timeoutMs }),
  resultPage: (tabId, runId, set, offset, limit) => call('POST', '/api/db/result-page', { tabId, runId, set, offset, limit }),
  resultCsv: (tabId, runId, set, path, filter) => call('POST', '/api/db/result-csv', { tabId, runId, set, path, filter }),
  resultXlsx: (tabId, runId, set, path, filter) => call('POST', '/api/db/result-xlsx', { tabId, runId, set, path, filter }),
  plan: (tabId, sql, mode, timeoutMs) => call('POST', '/api/db/plan', { tabId, sql, mode, timeoutMs }),
  parse: (tabId, sql, timeoutMs, mode) => call('POST', '/api/db/parse', { tabId, sql, timeoutMs, mode }),
  cancelQuery: (tabId) => call('POST', '/api/db/query/cancel', { tabId }),
  openFile: (path) => call('POST', '/api/db/file/open', { path }),
  listFiles: (dir) => call('POST', '/api/db/file/list', { dir }),
  saveFile: (path, text) => call('POST', '/api/db/file/save', { path, text }),
  quoteGc: (dir, maxAgeDays, maxFiles) => call('POST', '/api/db/quote-gc', { dir, maxAgeDays, maxFiles }),
  editorSync: (tabId, text, selection, meta) => call('POST', '/api/db/editor-sync', { tabId, text, selection, ...(meta ?? {}) }),
  editorPending: (after) => call('POST', '/api/db/editor-pending', { after: Number(after) || 0 }),
  resultSync: (tabId, sets, messages, durationMs) => call('POST', '/api/db/result-sync', { tabId, sets, messages, durationMs }),
  pendingExecutes: () => call('GET', '/api/db/pending-executes'),
  pendingResults: (tabId, take = true) => call('GET', `/api/db/pending-results?tab=${encodeURIComponent(tabId)}&take=${take ? 1 : 0}`),
  echoSignal: () => call('GET', '/api/db/echo-signal'),
  stateRequest: () => call('GET', '/api/db/state-request'),
  executeDecision: (id, approve, note) => call('POST', '/api/db/execute-decision', { id, approve, note }),
  history: () => call('GET', '/api/db/history/list'),
  pushHistory: (ok, sql, ms) => call('POST', '/api/db/history', { ok, sql, ms }),
  clearHistory: () => call('POST', '/api/db/history/clear', {}),
  secrets: () => call('GET', '/api/db/secrets'),
  secretSave: (uid, password, target) => call('POST', '/api/db/secrets', { uid, password, target }),
  secretDelete: (uid) => call('POST', '/api/db/secrets/delete', { uid }),
  secretsMigrate: (items) => call('POST', '/api/db/secrets/migrate', { items }),
  grants: () => call('GET', '/api/db/grants'),
  grantSet: (profileUid, level, target) => call('POST', '/api/db/grants', { profileUid, level, target }),
  grantRevoke: (profileUid) => call('POST', '/api/db/grants/revoke', { profileUid }),
  audit: (limit = 200) => call('GET', `/api/db/audit?limit=${Number(limit) || 200}`),
}
