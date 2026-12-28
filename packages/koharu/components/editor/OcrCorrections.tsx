'use client'

import { BookmarkPlus, Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { loadDictionaries } from '@/lib/dictionaries'
import { send, useProject } from '@/lib/queries'
import { setCorrections, setSourceText } from '@/lib/scene'
import {
  applyCorrections,
  cleanCorrections,
  correctionRows,
  questionedWordSuggestions,
  replaceOccurrences,
} from '@/lib/search'
import type { LayerId } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'

/** The OCR corrections for one block, while it is reviewed: a questioned
 * word with the readings it may have meant, and a saved correction that
 * would change the text. Nothing applies itself here: applying a
 * suggestion, applying a saved correction and saving a new one are each
 * the reviewer's own click, shown before it happens. A saved correction
 * joins the project's list, where Buscar y corregir edits it. */
export function OcrCorrections({
  layer,
  source,
  locked,
}: {
  layer: LayerId
  source: string
  locked: boolean
}) {
  const { t } = useTranslation()
  const rules = useProject().data?.meta.corrections
  // The full dictionaries download on this first OCR review; once they
  // register, the words are read again against them. Until then, and
  // when a download fails, the core vocabulary answers.
  const [, setDictionariesReady] = useState(false)
  useEffect(() => {
    let held = true
    void loadDictionaries().then((loaded) => {
      if (held && loaded) setDictionariesReady(true)
    })
    return () => {
      held = false
    }
  }, [])
  const questioned = questionedWordSuggestions(source)
  const saved = applyCorrections(source, rules, 'source')
  if (!questioned.length && saved === source) return null
  const chip =
    'h-6 rounded-full px-2 text-[10px] font-medium text-amber-700 hover:bg-amber-500/10 hover:text-amber-700 dark:text-amber-300 dark:hover:text-amber-300'
  const rows = questioned.flatMap(({ word, suggestions }) =>
    suggestions.map((suggestion) => ({ word, suggestion })),
  )
  const apply = (word: string, suggestion: string) => {
    const text = replaceOccurrences(source, word, suggestion, {
      wholeWord: true,
      caseSensitive: true,
    }).text
    send(setSourceText, layer, text)
  }
  const save = (word: string, suggestion: string) => {
    const row = {
      find: word,
      replace: suggestion,
      field: 'source' as const,
      enabled: true,
      wholeWord: true,
      caseSensitive: false,
    }
    send(setCorrections, cleanCorrections([...correctionRows(rules), row]))
  }
  return (
    <div className='mt-1 flex flex-wrap items-center gap-1'>
      <span className='text-[10px] font-medium text-muted-foreground'>
        {t('story.review.ocr.corrections')}
      </span>
      {saved !== source && (
        <Button
          type='button'
          variant='ghost'
          size='xs'
          className={chip}
          disabled={locked}
          title={saved}
          onClick={() => send(setSourceText, layer, saved)}
        >
          <Check className='size-3' />
          {t('story.review.ocr.applySaved')}
        </Button>
      )}
      {rows.map(({ word, suggestion }) => {
        const held = (rules ?? []).some(
          (rule) =>
            rule.find.toLocaleLowerCase() === word.toLocaleLowerCase() &&
            rule.replace.toLocaleLowerCase() === suggestion.toLocaleLowerCase() &&
            (rule.field ?? 'both') !== 'translation',
        )
        const saveLabel = held
          ? 'story.review.ocr.savedCorrection'
          : 'story.review.ocr.saveCorrection'
        return (
          <span key={`${word}-${suggestion}`} className='inline-flex items-center'>
            <Button
              type='button'
              variant='ghost'
              size='xs'
              className={chip}
              disabled={locked}
              aria-label={t('story.review.ocr.applySuggestion', { word, suggestion })}
              onClick={() => apply(word, suggestion)}
            >
              {word} → {suggestion}
            </Button>
            <Button
              type='button'
              variant='ghost'
              size='icon-xs'
              className='size-6 rounded-full text-muted-foreground hover:text-foreground'
              disabled={locked || held}
              aria-label={t(saveLabel, { word, suggestion })}
              title={t(saveLabel, { word, suggestion })}
              onClick={() => save(word, suggestion)}
            >
              {held ? <Check className='size-3' /> : <BookmarkPlus className='size-3' />}
            </Button>
          </span>
        )
      })}
    </div>
  )
}
