'use client'

import { useMutation } from '@tanstack/react-query'
import { defaultRangeExtractor, observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { Check, Eye, EyeOff, Languages, MoreHorizontal, Plus, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CommitTextarea } from '@/components/controls/CommitTextarea'
import { GlossaryPanel } from '@/components/editor/GlossaryPanel'
import { MemoryPanel } from '@/components/editor/MemoryPanel'
import { SearchPanel, type SearchSeed } from '@/components/editor/SearchPanel'
import {
  blockStatus,
  findLayer,
  isBlockLayer,
  isLockedLayer,
  isTextLayer,
  numbering,
  plainText,
  reviewIssues,
  type BlockLayer,
  type ReviewIssue,
  type BlockStatus,
  type TextLayer,
} from '@/lib/document'
import { labelDefs, type LabelId } from '@/lib/labels'
import { pageStoryQuery, queryClient, send, usePageStory, useProject } from '@/lib/queries'
import {
  deleteLayers,
  setAlternatives,
  setApproved,
  setDoubtful,
  setSourceText,
  setText,
} from '@/lib/scene'
import { useShortcut } from '@/lib/shortcuts'
import { useKoharuStore } from '@/lib/store'
import { commands, type LayerId, type PageId } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@koharu/ui/components/dropdown-menu'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import { toast } from '@koharu/ui/components/toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'
import { cn } from '@koharu/ui/lib/utils'

/** Every page's texts in page order, each page's in the scene's reading order, as Clip Studio
 * Paint EX's Story Editor shows a work's text: a block's source and translation, and a text
 * layer's text, the hidden ones left out, each numbered as the canvas numbers it while Story shows.
 * A page's texts load as the list reaches them. Editing a field edits its layer; focusing it
 * selects the layer, showing its page first when the canvas shows another, as the page rail does.
 * Scrolling only browses: the list scrolls to the page the canvas shows when that changes, unless
 * the change came from the list itself, and to a text the canvas or Layers selects. */
export function StoryPanel() {
  const { t } = useTranslation()
  const project = useProject().data
  const pages = project?.pages ?? []
  const shown = project?.page ?? null
  const list = useRef<HTMLDivElement>(null)
  // The page holding the focused field, kept mounted while it scrolls away, so an edit in
  // progress, or a composition, isn't lost with its field.
  const [focused, setFocused] = useState<PageId | null>(null)
  const [filter, setFilter] = useState<BlockStatus | null>(null)
  const [seed, setSeed] = useState<SearchSeed | null>(null)
  const focusedIndex = pages.findIndex((page) => page.id === focused)
  const virtualizer = useVirtualizer({
    count: pages.length,
    getScrollElement: () => list.current,
    getItemKey: (index) => pages[index]?.id ?? index,
    estimateSize: () => 160,
    overscan: 2,
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range)
      return focusedIndex < 0 || indexes.includes(focusedIndex)
        ? indexes
        : [...indexes, focusedIndex].sort((a, b) => a - b)
    },
    initialRect: { width: 280, height: 600 },
    observeElementRect: (instance, callback) =>
      observeElementRect(instance, (rect) =>
        callback({ width: rect.width || 280, height: rect.height || 600 }),
      ),
  })

  const shownIndex = pages.findIndex((page) => page.id === shown)
  useEffect(() => {
    if (shownIndex < 0 || list.current?.contains(document.activeElement)) return
    virtualizer.scrollToIndex(shownIndex, { align: 'start' })
  }, [shownIndex, virtualizer])

  // The selected text moves as its page and those before it load and are measured, each a render
  // of this list, so it's kept in view until the user scrolls.
  const selected = useKoharuStore((state) => state.selectedLayers)
  const following = useRef(true)
  useLayoutEffect(() => {
    following.current = true
  }, [selected])
  useLayoutEffect(() => {
    if (!following.current) return
    const text = list.current?.querySelector('[data-selected=true]')
    if (text && !text.contains(document.activeElement)) text.scrollIntoView({ block: 'nearest' })
  })

  // Mark doubtful and move on: the current block is marked doubtful (never
  // toggled back, and a locked one is left alone), then the next block in
  // reading order that is neither approved with a translation nor protected
  // (locked) is selected, across pages, with the cursor at the end of its
  // translation. Pages are read as SearchPanel reads them, one by one until
  // the target is found.
  const doubtfulBusy = useRef(false)
  const doubtfulNext = async () => {
    if (doubtfulBusy.current || pages.length === 0) return
    doubtfulBusy.current = true
    try {
      const active = document.activeElement
      const focusedId =
        active instanceof Element
          ? active.closest('[data-story-translation]')?.getAttribute('data-story-translation')
          : null
      const currentId =
        (focusedId as LayerId | null) ?? useKoharuStore.getState().selectedLayers[0] ?? null
      let pastCurrent = currentId === null
      let firstEligible: { page: PageId; index: number; id: LayerId } | null = null
      let target: { page: PageId; index: number; id: LayerId } | null = null
      for (const [index, page] of pages.entries()) {
        const data = await queryClient.fetchQuery(pageStoryQuery(page.id))
        for (const id of data.story) {
          const placed = findLayer(data.page.layers, id)
          if (!placed) continue
          if (!pastCurrent && id === currentId) {
            pastCurrent = true
            if (isBlockLayer(placed.layer) && !isLockedLayer(placed)) {
              send(setDoubtful, id, true)
            }
            continue
          }
          if (!isBlockLayer(placed.layer) || isLockedLayer(placed)) continue
          if (placed.layer.approved && plainText(placed.layer.translation).trim()) continue
          if (!pastCurrent) {
            firstEligible ??= { page: page.id, index, id }
            continue
          }
          target = { page: page.id, index, id }
          break
        }
        if (target) break
      }
      // A selection Story doesn't list (a cleanup or mask layer, say) marks
      // nothing and starts from the first block there is to review.
      target ??= pastCurrent ? null : firstEligible
      if (!target) {
        toast.add({ type: 'info', title: t('story.review.doubtfulLast') })
        return
      }
      setFilter(null)
      const { selectPages, selectLayers } = useKoharuStore.getState()
      selectPages([target.page])
      if (target.page !== shown) {
        selectLayers([])
        await commands.show(target.page, null)
      }
      selectLayers([target.id])
      following.current = true
      virtualizer.scrollToIndex(target.index, { align: 'center' })
      // The target's page may still be mounting in the virtual list, or
      // measuring as it loads, so keep asking for its field for a while.
      for (let attempt = 0; attempt < 40; attempt++) {
        const field = list.current?.querySelector<HTMLTextAreaElement>(
          `[data-story-translation="${CSS.escape(target.id)}"]`,
        )
        if (field && !field.disabled) {
          field.focus({ preventScroll: true })
          const end = field.value.length
          field.setSelectionRange(end, end)
          field.scrollIntoView({ block: 'nearest' })
          break
        }
        virtualizer.scrollToIndex(target.index, { align: 'center' })
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    } finally {
      doubtfulBusy.current = false
    }
  }
  useShortcut('doubtfulNext', () => void doubtfulNext(), {
    preventDefault: true,
    enableOnFormTags: true,
  })

  if (pages.length === 0) {
    return (
      <p className='px-4 py-8 text-center text-[10px] leading-4 text-muted-foreground'>
        {t('inspector.selectPage')}
      </p>
    )
  }
  return (
    <>
      <SearchPanel pages={pages} shown={shown} seed={seed} />
      <GlossaryPanel />
      <MemoryPanel pages={pages} />
      <StatusLegend filter={filter} onFilter={setFilter} />
      <ScrollArea
        className='min-h-0 flex-1'
        viewportClassName='p-1'
        viewportRef={list}
        onWheel={() => {
          following.current = false
        }}
        onPointerDown={() => {
          following.current = false
        }}
      >
        <div className='relative w-full' style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const page = pages[item.index]
            if (!page) return null
            return (
              <div
                key={item.key}
                className='absolute top-0 left-0 w-full'
                style={{ transform: `translateY(${item.start}px)` }}
                onFocus={() => setFocused(page.id)}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null)
                }}
              >
                <StoryPage
                  filter={filter}
                  onIssue={(query) => setSeed({ query, nonce: Date.now() })}
                  page={page.id}
                  number={item.index + 1}
                  shown={page.id === shown}
                  measure={virtualizer.measureElement}
                />
              </div>
            )
          })}
        </div>
      </ScrollArea>
    </>
  )
}

