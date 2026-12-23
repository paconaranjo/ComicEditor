'use client'

import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  PreferencePage,
  PreferenceRow,
  PreferenceSection,
} from '@/components/preferences/PreferenceFields'
import { commands, type BridgeInfo } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'

/** The Photoshop panel's bridge: where it connects on this machine and the
 * code it pairs with for this run. The code changes once a panel pairs, so
 * this page reads it again on refresh. */
export function PhotoshopPreferences() {
  const { t } = useTranslation()
  const [bridge, setBridge] = useState<BridgeInfo | null>(null)

  const read = useCallback(() => {
    commands
      .getPhotoshopBridge()
      .then(setBridge)
      .catch(() => setBridge(null))
  }, [])

  useEffect(read, [read])

  const reset = useCallback(() => {
    commands
      .resetPhotoshopBridge()
      .then(setBridge)
      .catch(() => setBridge(null))
  }, [])

  return (
    <PreferencePage
      title={t('settings.photoshop.title')}
      description={t('settings.photoshop.description')}
    >
      <PreferenceSection title={t('settings.photoshop.bridge')}>
        <PreferenceRow
          title={t('settings.photoshop.code')}
          description={t('settings.photoshop.codeDescription')}
        >
          <div className='flex items-center gap-3'>
            <span className='font-mono text-[20px] font-semibold tracking-[0.3em]'>
              {bridge?.code ?? '······'}
            </span>
            <Button type='button' variant='outline' size='sm' onClick={read}>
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
            <Button type='button' variant='outline' size='sm' onClick={reset}>
              {t('settings.photoshop.reset')}
            </Button>
          </div>
        </PreferenceRow>
      </PreferenceSection>
    </PreferencePage>
  )
}
