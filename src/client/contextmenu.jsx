// 共享右键菜单：fixed 定位 + 主题根 portal（继承 --dbw-* 令牌），越界自动回夹。
// items: [{ label, hint?, disabled?, title?, onClick }] | { sep: true }

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

function menuRoot() {
  if (typeof document === 'undefined') return null
  return document.querySelector('.dbw-root.force-dark') ?? document.querySelector('.dbw-root') ?? document.body
}

export function ContextMenu({ x, y, items, onClose }) {
  const ref = useRef(null)
  const [pos, setPos] = useState({ left: x, top: y })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768
    setPos({
      left: Math.max(4, Math.min(x, vw - r.width - 4)),
      top: Math.max(4, Math.min(y, vh - r.height - 4)),
    })
  }, [x, y])

  useEffect(() => {
    const onDown = (e) => { if (!ref.current?.contains(e.target)) onClose?.() }
    const onKey = (e) => { if (e.key === 'Escape') onClose?.() }
    const onBlur = () => onClose?.()
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [onClose])

  const root = menuRoot()
  if (!root) return null
  return createPortal(
    <div ref={ref} className="dbw-ctxmenu" style={{ left: pos.left, top: pos.top }}
      role="menu"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}>
      {items.map((item, i) => item.sep ? (
        <div className="dbw-ctxsep" key={'sep' + i} />
      ) : (
        <div key={i} role="menuitem" aria-disabled={item.disabled ? 'true' : 'false'}
          className="dbw-ctxitem" data-disabled={item.disabled ? '1' : '0'}
          title={item.title ?? undefined}
          onClick={() => {
            if (item.disabled) return
            onClose?.()
            item.onClick?.()
          }}>
          {item.label}
          {item.hint ? <span className="dbw-ctxhint">{item.hint}</span> : null}
        </div>
      ))}
    </div>,
    root,
  )
}

/** 右键事件坐标（键盘 Menu 键 clientX/Y 为 0 时退回元素左上角）。 */
export function contextPoint(e, fallbackEl) {
  let x = e.clientX
  let y = e.clientY
  if (!x && !y && fallbackEl) {
    const r = fallbackEl.getBoundingClientRect()
    x = r.left + 24
    y = r.top + 24
  }
  return { x, y }
}