/** Shows a page on the canvas as clicking it in the page rail does: it alone selected among the
 * pages, and no layer. */
function useShowPage() {
  return useMutation({
    mutationFn: (page: PageId) => {
      const { selectPages, selectLayers } = useKoharuStore.getState()
      selectPages([page])
      selectLayers([])
      return commands.show(page, null)
    },
  })
}

/** The status legend and filter. Each label carries an eye in the app's icon
 * style to hide it here, in the rows and wherever it shows; a hidden label
 * whose filter is active still shows, marked hidden, so the filter is never
 * a mystery. Hidden labels are recovered from the discreet button beside. */
function StatusLegend({
  filter,
  onFilter,
}: {
  filter: BlockStatus | null
  onFilter: (filter: BlockStatus | null) => void
}) {
  const { t } = useTranslation()
  const hidden = useKoharuStore((state) => state.hiddenLabels)
  const toggle = useKoharuStore((state) => state.toggleLabel)
  const showAll = useKoharuStore((state) => state.showAllLabels)
  const hiddenDefs = labelDefs.filter((def) => hidden.includes(def.id))
  return (
    <div className='flex flex-wrap items-center gap-1 px-2 pt-2' aria-label={t('story.title')}>
      {statusOrder
        .filter((status) => !hidden.includes(`status.${status}`) || filter === status)
        .map((status) => {
          const id: LabelId = `status.${status}`
          const isHidden = hidden.includes(id)
          return (
            <span key={status} className='inline-flex items-center gap-0.5'>
              <button
                type='button'
                aria-pressed={filter === status}
                title={t('story.review.filter')}
                className={filter && filter !== status ? 'opacity-40' : undefined}
                onClick={() => onFilter(filter === status ? null : status)}
              >
                <StatusChip status={status} />
              </button>
              {isHidden && (
                <span className='text-[8px] text-muted-foreground uppercase'>
                  {t('labels.hidden')}
                </span>
              )}
              <button
                type='button'
                aria-label={t(isHidden ? 'labels.show' : 'labels.hide', {
                  name: t(`story.status.${status}`),
                })}
                title={t(isHidden ? 'labels.show' : 'labels.hide', {
                  name: t(`story.status.${status}`),
                })}
                className='rounded-full p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground'
                onClick={() => toggle(id)}
              >
                {isHidden ? <EyeOff className='size-3' /> : <Eye className='size-3' />}
              </button>
            </span>
          )
        })}
      {hiddenDefs.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type='button'
                variant='ghost'
                size='xs'
                className='h-5 px-1.5 text-[9px] text-muted-foreground'
              />
            }
          >
            <EyeOff className='size-3' />
            {t('labels.hiddenCount', { count: hiddenDefs.length })}
          </DropdownMenuTrigger>
          <DropdownMenuContent align='start' className='w-auto min-w-36'>
            {hiddenDefs.map((def) => (
              <DropdownMenuItem key={def.id} onClick={() => toggle(def.id)}>
                <EyeOff className='size-3 text-muted-foreground' />
                <span className='text-muted-foreground'>{t(def.nameKey)}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onClick={showAll}>{t('labels.showAll')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

/** A page's heading, which shows the page, and its texts, read when the list first reaches it. */
function StoryPage({
  filter,
  onIssue,
  page,
  number,
  shown,
  measure,
}: {
  filter: BlockStatus | null
  /** A consistency warning clicked: search for its text. */
  onIssue: (query: string) => void
  page: PageId
  number: number
  shown: boolean
  measure: (node: Element | null) => void
}) {
  const { t } = useTranslation()
  const data = usePageStory(page).data
  const glossary = useProject().data?.meta.glossary
  const show = useShowPage()
  // The scene's order, each text found in the page as it shows; one the page doesn't have yet,
  // between the two reads of a change, waits for the next.
  const texts = useMemo(
    () =>
      data
        ? data.story.flatMap((id) => {
            const placed = findLayer(data.page.layers, id)
            return placed && (isBlockLayer(placed.layer) || isTextLayer(placed.layer))
              ? [{ layer: placed.layer, locked: isLockedLayer(placed) }]
              : []
          })
        : [],
    [data],
  )

  const labels = useMemo(
    () => (data ? numbering(data.page.layers) : new Map<LayerId, string>()),
    [data],
  )

  const issues = useMemo(
    () =>
      reviewIssues(
        texts.flatMap(({ layer }) => (isBlockLayer(layer) ? [layer] : [])),
        glossary,
      ),
    [texts, glossary],
  )

  // Measured once its texts are in, so their height is the page's first measurement, which the
  // list makes up for above the fold whichever way it scrolls; a page measured again as it grows
  // isn't while scrolling up, and would push the list down.
  return (
    <section ref={data ? measure : undefined} data-index={number - 1} className='grid gap-1 pb-3'>
      <h3 data-shown={shown} className='pt-1'>
        <Button
          type='button'
          variant='ghost'
          size='xs'
          className='h-5 px-1 text-[10px] font-semibold text-muted-foreground hover:bg-primary/10 hover:text-foreground in-data-[shown=true]:text-primary'
          onClick={() => {
            if (!shown) show.mutate(page)
          }}
        >
          {t('navigator.pageNumber', { number })}
        </Button>
      </h3>
      {texts.map(({ layer, locked }, index) =>
        filter && (!isBlockLayer(layer) || blockStatus(layer, locked) !== filter) ? null : (
          <StoryText
            key={layer.id}
            page={page}
            shown={shown}
            number={labels.get(layer.id) ?? String(index + 1)}
            layer={layer}
            locked={locked}
            issues={isBlockLayer(layer) ? (issues.get(layer.id) ?? []) : []}
            onIssue={onIssue}
          />
        ),
      )}
      {data && texts.length === 0 && (
        <p className='px-1 text-[10px] leading-4 text-muted-foreground'>{t('story.noText')}</p>
      )}
    </section>
  )
}

const statusOrder: BlockStatus[] = [
  'pending',
  'untranslated',
  'doubtful',
  'translated',
  'approved',
  'protected',
]

const statusStyles: Record<BlockStatus, string> = {
  untranslated: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
  protected: 'border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300',
  doubtful: 'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-200',
  translated: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  approved: 'border-emerald-600/60 bg-emerald-500/25 text-emerald-800 dark:text-emerald-200',
  pending: 'border-zinc-500/30 bg-zinc-500/10 text-zinc-600 dark:text-zinc-300',
}

const statusDots: Record<BlockStatus, string> = {
  untranslated: 'bg-red-500',
  protected: 'bg-purple-500',
  doubtful: 'bg-amber-500',
  translated: 'bg-sky-500',
  approved: 'bg-emerald-600',
  pending: 'bg-zinc-400',
}

/** A block's review state as a coloured chip; the label carries the meaning, not the colour alone. */
function StatusChip({ status }: { status: BlockStatus }) {
  const { t } = useTranslation()
  return (
    <span
      data-status={status}
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-1.5 py-px text-[9px] leading-3 font-medium whitespace-nowrap',
        statusStyles[status],
      )}
    >
      <span aria-hidden className={cn('size-1.5 rounded-full', statusDots[status])} />
      {t(`story.status.${status}`)}
    </span>
  )
}

/** A text's place in reading order, as a badge: filled for dialogue, outlined for a sound
 * effect, as the canvas draws it while Story shows. */
function ReadingNumber({ number, sfx }: { number: string; sfx: boolean }) {
  return (
    <span
      className={cn(
        'inline-grid h-4 min-w-4 place-items-center rounded-full border border-primary px-1 text-[9px] leading-none font-semibold tabular-nums',
        sfx ? 'bg-background text-primary' : 'bg-primary text-primary-foreground',
      )}
    >
      {number}
    </span>
  )
}

/** A text's number and fields, highlighted while its layer, or one of a block's parts, is
 * selected. Under its number, while the pointer is on it or it's selected, a block shows a button
 * that translates it alone, and every text a menu that deletes it, and reads or cleans up a block
 * alone. */
function StoryText({
  page,
  shown,
  number,
  layer,
  locked,
  issues,
  onIssue,
}: {
  page: PageId
  /** Its page is the one the canvas shows. */
  shown: boolean
  /** Its hierarchical number, as the canvas draws it. */
  number: string
  layer: BlockLayer | TextLayer
  locked: boolean
  issues: ReviewIssue[]
  onIssue: (query: string) => void
}) {
  const { t } = useTranslation()
  const ids = isBlockLayer(layer)
    ? [layer.id, layer.cleanup?.id, layer.mask?.id].filter((id): id is LayerId => id !== undefined)
    : [layer.id]
  const selected = useKoharuStore((state) =>
    state.selectedLayers.some((selected) => ids.includes(selected)),
  )
  const setStoryHover = useKoharuStore((state) => state.setStoryHover)
  const hiddenLabels = useKoharuStore((state) => state.hiddenLabels)
  const show = useShowPage()

  const focus = () => {
    const { selectedLayers, selectLayers } = useKoharuStore.getState()
    if (shown) {
      if (!selectedLayers.includes(layer.id)) selectLayers([layer.id])
      return
    }
    // Then the text, once the canvas shows its page.
    show.mutate(page, { onSuccess: () => selectLayers([layer.id]) })
  }

  // As Layers deletes a layer: Undo brings it back, so nothing asks first.
  const removal = useMutation({
    mutationFn: () => deleteLayers([layer.id]),
    onSuccess: () => {
      const { selectedLayers, selectLayers } = useKoharuStore.getState()
      selectLayers(selectedLayers.filter((selected) => !ids.includes(selected)))
    },
  })

  const name = plainText(isBlockLayer(layer) ? (layer.translation ?? layer.source) : layer)
  // That a block is a sound effect, and its kernel when it isn't antique, the common case, so a
  // wrong guess stands out.
  const kernel = isBlockLayer(layer) ? layer.translation?.style?.kernel : undefined
  const kind =
    [
      isBlockLayer(layer) && layer.role === 'sfx' ? t('story.sfx') : null,
      kernel && kernel !== 'antique' ? t(`styles.kernels.${kernel}`) : null,
    ]
      .filter(Boolean)
      .join(' · ') || null
  const field =
    'min-h-8 w-full max-w-full min-w-0 resize-none overflow-hidden rounded-md bg-background px-1.5 py-1 text-[12px] leading-4 md:text-[12px]'
  return (
    <div
      data-selected={selected}
      className='group grid grid-cols-[auto_minmax(0,1fr)] gap-1 rounded-md p-1 data-[selected=true]:bg-accent'
      onFocus={focus}
      // The canvas outlines only the texts of the page it shows.
      onPointerEnter={() => shown && setStoryHover(layer.id)}
      onPointerLeave={() => setStoryHover(null)}
    >
      <div className='flex flex-col items-center gap-1'>
        {hiddenLabels.includes('numbering') ? (
          <span aria-hidden className='h-4 min-w-4' />
        ) : (
          <ReadingNumber number={number} sfx={isBlockLayer(layer) && layer.role === 'sfx'} />
        )}
        {isBlockLayer(layer) && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type='button'
                  variant='outline'
                  size='icon-xs'
                  aria-label={t('story.translate', { name: plainText(layer.source) })}
                  disabled={locked}
                  className='size-5 rounded-md border-primary/20 bg-primary/15 text-accent-foreground opacity-0 group-hover:opacity-100 group-data-[selected=true]:opacity-100 hover:bg-primary/25 hover:text-accent-foreground focus-visible:opacity-100 dark:border-primary/30 dark:bg-primary/25 dark:hover:bg-primary/35'
                  onClick={() => send(commands.runPipeline, { blocks: [layer.id] }, ['translate'])}
                />
              }
            >
              <Languages className='size-3' />
            </TooltipTrigger>
            <TooltipContent side='left'>
              {t('story.translate', { name: plainText(layer.source) })}
            </TooltipContent>
          </Tooltip>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type='button'
                variant='outline'
                size='icon-xs'
                aria-label={t('navigator.actionsFor', { page: name })}
                className='size-5 rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 group-data-[selected=true]:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100'
              />
            }
          >
            <MoreHorizontal className='size-3' />
          </DropdownMenuTrigger>
          <DropdownMenuContent align='start' className='w-auto min-w-20'>
            {isBlockLayer(layer) &&
              (['recognize', 'inpaint'] as const).map((stage) => (
                <DropdownMenuItem
                  key={stage}
                  disabled={locked}
                  onClick={() => send(commands.runPipeline, { blocks: [layer.id] }, [stage])}
                >
                  {t(`phase.${stage}`)}
                </DropdownMenuItem>
              ))}
            <DropdownMenuItem
              variant='destructive'
              disabled={locked}
              onClick={() => removal.mutate()}
            >
              {t('navigator.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className='grid min-w-0 gap-1'>
        {isBlockLayer(layer) ? (
          <>
            <div className='flex flex-wrap items-center gap-1 px-0.5'>
              {!hiddenLabels.includes(`status.${blockStatus(layer, locked)}`) && (
                <StatusChip status={blockStatus(layer, locked)} />
              )}
              {kind && !hiddenLabels.includes('kind') && (
                <span className='text-[8px] font-medium tracking-[0.06em] text-muted-foreground uppercase'>
                  {kind}
                </span>
              )}
            </div>
            <CommitTextarea
              aria-label={t('layers.sourceLabel', { name })}
              placeholder={t('inspector.source')}
              wrap='soft'
              disabled={locked}
              className={`${field} text-muted-foreground`}
              value={plainText(layer.source)}
              onCommit={(text) => send(setSourceText, layer.id, text)}
            />
            <CommitTextarea
              data-story-translation={layer.id}
              aria-label={t('layers.translationLabel', { name })}
              placeholder={t('inspector.translation')}
              wrap='soft'
              disabled={locked}
              className={`${field} border-primary/25`}
              value={plainText(layer.translation)}
              onCommit={(text) => send(setText, layer.id, text)}
            />
            <div className='flex flex-wrap items-center gap-1 px-0.5'>
              <Button
                type='button'
                variant={layer.approved ? 'default' : 'outline'}
                size='xs'
                className='h-5 px-1.5 text-[9px]'
                aria-pressed={Boolean(layer.approved)}
                disabled={locked || !plainText(layer.translation).trim()}
                onClick={() => send(setApproved, layer.id, !layer.approved)}
              >
                <Check className='size-3' />
                {t(layer.approved ? 'story.review.approved' : 'story.review.approve')}
              </Button>
              <Button
                type='button'
                variant={layer.doubtful ? 'default' : 'outline'}
                size='xs'
                className='h-5 px-1.5 text-[9px]'
                aria-pressed={Boolean(layer.doubtful)}
                disabled={locked}
                title={t(
                  layer.doubtful ? 'story.review.unmarkDoubtful' : 'story.review.markDoubtful',
                )}
                onClick={() => send(setDoubtful, layer.id, !layer.doubtful)}
              >
                {t('story.status.doubtful')}
              </Button>
              {issues
                .filter((issue) => !hiddenLabels.includes(`issue.${issue}`))
                .map((issue) => (
                  <button
                    key={issue}
                    type='button'
                    title={t('story.search.title')}
                    className='inline-flex items-center rounded-full border border-amber-500/50 bg-amber-500/10 px-1.5 py-px text-[9px] leading-3 font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-200'
                    onClick={() => onIssue(plainText(layer.source))}
                  >
                    {t(`story.review.issue.${issue}`)}
                  </button>
                ))}
              <Button
                type='button'
                variant='ghost'
                size='xs'
                className='h-5 px-1 text-[9px] text-muted-foreground'
                disabled={
                  locked ||
                  !plainText(layer.translation).trim() ||
                  (layer.alternatives ?? []).includes(plainText(layer.translation))
                }
                onClick={() =>
                  send(setAlternatives, layer.id, [
                    ...(layer.alternatives ?? []),
                    plainText(layer.translation),
                  ])
                }
              >
                <Plus className='size-3' />
                {t('story.review.keepAlternative')}
              </Button>
            </div>
            {(layer.alternatives ?? []).map((alternative) => (
              <div key={alternative} className='flex items-center gap-1 px-0.5'>
                <button
                  type='button'
                  className='min-w-0 flex-1 truncate rounded-md border border-dashed px-1.5 py-0.5 text-left text-[11px] text-muted-foreground hover:text-foreground'
                  title={t('story.review.useAlternative')}
                  disabled={locked}
                  onClick={async () => {
                    const current = plainText(layer.translation)
                    await send(setText, layer.id, alternative)
                    await send(
                      setAlternatives,
                      layer.id,
                      (layer.alternatives ?? [])
                        .filter((kept) => kept !== alternative)
                        .concat(current && current !== alternative ? [current] : []),
                    )
                  }}
                >
                  {alternative}
                </button>
                <Button
                  type='button'
                  variant='ghost'
                  size='icon-xs'
                  className='size-5'
                  aria-label={t('story.review.dropAlternative')}
                  disabled={locked}
                  onClick={() =>
                    send(
                      setAlternatives,
                      layer.id,
                      (layer.alternatives ?? []).filter((kept) => kept !== alternative),
                    )
                  }
                >
                  <X className='size-3' />
                </Button>
              </div>
            ))}
          </>
        ) : (
          <CommitTextarea
            aria-label={t('layers.textLabel', { name })}
            placeholder={t('inspector.text')}
            wrap='soft'
            disabled={locked}
            className={field}
            value={plainText(layer)}
            onCommit={(text) => send(setText, layer.id, text)}
          />
        )}
      </div>
    </div>
  )
}
