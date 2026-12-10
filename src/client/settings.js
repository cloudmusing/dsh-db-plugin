// 工作台设置（对齐 LegacySQL SqlPaneSettings / SqlPaneSettingsStore 的 Web 版）：
// 字体族/字号即时生效并持久化到 localStorage；开关六项默认全开。多面板实例
// （右栏 tab + 全屏主面板）经同一外部存储订阅，任一实例改动即时同步。

import { useSyncExternalStore } from 'react'
import { DEFAULT_SHORTCUTS, normalizeShortcuts } from './shortcuts.js'

const KEY = 'dsh-db-plugin.settings.v1'
const LEGACY_ECHO_KEY = 'dsh-db-plugin.echo'

export const DEFAULT_SETTINGS = {
  fontFamily: 'Cascadia Mono',
  fontSize: 13,
  echo: true,          // 工具执行回显总闸
  parseCompile: false, // 分析按钮深度：false=仅语法（SSMS Parse 口径）；true=语法+编译（SET NOEXEC，不执行）
  completion: true,    // 内置补全
  rankByUsage: true,   // 常用对象优先（历史使用频度）
  hover: true,         // 悬停信息
  snippets: true,      // 代码片段 + Tab 停靠
  lint: true,          // 静态检查
  shortcuts: { ...DEFAULT_SHORTCUTS },   // 命令栏图标快捷键（动作 id → 组合键，可空=禁用）
}

const normFamily = (v) => {
  const s = typeof v === 'string' ? v.replace(/[";{}<>]/g, '').trim() : ''
  return s || DEFAULT_SETTINGS.fontFamily
}
const clampSize = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.fontSize
  return Math.min(28, Math.max(9, Math.round(n * 2) / 2))
}

function normalize(raw) {
  const s = raw && typeof raw === 'object' ? raw : {}
  return {
    fontFamily: normFamily(s.fontFamily),
    fontSize: clampSize(s.fontSize),
    echo: s.echo !== false,
    parseCompile: s.parseCompile === true,
    completion: s.completion !== false,
    rankByUsage: s.rankByUsage !== false,
    hover: s.hover !== false,
    snippets: s.snippets !== false,
    lint: s.lint !== false,
    shortcuts: normalizeShortcuts(s.shortcuts),
  }
}

function load() {
  let raw = null
  try { raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') } catch { raw = null }
  const s = normalize(raw)
  if (!raw || typeof raw !== 'object') {
    // 旧版仅持久化回显键（命令栏眼睛按钮）：无设置 blob 时继承
    try { if (localStorage.getItem(LEGACY_ECHO_KEY) === '0') s.echo = false } catch { /* 忽略 */ }
  }
  return s
}

let current = load()
const listeners = new Set()

export function getSettings() { return current }

export function updateSettings(patch) {
  const next = normalize({ ...current, ...patch })
  if (JSON.stringify(next) === JSON.stringify(current)) return
  current = next
  try { localStorage.setItem(KEY, JSON.stringify(current)) } catch { /* 内存态照常生效 */ }
  for (const l of listeners) l()
}

export function useSettings() {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } },
    () => current,
  )
}

/** 编辑器字体 CSS 栈（预览与 CodeMirror 共用）。 */
export function editorFontStack(family) {
  const fam = normFamily(family)
  const fallbacks = ['Cascadia Mono', 'Consolas', 'Courier New']
    .filter((f) => f.toLowerCase() !== fam.toLowerCase())
    .map((f) => `'${f}'`)
  return [`"${fam}"`, ...fallbacks, 'monospace'].join(', ')
}
