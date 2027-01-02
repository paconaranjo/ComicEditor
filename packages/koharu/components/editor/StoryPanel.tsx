'use client'

import { useMutation, useQueries, useQuery } from '@tanstack/react-query'
import { defaultRangeExtractor, observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import {
  BookOpen,
  BookmarkPlus,
  Brain,
  Check,
  CircleHelp,
  ChevronDown,
  Eraser,
  Eye,
  Languages,
  LoaderCircle,
  ScanEye,
  Scale,
  ScanText,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'

import { CommitTextarea } from '@/components/controls/CommitTextarea'
import { GlossaryPanel } from '@/components/editor/GlossaryPanel'
import { MemoryPanel } from '@/components/editor/MemoryPanel'
import { OcrCorrections } from '@/components/editor/OcrCorrections'
import { SearchPanel, type SearchSeed } from '@/components/editor/SearchPanel'
import { loadDictionaries } from '@/lib/dictionaries'
import {
  blockStatus,
  findLayer,
  isBlockLayer,
  isLockedLayer,
  hasEmptyPanel,
  isTextLayer,
  numbering,
  panelOf,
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
import { questionedWords } from '@/lib/search'
import { useShortcut } from '@/lib/shortcuts'
import { pipelineStages, useKoharuStore, type PageRunSummary } from '@/lib/store'
import { commands, type LayerId, type PageId, type PageSummary } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import { toast } from '@koharu/ui/components/toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'
import { cn } from '@koharu/ui/lib/utils'

/** A filtered block's estimated height from its texts, before its page is
 * mounted and measured: its heading row and padding, plus a line for each
 * wrapped row of source and translation at the panel's usual width. An
 * empty field still takes its placeholder's line. */
function blockHeight(layer: BlockLayer) {
  const lines = (text: string, perLine: number) => Math.max(1, Math.ceil(text.length / perLine))
  return 72 + lines(plainText(layer.source), 40) * 16 + lines(plainText(layer.translation), 32) * 20
}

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
  // The three tools share one discreet line; only one unfolds at a time.
  const [tool, setTool] = useState<'search' | 'glossary' | 'memory' | null>(null)
  // The block whose OCR is being checked against its original crop, if any.
  const [reviewing, setReviewing] = useState<LayerId | null>(null)
  const [collapsed, setCollapsed] = useState<ReadonlySet<PageId>>(new Set())
  const focusedIndex = pages.findIndex((page) => page.id === focused)
  // While a status filter is on, every page's visible blocks are read so a
  // page the filter empties estimates at zero even while it is off-screen,
  // and a page holding long blocks estimates from their text: a flat
  // per-block guess would place the next page over a long block's end
  // until that page is mounted and measured.
  const filteredCounts = useQueries({
    queries: pages.map((page) => ({ ...pageStoryQuery(page.id), enabled: filter !== null })),
    combine: (results) =>
      results.map((result) => {
        if (!filter || !result.data) return null
        const visible = result.data.story.flatMap((id) => {
          const placed = findLayer(result.data.page.layers, id)
          return placed &&
            isBlockLayer(placed.layer) &&
            blockStatus(placed.layer, isLockedLayer(placed)) === filter
            ? [placed.layer]
            : []
        })
        return {
          count: visible.length,
          height: visible.reduce((sum, layer) => sum + blockHeight(layer), 0),
        }
      }),
  })
  const virtualizer = useVirtualizer({
    count: pages.length,
    getScrollElement: () => list.current,
    getItemKey: (index) => pages[index]?.id ?? index,
    // A heading and its no-text line, or roughly a block apiece before a
    // page's own height is measured: empty pages no longer reserve a
    // block-sized gap that later pages have to jump over.
    estimateSize: (index) => {
      if (filter) {
        const filtered = filteredCounts[index]
        if (filtered?.count === 0) return 0
        if (filtered) return 64 + filtered.height
        return 64
      }
      return 64 + (pages[index]?.texts ?? 0) * 124
    },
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

  // Changing the filter changes every page's height, including pages the
  // virtual list has not mounted; drop the measured cache so off-screen
  // pages fall back to the filtered estimate instead of their old height.
  // Only the change itself drops it: the counts then arrive page by page,
  // and dropping the cache on each arrival would keep throwing mounted
  // pages back to their estimates, letting the next page ride over a long
  // block until the dropped page is measured again.
  useLayoutEffect(() => {
    virtualizer.measure()
  }, [filter, virtualizer])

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
  const doubtfulNext = async (mark: 'doubtful' | 'correct' | 'next' = 'doubtful') => {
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
      // A translation just typed, not yet committed by its field, still
      // counts for approving: it is sent first, as the Approve button acts
      // on the draft.
      const draft = active instanceof HTMLTextAreaElement && focusedId ? active.value : null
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
              if (mark === 'doubtful') {
                send(setDoubtful, id, true)
              } else if (mark === 'correct') {
                send(setDoubtful, id, false)
                const translation = draft ?? plainText(placed.layer.translation)
                if (translation.trim()) {
                  if (draft !== null && draft !== plainText(placed.layer.translation)) {
                    send(setText, id, draft)
                  }
                  send(setApproved, id, true)
                }
              }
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
      setReviewing((current) => (current === null ? current : target.id))
      following.current = true
      virtualizer.scrollToIndex(target.index, { align: 'center' })
      // The target's page may still be mounting in the virtual list, or
      // measuring as it loads, so keep asking for its field for a while.
      for (let attempt = 0; attempt < 40; attempt++) {
        const field = list.current?.querySelector<HTMLTextAreaElement>(
          reviewing === null
            ? `[data-story-translation="${CSS.escape(target.id)}"]`
            : `[data-story-source="${CSS.escape(target.id)}"]`,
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

  // A text selected on the canvas is brought into view here even when its
  // page is collapsed, a state filter hides it, or the virtual list has not
  // mounted its page: expanding, unfiltering and scrolling to the shown
  // page, where a canvas selection lies. A selection made in this list is
  // already in view and focused, so it changes nothing.
  useEffect(() => {
    if (selected.length === 0 || shown === null) return
    if (list.current?.contains(document.activeElement)) return
    setCollapsed((current) => {
      if (!current.has(shown)) return current
      const next = new Set(current)
      next.delete(shown)
      return next
    })
    if (!list.current?.querySelector('[data-selected=true]')) {
      setFilter(null)
      if (shownIndex >= 0) virtualizer.scrollToIndex(shownIndex, { align: 'center' })
    }
  }, [selected, shown, shownIndex, virtualizer])

  // Review keys, only while a block's source or translation field holds the
  // focus, so they never take the canvas's own: Tab and ↓ at the field's
  // end go to the next block to review, Ctrl+Enter approves and goes on,
  // and Ctrl+D toggles doubtful in place (Ctrl+Shift+D, doubtful and next,
  // stays the configurable shortcut; the canvas's Ctrl+D deselect keeps
  // working everywhere else).
  const onReviewKeys = (event: KeyboardEvent) => {
    const field = event.target
    if (!(field instanceof HTMLTextAreaElement)) return
    const id =
      field.getAttribute('data-story-translation') ?? field.getAttribute('data-story-source')
    if (!id || event.altKey || event.nativeEvent.isComposing) return
    const mod = event.ctrlKey || event.metaKey
    if (mod && !event.shiftKey && event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      void doubtfulNext('correct')
    } else if (mod && !event.shiftKey && event.key.toLowerCase() === 'd') {
      event.preventDefault()
      event.stopPropagation()
      const data = shown ? queryClient.getQueryData(pageStoryQuery(shown).queryKey) : undefined
      const placed = data ? findLayer(data.page.layers, id as LayerId) : undefined
      if (placed && isBlockLayer(placed.layer) && !isLockedLayer(placed)) {
        send(setDoubtful, id as LayerId, !placed.layer.doubtful)
      }
    } else if (
      !mod &&
      !event.shiftKey &&
      (event.key === 'Tab' ||
        (event.key === 'ArrowDown' && field.selectionStart === field.value.length))
    ) {
      event.preventDefault()
      event.stopPropagation()
      void doubtfulNext('next')
    }
  }

  if (pages.length === 0) {
    return (
      <p className='px-4 py-8 text-center text-[10px] leading-4 text-muted-foreground'>
        {t('inspector.selectPage')}
      </p>
    )
  }
  const tools = [
    ['search', Search, t('story.search.title'), t('story.search.search')],
    ['glossary', BookOpen, t('story.glossary.title'), t('story.glossary.title')],
    ['memory', Brain, t('story.memory.title'), t('story.memory.short')],
  ] as const
  return (
    <div className='@container/story flex min-h-0 flex-1 flex-col' onKeyDownCapture={onReviewKeys}>
      <div className='flex items-center justify-between gap-1 px-2 pt-1.5'>
        {tools.map(([id, Icon, label, short]) => (
          <Button
            key={id}
            type='button'
            variant='ghost'
            size='xs'
            aria-expanded={tool === id}
            className={cn(
              'h-6 gap-1 px-1.5 text-[10px] font-medium whitespace-nowrap text-muted-foreground hover:text-foreground aria-expanded:bg-transparent',
              tool === id && 'text-primary hover:text-primary',
            )}
            onClick={() => setTool(tool === id ? null : id)}
          >
            <Icon className='size-3' />
            <span className='@max-[390px]/story:hidden'>{label}</span>
            <span className='hidden @max-[390px]/story:inline'>{short}</span>
            <ChevronDown
              className={cn(
                'size-2.5 opacity-60 transition-transform',
                tool === id && 'rotate-180',
              )}
            />
          </Button>
        ))}
      </div>
      <SearchPanel pages={pages} shown={shown} seed={seed} open={tool === 'search'} />
      <GlossaryPanel open={tool === 'glossary'} />
      <MemoryPanel pages={pages} open={tool === 'memory'} />
      <StatusLegend pages={pages} filter={filter} onFilter={setFilter} />
      <ScrollArea
        className='min-h-0 flex-1'
        viewportClassName='p-0'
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
                ref={virtualizer.measureElement}
                data-index={item.index}
                className='absolute top-0 left-0 w-full'
                style={{ transform: `translateY(${item.start}px)` }}
                onFocus={() => setFocused(page.id)}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null)
                }}
              >
                <StoryPage
                  reviewing={reviewing}
                  onReview={setReviewing}
                  onAdvance={(mark) => void doubtfulNext(mark)}
                  filter={filter}
                  onIssue={(query) => {
                    setSeed({ query, nonce: Date.now() })
                    setTool('search')
                  }}
                  page={page.id}
                  number={item.index + 1}
                  shown={page.id === shown}
                  collapsed={collapsed.has(page.id)}
                  onToggleCollapsed={() =>
                    setCollapsed((current) => {
                      const next = new Set(current)
                      if (next.has(page.id)) next.delete(page.id)
                      else next.add(page.id)
                      return next
                    })
                  }
                />
              </div>
            )
          })}
        </div>
      </ScrollArea>
    </div>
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

/** The status filter as six colour dots, no names and no permanent eye: the
 * tooltip names the state, counts its blocks across the project and says
 * whether its label shows. A click shows or hides that label everywhere (a
 * hidden one is a hollow, dimmed dot crossed by a diagonal); a double click
 * shows only that state, ringed, with a pill to clear it. While any label is
 * hidden a discreet eye beside the dots shows them all again. Block counts
 * read every page, so they load only once the dots are first hovered or
 * focused, not when the panel opens. */
function StatusLegend({
  pages,
  filter,
  onFilter,
}: {
  pages: PageSummary[]
  filter: BlockStatus | null
  onFilter: (filter: BlockStatus | null) => void
}) {
  const { t } = useTranslation()
  const hidden = useKoharuStore((state) => state.hiddenLabels)
  const toggle = useKoharuStore((state) => state.toggleLabel)
  const showAll = useKoharuStore((state) => state.showAllLabels)
  const hiddenDefs = labelDefs.filter((def) => hidden.includes(def.id))
  const [counting, setCounting] = useState(false)
  const datas = useQueries({
    queries: pages.map((page) => ({ ...pageStoryQuery(page.id), enabled: counting })),
    combine: (results) => results.map((result) => result.data),
  })
  const counts = useMemo(() => {
    if (!counting || datas.some((data) => !data)) return null
    const held: Record<BlockStatus, number> = {
      pending: 0,
      untranslated: 0,
      doubtful: 0,
      translated: 0,
      approved: 0,
      protected: 0,
    }
    for (const data of datas) {
      if (!data) continue
      for (const id of data.story) {
        const placed = findLayer(data.page.layers, id)
        if (placed && isBlockLayer(placed.layer)) {
          held[blockStatus(placed.layer, isLockedLayer(placed))] += 1
        }
      }
    }
    return held
  }, [counting, datas])
  // A click waits out the double-click window before toggling the label, so
  // the second click of a double click never toggles it twice: it cancels
  // the wait and the double click only sets or clears the filter. A keyboard
  // click (detail 0) cannot be half of a double click, so it acts at once.
  const waits = useRef(new Map<BlockStatus, ReturnType<typeof setTimeout>>())
  useEffect(
    () => () => {
      for (const wait of waits.current.values()) clearTimeout(wait)
    },
    [],
  )
  const dotClick = (status: BlockStatus, detail: number) => {
    const id: LabelId = `status.${status}`
    if (detail === 0) {
      toggle(id)
      return
    }
    if (waits.current.has(status)) return
    waits.current.set(
      status,
      setTimeout(() => {
        waits.current.delete(status)
        toggle(id)
      }, 240),
    )
  }
  const dotDoubleClick = (status: BlockStatus) => {
    const wait = waits.current.get(status)
    if (wait) clearTimeout(wait)
    waits.current.delete(status)
    onFilter(filter === status ? null : status)
  }
  const total = counts ? Object.values(counts).reduce((sum, count) => sum + count, 0) : 0
  return (
    <div
      className='border-b border-border/50 px-2 py-1'
      aria-label={t('story.title')}
      onPointerEnter={() => setCounting(true)}
    >
      <div className='flex flex-wrap items-center gap-0.5'>
        {statusOrder.map((status) => {
          const id: LabelId = `status.${status}`
          const isHidden = hidden.includes(id)
          const name = t(`story.status.${status}`)
          const meta = [
            counts ? t('story.review.blockCount', { count: counts[status] }) : null,
            t(isHidden ? 'story.review.labelHidden' : 'story.review.labelVisible'),
            filter === status ? t('story.review.filteringOnly') : null,
          ]
            .filter(Boolean)
            .join(' · ')
          const hints = [
            t(isHidden ? 'story.review.clickHintShow' : 'story.review.clickHintHide'),
            filter === status
              ? t('story.review.doubleClickHintAll')
              : t('story.review.doubleClickHintOnly', { name }),
          ]
          return (
            <Tooltip key={status}>
              <TooltipTrigger
                render={
                  <button
                    type='button'
                    aria-pressed={isHidden}
                    aria-label={`${name} · ${meta}. ${hints.join('. ')}`}
                    className={cn(
                      'group inline-flex h-7 touch-manipulation items-center gap-1 rounded-full px-1.5 transition-opacity hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                      statusTextColors[status],
                      filter === status && 'bg-accent shadow-[inset_0_0_0_2px_currentColor]',
                      filter && filter !== status && 'opacity-35 hover:opacity-100',
                      counts?.[status] === 0 && 'opacity-40 hover:opacity-100',
                    )}
                    onClick={(event) => dotClick(status, event.detail)}
                    onDoubleClick={() => dotDoubleClick(status)}
                    onFocus={() => setCounting(true)}
                  />
                }
              >
                <span
                  aria-hidden
                  className={cn(
                    'relative size-3 rounded-full transition-transform group-hover:scale-110',
                    filter === status && 'scale-125',
                    isHidden
                      ? 'border-2 border-current bg-transparent opacity-45 after:absolute after:top-1/2 after:right-[-3px] after:left-[-3px] after:h-0.5 after:-translate-y-1/2 after:-rotate-45 after:rounded-full after:bg-current after:opacity-80'
                      : statusDots[status],
                  )}
                />
                {counts && (
                  <span aria-hidden className='text-[10px] text-muted-foreground tabular-nums'>
                    {counts[status]}
                  </span>
                )}
              </TooltipTrigger>
              <TooltipContent
                side='bottom'
                align='start'
                className='block w-52 max-w-60 rounded-lg border border-border bg-popover px-2.5 py-2 text-popover-foreground shadow-md [&>span]:hidden'
              >
                <div>
                  <div className='flex items-center gap-1.5 text-[11px] font-semibold'>
                    <span
                      aria-hidden
                      className={cn('size-2 shrink-0 rounded-full', statusDots[status])}
                    />
                    {name}
                  </div>
                  <div className='mt-0.5 text-[10px] text-muted-foreground'>{meta}</div>
                  <div className='mt-1.5 text-[10px] leading-4 text-muted-foreground/80'>
                    {hints.map((hint) => (
                      <div key={hint}>{hint}</div>
                    ))}
                  </div>
                </div>
              </TooltipContent>
            </Tooltip>
          )
        })}
        {hiddenDefs.length > 0 && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type='button'
                  aria-label={t('labels.showAll')}
                  className='ml-1 grid size-6 place-items-center rounded-full text-muted-foreground/70 hover:bg-accent hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
                  onClick={showAll}
                />
              }
            >
              <Eye className='size-3.5' />
            </TooltipTrigger>
            <TooltipContent side='bottom'>{t('labels.showAll')}</TooltipContent>
          </Tooltip>
        )}
        {filter && (
          <button
            type='button'
            title={t('story.review.clearFilter')}
            aria-label={t('story.review.clearFilter')}
            className='ml-auto inline-flex h-6 items-center gap-1.5 rounded-full border border-border/70 px-2 text-[10px] font-medium whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
            onClick={() => onFilter(null)}
          >
            <span aria-hidden className={cn('size-2 rounded-full', statusDots[filter])} />
            {t('story.review.onlyStatus', { name: t(`story.status.${filter}`) })}
          </button>
        )}
      </div>
      {counts && total > 0 && (
        <div className='mt-1 flex items-center gap-2 px-1 text-[10px] text-muted-foreground tabular-nums'>
          <span>{t('story.progress', { approved: counts.approved, total })}</span>
          <span aria-hidden className='h-0.5 flex-1 overflow-hidden rounded-full bg-border'>
            <span
              className='block h-full bg-emerald-500 transition-[width]'
              style={{ width: `${(counts.approved / total) * 100}%` }}
            />
          </span>
        </div>
      )}
    </div>
  )
}

