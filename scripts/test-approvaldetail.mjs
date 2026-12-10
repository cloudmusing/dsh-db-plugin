// 原生审批卡详情：按 callId 从聊天快照取工具调用参数（db 工具 sql，其余沿用内建 command 口径）。
import assert from 'node:assert/strict'
import { toolArgOf } from '../src/client/approvaldetail.js'

const call = (callId, args, extra = {}) => ({
  kind: 'tool-call',
  data: { root: { callId, name: 'db_execute', argsRaw: typeof args === 'string' ? args : JSON.stringify(args), ...extra } },
})
const snap = (...nodes) => ({ nodes: new Map(nodes.map((n, i) => [`n${i}`, n])) })

// 多行脚本原样返回（审批卡 pre-wrap 呈现）
const sql = "UPDATE dbo.Users SET Name = N'张三' WHERE Id = 1;\nSELECT * FROM dbo.Users;\nGO"
assert.equal(toolArgOf(snap(call('c1', { sql, tab: 't1' })), 'c1', 'sql'), sql)

// 非 db 工具：沿用 chat 内建 ApprovalCommand 的 args.command
assert.equal(toolArgOf(snap(call('c2', { command: 'ls -la' })), 'c2', 'command'), 'ls -la')

// 不匹配的 callId / 无快照 / 参数非 JSON / 字段非字符串 → null（卡片不渲染详情）
assert.equal(toolArgOf(snap(call('c1', { sql })), 'c9', 'sql'), null)
assert.equal(toolArgOf(null, 'c1', 'sql'), null)
assert.equal(toolArgOf({}, 'c1', 'sql'), null)
assert.equal(toolArgOf(snap(call('c3', '{"sql":')), 'c3', 'sql'), null)
assert.equal(toolArgOf(snap(call('c4', { sql: 42 })), 'c4', 'sql'), null)
assert.equal(toolArgOf(snap(call('c5', {})), 'c5', 'sql'), null)
assert.equal(toolArgOf(snap(call('c6', { sql })), undefined, 'sql'), null)

// 根节点带 kind 的节点照内建逻辑跳过（非工具调用根）
const withKind = { kind: 'tool-call', data: { root: { callId: 'c7', argsRaw: '{"sql":"x"}', kind: 'other' } } }
assert.equal(toolArgOf(snap(withKind), 'c7', 'sql'), null)

// 首个匹配节点即返回（重复 callId 时与内建一致，不再往后找）
const dup = snap(call('c8', { command: 'echo' }), call('c8', { sql }))
assert.equal(toolArgOf(dup, 'c8', 'sql'), null)
assert.equal(toolArgOf(dup, 'c8', 'command'), 'echo')

console.log('test-approvaldetail: ok')
