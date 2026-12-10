// 原生审批卡详情：按 callId 从聊天快照反查工具调用的某个字符串参数。
// 本插件注册的 conversation.approval.detail 会顶掉内建 ApprovalCommand（single 槽后注册者胜出），
// 因此非 db 工具必须继续取 args.command 展示，否则 bash 等审批的详情会消失。
// 选择器只回传字符串（useChat 要求 getSnapshot 值稳定，不能每次新建对象）。

export function toolArgOf(snapshot, callId, key) {
  if (callId === undefined || callId === null) return null
  if (!snapshot?.nodes?.values) return null
  for (const node of snapshot.nodes.values()) {
    const root = node?.kind === 'tool-call' ? node.data?.root : undefined
    if (!root || root.callId !== callId || 'kind' in root) continue
    try {
      const args = JSON.parse(root.argsRaw)
      return typeof args?.[key] === 'string' ? args[key] : null
    } catch {
      return null
    }
  }
  return null
}