/** A page's heading, which shows the page, and its texts, read when the list first reaches it. */
function StoryPage({
  reviewing,
  onReview,
  onAdvance,
  filter,
  onIssue,
  page,
  number,
  shown,
  collapsed,
  onToggleCollapsed,
}: {
  reviewing: LayerId | null
  onReview: (id: LayerId | null) => void
  onAdvance: (mark: 'doubtful' | 'correct') => void
  filter: BlockStatus | null
  /** A consistency warning clicked: search for its text. */
  onIssue: (query: string) => void
  page: PageId
  number: number
  shown: boolean
  collapsed: boolean
  onToggleCollapsed: () => void
}) {
  const { t } = useTranslation()
  const data = usePageStory(page).data
  const run = useKoharuStore((state) => state.pageRuns[String(page)])
  const [runOpen, setRunOpen] = useState(false)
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
  const panels = useMemo(
    () => (data ? panelOf(data.page.layers) : new Map<LayerId, string>()),
    [data],
  )
  const emptyPanel = data ? hasEmptyPanel(data.page.layers) : false

  const issues = useMemo(
    () =>
      reviewIssues(
        texts.flatMap(({ layer }) => (isBlockLayer(layer) ? [layer] : [])),
        glossary,
      ),
    [texts, glossary],
  )

  const visible = texts
    .map((text, index) => ({ ...text, index }))
    .filter(
      ({ layer, locked }) =>
        !filter || (isBlockLayer(layer) && blockStatus(layer, locked) === filter),
    )

  const blocks = texts.flatMap(({ layer }) => (isBlockLayer(layer) ? [layer] : []))
  const progress = {
    reviewed: blocks.filter((layer) => layer.approved).length,
    total: blocks.length,
  }

  // The virtual list measures the page's wrapper, heading and blocks
  // together, so the next page starts below all of them. The heading is
  // not sticky inside that absolutely positioned wrapper: a sticky heading
  // could ride over the following page's blocks and cover their fields.
  // A page the filter empties collapses to nothing, heading included, so
  // only pages holding the state remain.
  if (filter && data && visible.length === 0) {
    return <section className='h-0 overflow-hidden' />
  }
  return (
    <section className='pb-2'>
      <h3 data-shown={shown} className='flex items-center pt-1.5'>
        <Button
          type='button'
          variant='ghost'
          size='xs'
          aria-pressed={shown}
          aria-label={t('navigator.pageNumber', { number })}
          className='h-6 min-w-0 flex-1 justify-start gap-1.5 rounded-none px-3 text-[10px] font-semibold tracking-[0.14em] text-primary/90 uppercase hover:bg-transparent hover:text-primary'
          onClick={() => {
            if (!shown) show.mutate(page)
          }}
        >
          {t('navigator.pageNumber', { number })}
          {data && (
            <span
              aria-hidden
              className='truncate font-medium tracking-normal text-muted-foreground/80 normal-case'
            >
              · {t('story.pageTextCount', { count: texts.length })}
              {shown && <> · {t('story.onCanvas')}</>}
            </span>
          )}
        </Button>
        {run && <PageRun run={run} open={runOpen} onToggle={() => setRunOpen((value) => !value)} />}
        <button
          type='button'
          aria-expanded={!collapsed}
          aria-label={t(collapsed ? 'story.expandPage' : 'story.collapsePage', { number })}
          title={emptyPanel ? t('story.emptyPanelLegend') : undefined}
          className='mr-1 grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
          onClick={onToggleCollapsed}
        >
          <ChevronDown
            aria-hidden
            className={cn('size-3.5 transition-transform', collapsed && '-rotate-90')}
          />
        </button>
      </h3>
      {run && runOpen && <PageRunDetail run={run} />}
      {!collapsed &&
        visible.map(({ layer, locked, index }, at) => (
          <StoryText
            reviewing={reviewing === layer.id}
            onReview={onReview}
            onAdvance={onAdvance}
            progress={progress}
            key={layer.id}
            page={page}
            shown={shown}
            first={at === 0}
            number={labels.get(layer.id) ?? String(index + 1)}
            panel={panels.get(layer.id)}
            placement={
              panels.has(layer.id)
                ? t('story.placement', {
                    panel: panels.get(layer.id),
                    number: labels.get(layer.id) ?? String(index + 1),
                  })
                : (labels.get(layer.id) ?? String(index + 1))
            }
            layer={layer}
            locked={locked}
            issues={isBlockLayer(layer) ? (issues.get(layer.id) ?? []) : []}
            onIssue={onIssue}
          />
        ))}
      {!collapsed && data && texts.length === 0 && (
        <p className='px-3 py-1 text-[10px] leading-4 text-muted-foreground'>{t('story.noText')}</p>
      )}
    </section>
  )
}

