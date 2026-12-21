import type { ErrorEvent } from '@sentry/core'
import { describe, expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

import {
  reportsConfigured,
  reportsEnabled,
  scrubEvent,
  scrubText,
  tauriOptions,
} from '@/lib/sentry'

describe('crash report consent', () => {
  it('is off unless the Rust side says reports are on', async () => {
    invoke.mockResolvedValueOnce(false)
    await expect(reportsEnabled()).resolves.toBe(false)
    invoke.mockRejectedValueOnce(new Error('no tauri'))
    await expect(reportsEnabled()).resolves.toBe(false)
    invoke.mockResolvedValueOnce(true)
    await expect(reportsEnabled()).resolves.toBe(true)
    expect(invoke).toHaveBeenCalledWith('plugin:sentry|enabled')
  })

  it('hides the switch unless the Rust side has a DSN', async () => {
    invoke.mockResolvedValueOnce(false)
    await expect(reportsConfigured()).resolves.toBe(false)
    invoke.mockRejectedValueOnce(new Error('no tauri'))
    await expect(reportsConfigured()).resolves.toBe(false)
    invoke.mockResolvedValueOnce(true)
    await expect(reportsConfigured()).resolves.toBe(true)
    expect(invoke).toHaveBeenCalledWith('plugin:sentry|configured')
  })

  it('captures no replay, trace, breadcrumb, or PII by default', () => {
    expect(tauriOptions.dataCollection.userInfo).toBe(false)
    expect(tauriOptions.dataCollection.stackFrameVariables).toBe(false)
    expect(tauriOptions.tracesSampleRate).toBe(0)
    expect(tauriOptions.replaysSessionSampleRate).toBe(0)
    expect(tauriOptions.replaysOnErrorSampleRate).toBe(0)
    expect(tauriOptions.maxBreadcrumbs).toBe(0)
    expect(tauriOptions.beforeBreadcrumb?.()).toBeNull()
  })
})

describe('scrub', () => {
  it('redacts paths, urls, addresses, and quoted page text', () => {
    const scrubbed = scrubText(
      'open C:\\Users\\Pakito\\page.png at https://example.com/x, mail a@b.co, said "page text"',
    )
    for (const gone of ['Pakito', 'page.png', 'example.com', 'a@b.co', 'page text']) {
      expect(scrubbed).not.toContain(gone)
    }
  })

  it('drops user, request, extra, breadcrumbs, and frame paths', () => {
    const event = scrubEvent({
      type: undefined,
      message: 'boom',
      user: { id: 'machine-id' },
      request: { url: 'https://example.com/page' },
      extra: { page: 'text' },
      breadcrumbs: [{ message: 'clicked the page text' }],
      transaction: '/project/secret',
      contexts: { device: { name: 'Pakito-PC', model: 'X' }, custom: { page: 'text' } },
      tags: { 'event.process': 'webview', project: 'Secret Title' },
      exception: {
        values: [
          {
            type: 'Error',
            value: 'at C:\\Users\\Pakito\\page.png',
            stacktrace: {
              frames: [
                {
                  filename: 'C:\\Users\\Pakito\\src\\main.js',
                  abs_path: 'C:\\Users\\Pakito\\src\\main.js',
                  vars: { page: 'text' },
                },
              ],
            },
          },
        ],
      },
    } as ErrorEvent)

    expect(event.user).toBeUndefined()
    expect(event.request).toBeUndefined()
    expect(event.extra).toBeUndefined()
    expect(event.breadcrumbs).toBeUndefined()
    expect(event.transaction).toBeUndefined()
    expect(event.contexts?.custom).toBeUndefined()
    expect(event.contexts?.device?.name).toBeUndefined()
    expect(event.tags).toEqual({ 'event.process': 'webview' })
    const frame = event.exception?.values?.[0].stacktrace?.frames?.[0]
    expect(frame?.filename).toBe('main.js')
    expect(frame?.abs_path).toBeUndefined()
    expect(frame?.vars).toBeUndefined()
    expect(event.exception?.values?.[0].value).not.toContain('Pakito')
  })
})
