// @vitest-environment node
import { renderToString } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import * as audit from 'scrollport/audit'
import * as core from 'scrollport/core'
import { NativeFindGrid } from 'scrollport/react'
import { VirtualGridTable } from 'scrollport/table'

// The imports above use the `exports` of package.json, as a consumer does.

it.each(['table', 'card', 'auto'] as const)('ARCH-6: renders the table on a server, without a warning (%s)', (displayMode) => {
  expect(typeof window).toBe('undefined')
  const error = vi.spyOn(console, 'error')
  const html = renderToString(
    <VirtualGridTable tableId="t" data={[{ name: 'Ada' }]} columns={[{ accessorKey: 'name', header: 'Name' }]} displayMode={displayMode} nativeFind />,
  )
  expect(html).toContain(displayMode === 'card' ? 'card-wrap' : 'table-wrap')
  expect(error).not.toHaveBeenCalled()
})

it('ARCH-6: renders the grid on a server', () => {
  const error = vi.spyOn(console, 'error')
  expect(renderToString(<NativeFindGrid rowCount={3} columns={1} getRow={(i) => [`row ${i}`]} />)).toContain('row 2')
  expect(error).not.toHaveBeenCalled()
})

it('ARCH-3 and ARCH-8: says that a server has no native find, and keeps the audit out of the core', () => {
  expect(core.supportsNativeFind()).toBe(false)
  expect(core).not.toHaveProperty('auditNativeFind')
  expect(audit.auditNativeFind).toBeTypeOf('function')
})