/** The last run summary beside the page heading: a discreet pill whose detail
 * unfolds in flow under the heading, inside the page's own section, so the
 * virtual list measures the taller section and the pages below move down
 * instead of being covered by it. */
function PageRun({
  run,
  open,
  onToggle,
}: {
  run: PageRunSummary
  open: boolean
  onToggle: () => void
}) {
  const { t, i18n } = useTranslation()
  const stages = pipelineStages.filter((stage) => run.stages[stage])
  const last = stages[stages.length - 1]
  if (!last) return null
  const time = new Intl.DateTimeFormat(i18n.language, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(run.updatedAt)
  return (
    <button
      type='button'
      aria-expanded={open}
      aria-label={t('activity.toggleSummary')}
      title={t('activity.toggleSummary')}
      onClick={onToggle}
      className='mr-2 inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[10px] font-medium whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
    >
      {t(`phase.${last}`, { defaultValue: last })} · {time}
      <ChevronDown
        aria-hidden
        className={cn('size-3 transition-transform', open && 'rotate-180')}
      />
    </button>
  )
}

/** The unfolded run detail, in flow under its page's heading: each stage's
 * line wraps whole, so a long one stays readable instead of being cut off. */
function PageRunDetail({ run }: { run: PageRunSummary }) {
  const { t, i18n } = useTranslation()
  const stages = pipelineStages.filter((stage) => run.stages[stage])
  const time = new Intl.DateTimeFormat(i18n.language, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(run.updatedAt)
  return (
    <div className='mx-3 mt-1 rounded-xl border border-border/60 bg-popover p-3 text-left shadow-sm'>
      <p className='text-[10px] font-semibold tracking-[0.1em] text-muted-foreground uppercase'>
        {t('activity.lastRun')} · {time}
      </p>
      <dl className='mt-2 space-y-2'>
        {stages.map((stage) => {
          const summary = run.stages[stage]
          if (!summary) return null
          return (
            <div key={stage} className='grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2'>
              <dt className='text-[11px] font-medium'>
                {t(`phase.${stage}`, { defaultValue: stage })}
              </dt>
              <dd
                className={cn(
                  'text-[11px] leading-4 wrap-anywhere text-muted-foreground',
                  summary.state === 'failed' && 'text-destructive',
                )}
              >
                {summary.detail ?? t('activity.done')}
              </dd>
            </div>
          )
        })}
      </dl>
    </div>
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

const statusDots: Record<BlockStatus, string> = {
  untranslated: 'bg-red-500',
  protected: 'bg-purple-500',
  doubtful: 'bg-amber-500',
  translated: 'bg-sky-500',
  approved: 'bg-emerald-600',
  pending: 'bg-zinc-400',
}

/** The same colours as text, for a hidden dot's hollow ring and diagonal and
 * the active filter's ring, drawn in currentColor. */
const statusTextColors: Record<BlockStatus, string> = {
  untranslated: 'text-red-500',
  protected: 'text-purple-500',
  doubtful: 'text-amber-500',
  translated: 'text-sky-500',
  approved: 'text-emerald-600',
  pending: 'text-zinc-400',
}

/** A block's review state as a coloured dot and its name, no pill around it;
 * the name carries the meaning, not the colour alone. */
function StatusLabel({ status }: { status: BlockStatus }) {
  const { t } = useTranslation()
  return (
    <span
      data-status={status}
      className='inline-flex items-center gap-1.5 text-[10px] font-medium whitespace-nowrap text-muted-foreground'
    >
      <span aria-hidden className={cn('size-2 rounded-full', statusDots[status])} />
      {t(`story.status.${status}`)}
    </span>
  )
}

/** A text's place in reading order as plain pink tabular text, hollow for a
 * sound effect, as the canvas draws it while Story shows. */
function ReadingNumber({
  number,
  panel,
  placement,
  sfx,
}: {
  number: string
  panel?: string
  placement: string
  sfx: boolean
}) {
  return (
    <span className='inline-flex min-w-0 items-center gap-1.5' title={placement}>
      <span
        aria-hidden
        className={cn(
          'grid size-5 shrink-0 place-items-center rounded-full bg-primary text-[10px] leading-none font-bold text-primary-foreground tabular-nums',
          sfx &&
            'bg-transparent text-transparent ring-1 ring-primary [-webkit-text-stroke:0.5px_var(--primary)]',
        )}
      >
        {number}
      </span>
      {panel && (
        <span className='truncate text-[11px] leading-none font-semibold whitespace-nowrap text-primary tabular-nums @max-[430px]/story:hidden'>
          {panel}-{number}
        </span>
      )}
    </span>
  )
}

/** A CommitTextarea with the words its dictionary questions underlined in
 * the field itself: a backdrop behind the field paints the same text
 * invisibly, only the questioned words showing, as a wavy underline, so
 * the reviewer sees which word the block's spelling label means without
 * leaving the text. Each field is read in the language its own text best
 * fits, the source in its language and the translation in its, by the
 * same calculation that raises the label. The backdrop follows the
 * field's draft as it is typed, and the full dictionaries load the first
 * time a field shows, as the OCR corrections load them; until then, and
 * when a download fails, the core vocabulary answers. */
function SpellField({
  backdropClassName,
  ...props
}: ComponentProps<typeof CommitTextarea> & { backdropClassName: string }) {
  const [draft, setDraft] = useState<string | null>(null)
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
  useEffect(() => setDraft(null), [props.value])
  const text = draft ?? props.value
  // Read on every render, so the words are read again against the full
  // dictionaries once they register and this field renders anew.
  const questioned = new Set(questionedWords(text))
  return (
    <div className='relative'>
      {questioned.size > 0 && (
        <div
          aria-hidden
          data-spell-backdrop
          className={cn(
            'pointer-events-none absolute -inset-x-1.5 inset-y-0 overflow-hidden whitespace-pre-wrap text-transparent select-none',
            backdropClassName,
          )}
        >
          {text.split(/([\p{L}][\p{L}'’-]*)/gu).map((part, index) =>
            questioned.has(part) ? (
              <span
                key={index}
                data-questioned={part}
                className='underline decoration-red-500 decoration-wavy underline-offset-2'
              >
                {part}
              </span>
            ) : (
              part
            ),
          )}
        </div>
      )}
      <CommitTextarea
        {...props}
        onDraftChange={(next) => {
          setDraft(next)
          props.onDraftChange?.(next)
        }}
      />
    </div>
  )
}

/** Which of a block's fields the cross-check reads again with the other model. */
type ContrastField = 'source' | 'translation'

/** A text as plain text between fine lines, no card around it: its number,
 * state and kind on one line, the source small and dimmed under it and the
 * translation leading. Highlighted while its layer, or one of a block's
 * parts, is selected. While the pointer is on it, it is selected or it holds
 * the focus, a block shows buttons that translate, read or clean it up alone,
 * and every text a button that deletes it. */
function StoryText({
  reviewing,
  onReview,
  onAdvance,
  progress,
  page,
  shown,
  first,
  number,
  panel,
  placement,
  layer,
  locked,
  issues,
  onIssue,
}: {
  reviewing: boolean
  onReview: (id: LayerId | null) => void
  onAdvance: (mark: 'doubtful' | 'correct') => void
  progress: { reviewed: number; total: number }
  page: PageId
  /** Its page is the one the canvas shows. */
  shown: boolean
  /** The page's first shown text, which carries no line above it. */
  first: boolean
  /** Its simple number, as the canvas badge draws it. */
  number: string
  /** Its panel's number, beside the badge as panel-text when wide. */
  panel?: string
  /** Its full panel placement, as the badge's tooltip. */
  placement: string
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
  // The translation as typed, before the field commits it, so Approve and
  // Keep alternative act on it at once instead of waiting out the pause.
  const committed = isBlockLayer(layer) ? plainText(layer.translation) : ''
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(null)
  const translation = draft && draft.base === committed ? draft.text : committed
  // The field the cross-check button acts on: the one last focused in this
  // block, or before either was, the source while its OCR is being reviewed
  // and the translation otherwise. Its answer waits under that field until
  // it is used or left; nothing is written before then. A failure toasts
  // as every mutation's does.
  const [focusedField, setFocusedField] = useState<ContrastField | null>(null)
  const contrastField = focusedField ?? (reviewing ? 'source' : 'translation')
  const [contrast, setContrast] = useState<{
    field: ContrastField
    current: string
    other: string
  } | null>(null)
  const contrastRun = useMutation({
    mutationFn: ({ field }: { field: ContrastField; current: string }) =>
      commands.contrastBlock(page, layer.id, field),
    onMutate: () => setContrast(null),
    onSuccess: (other, { field, current }) => setContrast({ field, current, other }),
  })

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
  const kind = isBlockLayer(layer)
    ? [
        layer.role === 'sfx'
          ? t('story.sfx')
          : layer.role === 'narration'
            ? t('story.narration')
            : null,
        kernel && kernel !== 'antique' ? t(`styles.kernels.${kernel}`) : null,
      ]
        .filter(Boolean)
        .join(' · ') || null
    : t('inspector.text')
  // Fields as plain text: no box, shading only while hovered or edited.
  const field =
    '-mx-1.5 min-h-6 w-[calc(100%+0.75rem)] max-w-none min-w-0 resize-none overflow-hidden rounded-md border-transparent bg-transparent px-1.5 py-0.5 shadow-none hover:bg-accent/50 focus:bg-accent/50 focus:shadow-[inset_0_0_0_1px_var(--border)] focus-visible:border-transparent focus-visible:ring-0 disabled:bg-transparent dark:bg-transparent dark:hover:bg-accent/50 dark:focus:bg-accent/50 dark:disabled:bg-transparent'
  const secondary =
    'pointer-events-none size-6 rounded-md text-muted-foreground opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-data-[selected=true]:pointer-events-auto group-data-[selected=true]:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 hover:text-foreground focus-visible:opacity-100'
  // The cross-check's answer under the field it read; using it is the only
  // moment it writes, leaving it closes without touching the field.
  const contrastResult = (field: ContrastField) =>
    contrast?.field === field ? (
      <ContrastResult
        current={contrast.current}
        other={contrast.other}
        locked={locked}
        onUse={() => {
          send(field === 'source' ? setSourceText : setText, layer.id, contrast.other)
          setContrast(null)
        }}
        onKeep={() => setContrast(null)}
      />
    ) : null
  return (
    <div
      data-selected={selected}
      className={cn(
        'group px-3 py-2.5 hover:bg-accent/20 data-[selected=true]:bg-primary/5',
        !first && 'border-t border-border/50',
      )}
      onFocus={() => {
        focus()
        if (shown) setStoryHover(layer.id)
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setStoryHover(null)
      }}
      // The canvas outlines only the texts of the page it shows.
      onPointerEnter={() => shown && setStoryHover(layer.id)}
      onPointerLeave={() => setStoryHover(null)}
    >
      <div className='relative flex min-h-6 flex-nowrap items-center gap-2'>
        {!hiddenLabels.includes('numbering') && (
          <ReadingNumber
            number={number}
            panel={panel}
            placement={placement}
            sfx={isBlockLayer(layer) && layer.role === 'sfx'}
          />
        )}
        {isBlockLayer(layer) && !hiddenLabels.includes(`status.${blockStatus(layer, locked)}`) && (
          <StatusLabel status={blockStatus(layer, locked)} />
        )}
        {kind && !hiddenLabels.includes('kind') && (
          <span className='shrink-0 rounded-full border border-border/60 px-1.5 py-0.5 text-[8px] font-semibold tracking-[0.12em] whitespace-nowrap text-muted-foreground/80 uppercase'>
            {kind}
          </span>
        )}
        <span className='flex-1' />
        <span className='absolute right-0 flex items-center bg-[var(--surface-panel)] pl-1'>
          {isBlockLayer(layer) && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon-xs'
                    aria-label={t('story.review.ocr.toggle')}
                    aria-pressed={reviewing}
                    disabled={locked}
                    className={cn(
                      secondary,
                      reviewing &&
                        'pointer-events-auto text-amber-600 opacity-100 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-400',
                    )}
                    onClick={() => {
                      focus()
                      onReview(reviewing ? null : layer.id)
                    }}
                  />
                }
              >
                <ScanEye className='size-3' />
              </TooltipTrigger>
              <TooltipContent side='left'>{t('story.review.ocr.toggle')}</TooltipContent>
            </Tooltip>
          )}
          {isBlockLayer(layer) && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon-xs'
                    aria-label={t('story.translate', { name: plainText(layer.source) })}
                    disabled={locked}
                    className={secondary}
                    onClick={() =>
                      send(commands.runPipeline, { blocks: [layer.id] }, ['translate'])
                    }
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
          {isBlockLayer(layer) &&
            (['recognize', 'inpaint'] as const).map((stage) => (
              <Tooltip key={stage}>
                <TooltipTrigger
                  render={
                    <Button
                      type='button'
                      variant='ghost'
                      size='icon-xs'
                      aria-label={t(`navigator.run.${stage}`)}
                      disabled={locked}
                      className={secondary}
                      onClick={() => send(commands.runPipeline, { blocks: [layer.id] }, [stage])}
                    />
                  }
                >
                  {stage === 'recognize' ? (
                    <ScanText className='size-3' />
                  ) : (
                    <Eraser className='size-3' />
                  )}
                </TooltipTrigger>
                <TooltipContent side='left'>{t(`navigator.run.${stage}`)}</TooltipContent>
              </Tooltip>
            ))}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type='button'
                  variant='ghost'
                  size='icon-xs'
                  aria-label={t('navigator.delete')}
                  disabled={locked}
                  className={cn(secondary, 'hover:text-destructive')}
                  onClick={() => removal.mutate()}
                />
              }
            >
              <Trash2 className='size-3' />
            </TooltipTrigger>
            <TooltipContent side='left'>{t('navigator.delete')}</TooltipContent>
          </Tooltip>
        </span>
      </div>
      {isBlockLayer(layer) ? (
        <>
          {reviewing && selected && <OcrCrop page={page} block={layer.id} />}
          <SpellField
            backdropClassName='px-1.5 py-0.5 text-[11px] leading-4 md:text-[11px]'
            data-story-source={layer.id}
            aria-label={t('layers.sourceLabel', { name })}
            placeholder={t('inspector.source')}
            wrap='soft'
            disabled={locked}
            className={`${field} text-[11px] leading-4 text-muted-foreground md:text-[11px]`}
            value={plainText(layer.source)}
            onFocus={() => setFocusedField('source')}
            onCommit={(text) => send(setSourceText, layer.id, text)}
          />
          {contrastResult('source')}
          {reviewing && selected && (
            <OcrCorrections layer={layer.id} source={plainText(layer.source)} locked={locked} />
          )}
          {reviewing && selected && (
            <div className='mt-1 flex flex-wrap items-center gap-1'>
              <Button
                type='button'
                variant='ghost'
                size='xs'
                className='h-6 rounded-full px-2 text-[10px] font-medium text-emerald-700 hover:bg-emerald-500/10 hover:text-emerald-700 dark:text-emerald-300 dark:hover:text-emerald-300'
                disabled={locked}
                onClick={() => onAdvance('correct')}
              >
                <Check className='size-3' />
                {t('story.review.ocr.correct')}
              </Button>
              <Button
                type='button'
                variant='ghost'
                size='xs'
                className='h-6 rounded-full px-2 text-[10px] font-medium text-amber-700 hover:bg-amber-500/10 hover:text-amber-700 dark:text-amber-300 dark:hover:text-amber-300'
                disabled={locked}
                onClick={() => onAdvance('doubtful')}
              >
                {t('story.review.ocr.nextDoubtful')}
              </Button>
              <span className='ml-auto text-[10px] text-muted-foreground tabular-nums'>
                {t('story.review.ocr.progress', progress)}
              </span>
            </div>
          )}
          <SpellField
            backdropClassName='px-1.5 py-0.5 text-[13px] leading-5 font-medium italic md:text-[13px]'
            data-story-translation={layer.id}
            aria-label={t('layers.translationLabel', { name })}
            placeholder={t('story.translationPlaceholder')}
            wrap='soft'
            disabled={locked}
            className={`${field} text-[13px] leading-5 font-medium text-foreground italic placeholder:opacity-70 md:text-[13px]`}
            value={committed}
            onFocus={() => setFocusedField('translation')}
            onDraftChange={(text) => setDraft({ base: committed, text })}
            onCommit={(text) => send(setText, layer.id, text)}
          />
          {contrastResult('translation')}
          {(layer.alternatives ?? []).map((alternative) => (
            <div
              key={alternative}
              className='group/alt mt-1 ml-0.5 flex items-center gap-1 rounded-r-md border-l-2 border-dotted border-muted-foreground/40 hover:bg-accent/40'
            >
              <button
                type='button'
                className='flex min-w-0 flex-1 items-center gap-2 py-1 pr-1 pl-2.5 text-left text-[11px] text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50'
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
                <span className='shrink-0 text-[8px] font-semibold tracking-[0.14em] text-muted-foreground/80 uppercase'>
                  {t('story.review.alternativeTag')}
                </span>
                <span className='min-w-0 flex-1 truncate'>{alternative}</span>
              </button>
              <Button
                type='button'
                variant='ghost'
                size='icon-xs'
                className='pointer-events-none size-5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/alt:pointer-events-auto group-hover/alt:opacity-100 hover:text-destructive focus-visible:pointer-events-auto focus-visible:opacity-100'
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
          <div className='mt-1.5 hidden flex-wrap items-center gap-0.5 group-focus-within:flex group-hover:flex group-data-[selected=true]:flex'>
            <BlockAction
              label={t(layer.approved ? 'story.review.approved' : 'story.review.approve')}
              pressed={Boolean(layer.approved)}
              disabled={locked || !translation.trim()}
              className={cn(
                layer.approved &&
                  'bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/20 hover:text-emerald-700 dark:text-emerald-300 dark:hover:text-emerald-300',
              )}
              onClick={() => send(setApproved, layer.id, !layer.approved)}
            >
              <Check className='size-3.5' />
            </BlockAction>
            <BlockAction
              label={t(
                layer.doubtful ? 'story.review.unmarkDoubtful' : 'story.review.markDoubtful',
              )}
              pressed={Boolean(layer.doubtful)}
              disabled={locked}
              className={cn(
                layer.doubtful &&
                  'bg-amber-500/15 text-amber-700 hover:bg-amber-500/20 hover:text-amber-700 dark:text-amber-300 dark:hover:text-amber-300',
              )}
              onClick={() => send(setDoubtful, layer.id, !layer.doubtful)}
            >
              <CircleHelp className='size-3.5' />
            </BlockAction>
            <BlockAction
              label={t('story.review.keepAlternative')}
              disabled={
                locked || !translation.trim() || (layer.alternatives ?? []).includes(translation)
              }
              onClick={() =>
                send(setAlternatives, layer.id, [...(layer.alternatives ?? []), translation])
              }
            >
              <BookmarkPlus className='size-3.5' />
            </BlockAction>
            <BlockAction
              label={t(
                contrastRun.isPending
                  ? 'story.contrast.checking'
                  : contrastField === 'source'
                    ? 'story.contrast.buttonSource'
                    : 'story.contrast.buttonTranslation',
              )}
              disabled={locked || contrastRun.isPending}
              onClick={() =>
                contrastRun.mutate({
                  field: contrastField,
                  current: contrastField === 'source' ? plainText(layer.source) : translation,
                })
              }
            >
              {contrastRun.isPending ? (
                <LoaderCircle className='size-3.5 animate-spin' />
              ) : (
                <Scale className='size-3.5' />
              )}
            </BlockAction>
            {issues
              .filter((issue) => !hiddenLabels.includes(`issue.${issue}`))
              .map((issue) => {
                // The three sentence-long warnings show their short name;
                // the full sentence lives in the tooltip, never cut off.
                const long =
                  issue === 'longTranslation' ||
                  issue === 'numberMismatch' ||
                  issue === 'punctuation'
                const full = t(`story.review.issue.${issue}`)
                const shown = long ? t(`settings.appearance.labels.descriptions.${issue}`) : full
                return (
                  <Tooltip key={issue}>
                    <TooltipTrigger
                      render={
                        <button
                          type='button'
                          aria-label={full}
                          className='inline-flex min-h-6 max-w-full min-w-0 items-center gap-1 rounded-full px-2 py-0.5 text-left text-[10px] leading-tight font-medium whitespace-normal text-amber-700 hover:bg-amber-500/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:text-amber-300'
                          onClick={() =>
                            onIssue(
                              // A doubtful word is looked up on its own: seeding
                              // the whole block would bury the one word the
                              // warning is about. Without a computed word the
                              // block's text stays the seed, as for every label.
                              issue === 'ocrWord'
                                ? (questionedWords(plainText(layer.source))[0] ??
                                    plainText(layer.source))
                                : plainText(layer.source),
                            )
                          }
                        />
                      }
                    >
                      <TriangleAlert className='size-3 shrink-0' />
                      <span className='min-w-0 wrap-anywhere'>{shown}</span>
                    </TooltipTrigger>
                    <TooltipContent className='max-w-64'>{full}</TooltipContent>
                  </Tooltip>
                )
              })}
          </div>
        </>
      ) : (
        <SpellField
          backdropClassName='px-1.5 py-0.5 text-[13px] leading-5 font-medium md:text-[13px]'
          aria-label={t('layers.textLabel', { name })}
          placeholder={t('inspector.text')}
          wrap='soft'
          disabled={locked}
          className={`${field} text-[13px] leading-5 font-medium text-foreground md:text-[13px]`}
          value={plainText(layer)}
          onCommit={(text) => send(setText, layer.id, text)}
        />
      )}
    </div>
  )
}

/** A block review action as one quiet icon; its name lives in the tooltip
 * and accessible label instead of taking room beside the text. */
function BlockAction({
  label,
  pressed,
  disabled,
  className,
  onClick,
  children,
}: {
  label: string
  pressed?: boolean
  disabled?: boolean
  className?: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type='button'
            variant='ghost'
            size='icon-xs'
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            className={cn(
              'size-6 rounded-full text-muted-foreground hover:bg-primary/10 hover:text-foreground',
              className,
            )}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side='top'>{label}</TooltipContent>
    </Tooltip>
  )
}

/** The cross-check's answer under its field: the field's own text and the
 * other model's, whether they agree, and the choice between them. */
function ContrastResult({
  current,
  other,
  locked,
  onUse,
  onKeep,
}: {
  current: string
  other: string
  locked: boolean
  onUse: () => void
  onKeep: () => void
}) {
  const { t } = useTranslation()
  const matches = current.trim() === other.trim()
  const rows = [
    [t('story.contrast.current'), current],
    [t('story.contrast.other'), other],
  ] as const
  return (
    <div className='mt-1 ml-0.5 rounded-r-md border-l-2 border-dotted border-muted-foreground/40 py-1 pr-1 pl-2.5'>
      {rows.map(([label, text]) => (
        <div key={label} className='flex items-baseline gap-2 py-0.5'>
          <span className='w-12 shrink-0 text-[8px] font-semibold tracking-[0.14em] text-muted-foreground/80 uppercase'>
            {label}
          </span>
          <span className='min-w-0 flex-1 text-[11px] leading-4 wrap-anywhere text-foreground'>
            {text.trim() ? text : t('story.contrast.empty')}
          </span>
        </div>
      ))}
      <div className='mt-0.5 flex flex-wrap items-center gap-1'>
        <span
          className={cn(
            'text-[10px] font-medium',
            matches
              ? 'text-emerald-700 dark:text-emerald-300'
              : 'text-amber-700 dark:text-amber-300',
          )}
        >
          {t(matches ? 'story.contrast.matches' : 'story.contrast.differs')}
        </span>
        <span className='flex-1' />
        <Button
          type='button'
          variant='ghost'
          size='xs'
          className='h-6 rounded-full px-2 text-[10px] font-medium text-muted-foreground hover:text-primary'
          disabled={locked || matches}
          onClick={onUse}
        >
          {t('story.contrast.use')}
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='xs'
          className='h-6 rounded-full px-2 text-[10px] font-medium text-muted-foreground hover:text-foreground'
          onClick={onKeep}
        >
          {t('story.contrast.keep')}
        </Button>
      </div>
    </div>
  )
}

/** The block's original lettering, enlarged, above its editable OCR while
 * reviewing: the background crop the desktop reads, never the rendered
 * page, which would show the clean-up and translation instead. */
function OcrCrop({ page, block }: { page: PageId; block: LayerId }) {
  const { t } = useTranslation()
  const [source, setSource] = useState<string | null>(null)
  const query = useQuery({
    queryKey: ['block-crop', page, block],
    queryFn: async () => new Uint8Array(await commands.getBlockCrop(page, block)),
    staleTime: Number.POSITIVE_INFINITY,
    notifyOnChangeProps: ['data', 'isError'],
  })
  const crop = query.data
  useEffect(() => {
    if (!crop) return
    const url = URL.createObjectURL(new Blob([crop.buffer], { type: 'image/webp' }))
    setSource(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [crop])
  return (
    <div className='mb-1 overflow-hidden rounded-md border border-amber-500/40 bg-white'>
      {source ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={source}
          alt={t('story.review.ocr.crop')}
          draggable={false}
          className='max-h-40 w-full object-contain'
        />
      ) : (
        <p className='px-2 py-3 text-center text-[10px] text-muted-foreground'>
          {query.isError ? t('story.review.ocr.cropError') : t('common.loading')}
        </p>
      )}
    </div>
  )
}
