'use client'

import { Download, Plus, Trash2, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { loadDictionary } from '@/lib/dictionaries'
import {
  findLayer,
  isBlockLayer,
  isLockedLayer,
  isTextLayer,
  numbering,
  plainText,
} from '@/lib/document'
import { pageStoryQuery, queryClient, send, usePreferences, useProject } from '@/lib/queries'
import { replaceTexts, setCorrections } from '@/lib/scene'
import {
  applyCorrections,
  cleanCorrections,
  correctionRows,
  correctionsJson,
  findMatches,
  parseCorrections,
  replaceOccurrences,
  spellIssues,
  type CorrectionRow,
  type SearchEntry,
  type SearchField,
  type SearchMatch,
  type SpellIssue,
  type SpellLanguage,
} from '@/lib/search'
import { languageName } from '@/lib/translation'
import type { PageId, PageSummary } from '@koharu/ipc/protocol'
import { commands } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'

/** What a consistency warning in the list asks the search to look for. */
export interface SearchSeed {
  query: string
  nonce: number
}

/** Find and fix, above the story list: literal search across the shown page
 * or the whole project, in the OCR source, the translation, or both, with
 * every change previewed by its simple number before one or all are
 * applied as a single undo step; a spelling pass over the same texts that
 * suggests and never corrects on its own; and the persistent corrections,
 * the rules OCR and translation apply themselves from then on, which can
 * also be applied to the project by hand. */
export function SearchPanel({
  pages,
  shown,
  seed,
  open,
}: {
  pages: PageSummary[]
  shown: PageId | null
  seed: SearchSeed | null
  /** Unfolded from Story's tool line, which owns which tool is open. */
  open: boolean
}) {
  const { t, i18n } = useTranslation()
  const project = useProject().data
  const target = usePreferences().data?.pipeline?.translator?.target ?? 'es'
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [fields, setFields] = useState<'both' | SearchField>('both')
  const [scope, setScope] = useState<'page' | 'project'>('project')
  const [wholeWord, setWholeWord] = useState(true)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [skipApproved, setSkipApproved] = useState(true)
  const [sourceLanguage, setSourceLanguage] = useState<SpellLanguage>('en')
  const [matches, setMatches] = useState<SearchMatch[] | null>(null)
  const [spelling, setSpelling] = useState<SpellIssue[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [applied, setApplied] = useState<number | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const rules = correctionRows(project?.meta.corrections)

  // A consistency warning clicked in the list opens the panel on its text
  // (Story unfolds it; the seed only fills the query in).
  useEffect(() => {
    if (!seed) return
    setQuery(seed.query)
    setFields('source')
    setMatches(null)
    setSpelling(null)
  }, [seed])

  /** The texts in scope, each page read as Story reads it, in reading
   * order with its simple number. A whole project loads its pages
   * here, on the click, not before. */
  const entries = async (): Promise<SearchEntry[]> => {
    const wanted = scope === 'page' ? pages.filter((page) => page.id === shown) : pages
    const found: SearchEntry[] = []
    for (const page of wanted) {
      const data = await queryClient.fetchQuery(pageStoryQuery(page.id))
      const labels = numbering(data.page.layers)
      const number = pages.findIndex((each) => each.id === page.id) + 1
      for (const id of data.story) {
        const placed = findLayer(data.page.layers, id)
        if (!placed) continue
        const { layer } = placed
        const base = {
          page: page.id,
          pageNumber: number,
          label: labels.get(layer.id) ?? '',
          layer: layer.id,
          locked: isLockedLayer(placed),
        }
        if (isBlockLayer(layer)) {
          found.push(
            {
              ...base,
              field: 'source',
              text: plainText(layer.source),
              approved: Boolean(layer.approved),
            },
            {
              ...base,
              field: 'translation',
              text: plainText(layer.translation),
              approved: Boolean(layer.approved),
            },
          )
        } else if (isTextLayer(layer)) {
          found.push({ ...base, field: 'translation', text: plainText(layer), approved: false })
        }
      }
    }
    return found
  }

  const run = async () => {
    setBusy(true)
    setApplied(null)
    try {
      const texts = await entries()
      setMatches(
        findMatches(texts, query, replacement, {
          fields,
          wholeWord,
          caseSensitive,
          skipApproved,
        }),
      )
      const targetLanguage = (['en', 'es', 'fr'] as const).find((language) =>
        target.toLocaleLowerCase().startsWith(language),
      )
      // The full dictionaries download on this first spelling use; a
      // language that cannot be fetched keeps its core vocabulary.
      await Promise.all(
        (targetLanguage ? [sourceLanguage, targetLanguage] : [sourceLanguage]).map((language) =>
          loadDictionary(language),
        ),
      )
      setSpelling(
        spellIssues(
          texts.filter((entry) => fields === 'both' || entry.field === fields),
          { source: sourceLanguage, translation: targetLanguage ?? null },
          [
            ...(project?.meta.glossary ?? []).flatMap((term) => [term.source, term.target ?? '']),
            ...(project?.meta.memory ?? []).flatMap((entry) => [entry.source, entry.target]),
          ],
          skipApproved,
        ),
      )
    } finally {
      setBusy(false)
    }
  }

  const applyMatches = (chosen: SearchMatch[]) => {
    if (!chosen.length) return
    send(
      replaceTexts,
      chosen.map(({ entry, replaced }) => ({
        layer: entry.layer,
        field: entry.field,
        text: replaced,
      })),
    )
    setApplied(chosen.reduce((total, match) => total + match.count, 0))
    setMatches((held) => held?.filter((match) => !chosen.includes(match)) ?? null)
  }

  const applySuggestion = (issue: SpellIssue, suggestion: string) => {
    const { text } = replaceOccurrences(issue.entry.text, issue.word, suggestion, {
      wholeWord: true,
      caseSensitive: false,
    })
    send(replaceTexts, [{ layer: issue.entry.layer, field: issue.entry.field, text }])
    setSpelling((held) => held?.filter((each) => each !== issue) ?? null)
  }

  const saveRules = (rows: CorrectionRow[]) => send(setCorrections, cleanCorrections(rows))

  /** The persistent rules applied by hand to every text in scope, as one
   * undo step; locked and, while the box holds, approved texts are left. */
  const applyRules = async () => {
    setBusy(true)
    try {
      const edits = (await entries())
        .filter((entry) => !entry.locked && !(skipApproved && entry.approved))
        .map((entry) => ({
          layer: entry.layer,
          field: entry.field,
          text: applyCorrections(entry.text, project?.meta.corrections, entry.field),
          before: entry.text,
        }))
        .filter((edit) => edit.text !== edit.before)
      if (edits.length) send(replaceTexts, edits)
      setApplied(edits.length)
      setMatches(null)
      setSpelling(null)
    } finally {
      setBusy(false)
    }
  }

  const field =
    'h-6 min-w-0 flex-1 rounded-none border-b border-border/60 bg-transparent px-1 text-[11px] leading-4 outline-none focus-visible:border-primary disabled:opacity-50'
  const check = 'flex items-center gap-0.5 text-[9px] text-muted-foreground'
  // A native popup keeps the system surface, so its options take Canvas colours
  // instead of inheriting the panel's light-on-dark text.
  const option = 'bg-[Canvas] text-[CanvasText]'
  return (
    <section className={open ? 'px-3 pt-0.5 pb-2.5' : undefined}>
      {open && (
        <div className='grid gap-1'>
          <input
            aria-label={t('story.search.query')}
            placeholder={t('story.search.query')}
            className={field}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void run()
            }}
          />
          <input
            aria-label={t('story.search.replacement')}
            placeholder={t('story.search.replacement')}
            className={field}
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
          />
          <div className='flex gap-1'>
            <select
              aria-label={t('story.search.fields')}
              className={field}
              value={fields}
              onChange={(event) => setFields(event.target.value as typeof fields)}
            >
              <option value='both' className={option}>
                {t('story.search.both')}
              </option>
              <option value='source' className={option}>
                {t('inspector.source')}
              </option>
              <option value='translation' className={option}>
                {t('inspector.translation')}
              </option>
            </select>
            <select
              aria-label={t('story.search.scope')}
              className={field}
              value={scope}
              onChange={(event) => setScope(event.target.value as typeof scope)}
            >
              <option value='page' className={option}>
                {t('story.search.page')}
              </option>
              <option value='project' className={option}>
                {t('story.search.project')}
              </option>
            </select>
            <select
              aria-label={t('story.search.sourceLanguage')}
              className={field}
              value={sourceLanguage}
              onChange={(event) => setSourceLanguage(event.target.value as SpellLanguage)}
            >
              {(['en', 'es', 'fr'] as const).map((language) => {
                const name = languageName(language, i18n.language)
                return (
                  <option key={language} value={language} className={option}>
                    {name.charAt(0).toLocaleUpperCase(i18n.language) + name.slice(1)}
                  </option>
                )
              })}
            </select>
          </div>
          <div className='flex flex-wrap gap-x-2 gap-y-0.5'>
            <label className={check}>
              <input
                type='checkbox'
                checked={wholeWord}
                onChange={(event) => setWholeWord(event.target.checked)}
              />
              {t('story.search.wholeWord')}
            </label>
            <label className={check}>
              <input
                type='checkbox'
                checked={caseSensitive}
                onChange={(event) => setCaseSensitive(event.target.checked)}
              />
              {t('story.search.caseSensitive')}
            </label>
            <label className={check}>
              <input
                type='checkbox'
                checked={skipApproved}
                onChange={(event) => setSkipApproved(event.target.checked)}
              />
              {t('story.search.skipApproved')}
            </label>
          </div>
          <div className='flex flex-wrap items-center gap-1'>
            <Button
              type='button'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              disabled={busy || !query.trim()}
              onClick={() => void run()}
            >
              {t('story.search.search')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              disabled={busy || !matches?.length}
              onClick={() => matches && applyMatches(matches)}
            >
              {t('story.search.replaceAll')}
            </Button>
            <Button
              type='button'
              variant='ghost'
              size='xs'
              className='h-5 px-1 text-[10px] text-muted-foreground'
              disabled={!query.trim()}
              title={t('story.search.keepHint')}
              onClick={() =>
                saveRules([
                  ...rules,
                  {
                    find: query,
                    replace: replacement,
                    field: fields,
                    enabled: true,
                    wholeWord,
                    caseSensitive,
                  },
                ])
              }
            >
              <Plus className='size-3' />
              {t('story.search.keep')}
            </Button>
          </div>
          {applied !== null && (
            <p className='px-1 text-[10px] leading-4 text-muted-foreground'>
              {t('story.search.applied', { count: applied })}
            </p>
          )}
          {matches !== null &&
            (matches.length === 0 ? (
              <p className='px-1 text-[10px] leading-4 text-muted-foreground'>
                {t('story.search.noResults')}
              </p>
            ) : (
              <>
                <p className='px-1 text-[10px] leading-4 text-muted-foreground'>
                  {t('story.search.results', {
                    count: matches.reduce((total, match) => total + match.count, 0),
                  })}
                </p>
                {matches.slice(0, 100).map((match) => (
                  <div
                    key={`${match.entry.layer}-${match.entry.field}`}
                    className='grid gap-0.5 border-t border-border/40 px-1 py-1.5'
                  >
                    <div className='flex items-center gap-1 text-[9px] text-muted-foreground'>
                      <span className='font-semibold text-primary tabular-nums'>
                        {match.entry.label}
                      </span>
                      <span>
                        {t('navigator.pageNumber', { number: match.entry.pageNumber })} ·{' '}
                        {t(
                          match.entry.field === 'source'
                            ? 'inspector.source'
                            : 'inspector.translation',
                        )}
                      </span>
                      <Button
                        type='button'
                        variant='outline'
                        size='xs'
                        className='ml-auto h-5 px-1.5 text-[9px]'
                        onClick={() => applyMatches([match])}
                      >
                        {t('story.search.apply')}
                      </Button>
                    </div>
                    <p className='text-[11px] leading-4 break-words'>
                      <del className='text-red-600 dark:text-red-300'>{match.entry.text}</del>
                    </p>
                    <p className='text-[11px] leading-4 break-words'>
                      <ins className='text-emerald-700 no-underline dark:text-emerald-300'>
                        {match.replaced}
                      </ins>
                    </p>
                  </div>
                ))}
                {matches.length > 100 && (
                  <p className='px-1 text-[10px] text-muted-foreground'>
                    {t('story.memory.more', { count: matches.length - 100 })}
                  </p>
                )}
              </>
            ))}
          {spelling !== null && spelling.length > 0 && (
            <>
              <p className='px-1 pt-1 text-[10px] font-semibold text-muted-foreground'>
                {t('story.search.spelling')}
              </p>
              {spelling.slice(0, 100).map((issue) => (
                <div
                  key={`${issue.entry.layer}-${issue.entry.field}-${issue.word}`}
                  className='flex flex-wrap items-center gap-1 px-1 text-[11px]'
                >
                  <span className='font-semibold text-primary tabular-nums'>
                    {issue.entry.label}
                  </span>
                  <Tooltip>
                    <TooltipTrigger
                      aria-label={issue.word}
                      className='min-w-0 rounded-sm text-left wrap-anywhere text-amber-700 outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-amber-300'
                    >
                      {issue.word}
                    </TooltipTrigger>
                    <TooltipContent className='max-w-64 wrap-anywhere'>{issue.word}</TooltipContent>
                  </Tooltip>
                  <span aria-hidden>→</span>
                  {issue.suggestions.map((suggestion) => (
                    <Tooltip key={suggestion}>
                      <TooltipTrigger
                        render={
                          <Button
                            type='button'
                            variant='outline'
                            size='xs'
                            className='min-h-5 max-w-full min-w-0 px-1.5 py-0.5 text-[10px] whitespace-normal'
                            aria-label={`${t('story.search.apply')}: ${suggestion}`}
                            onClick={() => applySuggestion(issue, suggestion)}
                          />
                        }
                      >
                        <span className='min-w-0 wrap-anywhere'>{suggestion}</span>
                      </TooltipTrigger>
                      <TooltipContent className='max-w-64 wrap-anywhere'>
                        {t('story.search.apply')}: {suggestion}
                      </TooltipContent>
                    </Tooltip>
                  ))}
                </div>
              ))}
            </>
          )}
          <p className='px-1 pt-1 text-[10px] font-semibold text-muted-foreground'>
            {t('story.search.rules')}
          </p>
          {rules.length === 0 && (
            <p className='px-1 text-[10px] leading-4 text-muted-foreground'>
              {t('story.search.rulesEmpty')}
            </p>
          )}
          {rules.map((rule, at) => (
            <div key={at} className='flex items-center gap-1'>
              <input
                type='checkbox'
                aria-label={t('story.search.enabled')}
                checked={rule.enabled}
                onChange={(event) =>
                  saveRules(
                    rules.map((each, index) =>
                      index === at ? { ...each, enabled: event.target.checked } : each,
                    ),
                  )
                }
              />
              <span
                className='min-w-0 flex-1 truncate text-[11px]'
                title={`${rule.find} → ${rule.replace}`}
              >
                {rule.find} → {rule.replace}
              </span>
              <select
                aria-label={t('story.search.fields')}
                className='h-6 shrink-0 rounded-md bg-background px-1 text-[10px]'
                value={rule.field}
                onChange={(event) =>
                  saveRules(
                    rules.map((each, index) =>
                      index === at
                        ? { ...each, field: event.target.value as CorrectionRow['field'] }
                        : each,
                    ),
                  )
                }
              >
                <option value='both' className={option}>
                  {t('story.search.both')}
                </option>
                <option value='source' className={option}>
                  {t('inspector.source')}
                </option>
                <option value='translation' className={option}>
                  {t('inspector.translation')}
                </option>
              </select>
              <Button
                type='button'
                variant='ghost'
                size='icon-xs'
                aria-label={t('story.search.removeRule')}
                className='size-5 shrink-0 text-muted-foreground'
                onClick={() => saveRules(rules.filter((_, index) => index !== at))}
              >
                <Trash2 className='size-3' />
              </Button>
            </div>
          ))}
          <div className='flex flex-wrap items-center gap-1'>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              disabled={busy || rules.length === 0}
              onClick={() => void applyRules()}
            >
              {t('story.search.applyRules')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              onClick={() => file.current?.click()}
            >
              <Upload className='size-3' />
              {t('story.glossary.import')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              disabled={rules.length === 0}
              onClick={() =>
                void commands.saveTextFile(
                  'corrections.json',
                  correctionsJson(cleanCorrections(rules)),
                )
              }
            >
              <Download className='size-3' />
              {t('story.glossary.export')}
            </Button>
            <input
              ref={file}
              type='file'
              accept='.json,.txt,.tsv,text/plain,application/json'
              className='hidden'
              onChange={async (event) => {
                const chosen = event.target.files?.[0]
                event.target.value = ''
                if (chosen) {
                  saveRules([...rules, ...correctionRows(parseCorrections(await chosen.text()))])
                }
              }}
            />
          </div>
          <p className='px-1 text-[9px] leading-3 text-muted-foreground'>
            {t('story.search.rulesHint')}
          </p>
        </div>
      )}
    </section>
  )
}
