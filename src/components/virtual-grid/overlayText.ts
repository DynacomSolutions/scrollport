const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [role="button"]'
const OVERLAY_INERT_ATTR = 'data-sp-overlay-inert'
const OVERLAY_TEXT_ATTR = 'data-sp-overlay-text'
const OVERLAY_AUTO_ARIA_LABEL_ATTR = 'data-sp-auto-aria-label'

const overlayTextToMirror = new WeakMap<Text, HTMLSpanElement>()
const overlayMirrorToText = new WeakMap<HTMLSpanElement, Text>()

/**
 * Keep the controls of the sticky overlay usable, and mark its duplicate text inert, so that the find bar matches the group
 * row once. Returns a function that stops the observer.
 */
export function syncOverlayText(overlayEl: HTMLElement, findEnabled: boolean): (() => void) | undefined {
  const tds = overlayEl.querySelectorAll<HTMLElement>('.td')

  const restoreMirrors = (root: HTMLElement) => {
    for (const mirror of root.querySelectorAll<HTMLSpanElement>(`[${OVERLAY_TEXT_ATTR}]`)) {
      const src = overlayMirrorToText.get(mirror)
      if (src && src.parentNode === mirror.parentNode && src.data.length === 0) {
        src.data = mirror.textContent ?? ''
      }
      if (src) {
        overlayTextToMirror.delete(src)
      }
      overlayMirrorToText.delete(mirror)
      mirror.remove()
    }
  }

  const restoreAriaLabels = (root: HTMLElement) => {
    for (const el of root.querySelectorAll<HTMLElement>(`[${OVERLAY_AUTO_ARIA_LABEL_ATTR}]`)) {
      if (el.getAttribute('aria-label') === el.getAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)) {
        el.removeAttribute('aria-label')
      }
      el.removeAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)
    }
  }

  if (!findEnabled) {
    for (const td of tds) {
      restoreMirrors(td)
      restoreAriaLabels(td)
      td.removeAttribute('inert')
      for (const el of td.querySelectorAll<HTMLElement>(`[${OVERLAY_INERT_ATTR}]`)) {
        el.removeAttribute('inert')
        el.removeAttribute(OVERLAY_INERT_ATTR)
      }
    }
    return
  }

  const readVisibleLabel = (el: HTMLElement): string => {
    const parts: string[] = []
    const walk = (node: Node) => {
      if (node.nodeType === 3) {
        const t = node as Text
        if (t.data.length > 0) {
          parts.push(t.data)
        }
        return
      }
      if (node.nodeType === 1) {
        const childEl = node as HTMLElement
        if (childEl.getAttribute('aria-hidden') === 'true') {
          return
        }
        for (let c = childEl.firstChild; c; c = c.nextSibling) {
          walk(c)
        }
      }
    }
    walk(el)
    return parts.join('').replace(/\s+/g, ' ').trim()
  }

  const suppressNonInteractiveText = (container: HTMLElement) => {
    container.removeAttribute('inert')
    container.removeAttribute(OVERLAY_INERT_ATTR)

    // Prune orphaned mirror spans whose original React text node was removed.
    for (const child of Array.from(container.children)) {
      if (child.hasAttribute(OVERLAY_TEXT_ATTR)) {
        const mirror = child as HTMLSpanElement
        const src = overlayMirrorToText.get(mirror)
        if (!src || src.parentNode !== container) {
          if (src) {
            overlayTextToMirror.delete(src)
          }
          overlayMirrorToText.delete(mirror)
          mirror.remove()
        }
      }
    }

    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === 3) {
        const textNode = child as Text
        const existingMirror = overlayTextToMirror.get(textNode)
        if (textNode.data.trim().length > 0) {
          if (existingMirror && existingMirror.parentNode === container) {
            existingMirror.textContent = textNode.data
          } else {
            const mirror = container.ownerDocument.createElement('span')
            mirror.setAttribute('inert', '')
            mirror.setAttribute(OVERLAY_TEXT_ATTR, '')
            mirror.style.pointerEvents = 'none'
            mirror.textContent = textNode.data
            textNode.after(mirror)
            overlayTextToMirror.set(textNode, mirror)
            overlayMirrorToText.set(mirror, textNode)
          }
          textNode.data = ''
        } else if (existingMirror && existingMirror.parentNode === container && textNode.data.length > 0) {
          overlayTextToMirror.delete(textNode)
          overlayMirrorToText.delete(existingMirror)
          existingMirror.remove()
        }
      } else if (child.nodeType === 1) {
        const childEl = child as HTMLElement
        if (childEl.hasAttribute(OVERLAY_TEXT_ATTR)) {
          continue
        }
        if (childEl.matches(INTERACTIVE_SELECTOR) || childEl.querySelector(INTERACTIVE_SELECTOR)) {
          suppressNonInteractiveText(childEl)
        } else {
          restoreMirrors(childEl)
          childEl.setAttribute('inert', '')
          childEl.setAttribute(OVERLAY_INERT_ATTR, '')
        }
      }
    }

    if (container.matches(INTERACTIVE_SELECTOR)) {
      const hasAria = container.hasAttribute('aria-label')
      const hasAuto = container.hasAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)
      const currentAria = hasAria ? container.getAttribute('aria-label') : null
      const autoAria = hasAuto ? container.getAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR) : null
      const hasAuthorLabel = hasAria && (!hasAuto || currentAria !== autoAria)
      if (hasAuthorLabel) {
        if (hasAuto) {
          container.removeAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)
        }
      } else {
        const text = readVisibleLabel(container)
        if (text) {
          if (currentAria !== text) {
            container.setAttribute('aria-label', text)
          }
          if (autoAria !== text) {
            container.setAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR, text)
          }
        } else if (hasAuto) {
          if (hasAria && currentAria === autoAria) {
            container.removeAttribute('aria-label')
          }
          container.removeAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)
        }
      }
    }
  }

  const syncOverlay = () => {
    for (const td of overlayEl.querySelectorAll<HTMLElement>('.td')) {
      if (!td.querySelector(INTERACTIVE_SELECTOR)) {
        restoreMirrors(td)
        restoreAriaLabels(td)
        td.setAttribute('inert', '')
        continue
      }
      suppressNonInteractiveText(td)
    }
  }

  syncOverlay()

  if (typeof MutationObserver !== 'function') {
    return
  }
  const yieldOwnershipFromRecords = (records: MutationRecord[]) => {
    for (const record of records) {
      if (
        record.type === 'attributes' &&
        record.attributeName === 'aria-label' &&
        record.target.nodeType === 1
      ) {
        const targetEl = record.target as HTMLElement
        if (targetEl.hasAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)) {
          targetEl.removeAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)
        }
      }
    }
  }

  let isSyncing = false
  const observer = new MutationObserver((records) => {
    if (isSyncing) {
      return
    }
    isSyncing = true
    try {
      yieldOwnershipFromRecords(records)
      syncOverlay()
    } finally {
      observer.takeRecords()
      isSyncing = false
    }
  })
  observer.observe(overlayEl, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['aria-label'],
  })
  return () => {
    yieldOwnershipFromRecords(observer.takeRecords())
    observer.disconnect()
  }
}
