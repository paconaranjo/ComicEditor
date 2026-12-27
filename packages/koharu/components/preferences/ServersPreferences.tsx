'use client'

import { Check, Copy, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  PreferencePage,
  PreferenceRow,
  PreferenceSection,
} from '@/components/preferences/PreferenceFields'
import { commands, type BridgeInfo, type McpInfo } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import { Input } from '@koharu/ui/components/input'
import { Switch } from '@koharu/ui/components/switch'

/** The local servers other programs connect to: the Photoshop panel's
 * bridge, paired with this run's code, and the MCP server for outside
 * agents, off unless turned on here and guarded by its token. */
export function ServersPreferences() {
  const { t } = useTranslation()
  const [bridge, setBridge] = useState<BridgeInfo | null>(null)
  const [mcp, setMcp] = useState<McpInfo | null>(null)
  const [copied, setCopied] = useState(false)

  const readBridge = useCallback(() => {
    commands
      .getPhotoshopBridge()
      .then(setBridge)
      .catch(() => setBridge(null))
  }, [])

  useEffect(readBridge, [readBridge])
  useEffect(() => {
    commands
      .getMcpServer()
      .then(setMcp)
      .catch(() => setMcp(null))
  }, [])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 3200)
    return () => clearTimeout(timer)
  }, [copied])

  const resetBridge = useCallback(() => {
    commands
      .resetPhotoshopBridge()
      .then(setBridge)
      .catch(() => setBridge(null))
  }, [])

  const setMcpEnabled = useCallback((enabled: boolean) => {
    commands
      .setMcpServer(enabled)
      .then(setMcp)
      .catch(() => setMcp(null))
  }, [])

  const regenerateToken = useCallback(() => {
    commands
      .regenerateMcpToken()
      .then(setMcp)
      .catch(() => setMcp(null))
  }, [])

  return (
    <PreferencePage
      title={t('settings.servers.title')}
      description={t('settings.servers.description')}
    >
      <PreferenceSection
        title={t('settings.photoshop.title')}
        description={t('settings.photoshop.description')}
      >
        <PreferenceRow
          title={t('settings.photoshop.code')}
          description={t('settings.photoshop.codeDescription')}
        >
          <div className='flex items-center gap-3'>
            <span className='font-mono text-[20px] font-semibold tracking-[0.3em]'>
              {bridge?.code ?? '······'}
            </span>
            <Button type='button' variant='outline' size='sm' onClick={readBridge}>
              <RefreshCw className='size-3.5' /> {t('settings.photoshop.refresh')}
            </Button>
          </div>
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.photoshop.state')}
          description={t('settings.photoshop.stateDescription', {
            port: bridge?.port ?? 7879,
          })}
        >
          <div className='flex items-center gap-3'>
            <span className='text-[12px]'>
              {bridge?.blocked
                ? t('settings.photoshop.blocked')
                : bridge?.paired
                  ? t('settings.photoshop.paired')
                  : t('settings.photoshop.unpaired')}
            </span>
            <Button type='button' variant='outline' size='sm' onClick={resetBridge}>
              {t('settings.photoshop.reset')}
            </Button>
          </div>
        </PreferenceRow>
      </PreferenceSection>
      <PreferenceSection
        title={t('settings.mcp.title')}
        description={t('settings.mcp.description')}
      >
        <PreferenceRow
          title={t('settings.mcp.enable')}
          description={t('settings.mcp.enableDescription', {
            port: mcp?.port ?? 7878,
          })}
        >
          <div className='flex items-center gap-3'>
            <span className='text-[12px]'>
              {mcp?.running
                ? t('settings.mcp.running')
                : mcp?.enabled
                  ? t('settings.mcp.notRunning')
                  : t('settings.mcp.off')}
            </span>
            <Switch
              aria-label={t('settings.mcp.enable')}
              checked={mcp?.enabled ?? false}
              onCheckedChange={setMcpEnabled}
            />
          </div>
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.mcp.token')}
          description={t('settings.mcp.tokenDescription')}
        >
          <div className='flex items-center gap-2'>
            <Input
              readOnly
              value={mcp?.token ?? ''}
              placeholder={t('settings.mcp.noToken')}
              aria-label={t('settings.mcp.token')}
              className='h-8 min-w-0 flex-1 font-mono text-[11px]'
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={!mcp?.token}
              onClick={() =>
                mcp?.token &&
                void navigator.clipboard
                  .writeText(mcp.token)
                  .then(() => setCopied(true))
              }
            >
              {copied ? (
                <Check className='size-3.5' />
              ) : (
                <Copy className='size-3.5' />
              )}{' '}
              {t(copied ? 'settings.mcp.copied' : 'settings.mcp.copy')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='sm'
              onClick={regenerateToken}
            >
              <RefreshCw className='size-3.5' /> {t('settings.mcp.regenerate')}
            </Button>
          </div>
        </PreferenceRow>
      </PreferenceSection>
    </PreferencePage>
  )
}
