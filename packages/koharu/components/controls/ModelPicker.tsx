'use client'

import { useVirtualizer } from '@tanstack/react-virtual'
import { LoaderCircle, Star } from 'lucide-react'
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'

import { MenuPanel } from '@/components/controls/MenuPanel'
import { PickerSearch } from '@/components/controls/PickerSearch'
import { orderModels, parseFavorites, toggleFavorite, type ModelSection } from '@/lib/models'
import { languageName } from '@/lib/translation'
import { vendorName } from '@/lib/vendors'
import type { Model } from '@koharu/ipc/protocol'
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  useComboboxFilteredItems,
} from '@koharu/ui/components/combobox'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import { cn } from '@koharu/ui/lib/utils'

/** A row of the list: a section's or vendor's heading, or one of its models with its place among
 * the matches. */
type Row = { heading: string; headingKey: string } | { model: Model; index: number }

/** A row's height in pixels until it's drawn: a model's one line, or a heading. A model whose
 * name wraps is measured once it's drawn. */
const height = (row: Row | undefined) => (row && 'model' in row ? 28 : 24)

/** The list's height in pixels, which it opens with the model in use in the middle of, unless
 * favorites or recommendations head it, which it opens on instead. */
const LIST_HEIGHT = 288

/** Where the starred references of a picker live between sessions, by the picker's own key: the
 * translator's and agent's models share one list, a pipeline stage keeps its own. */
const favoritesKey = (key: string) => `koharu.modelFavorites.${key}`

/** The starred references for `key`, kept in local storage and shared by every picker open on it:
 * starring in one is heard by the others through a window event, as local storage only speaks to
 * other windows. */
export function useModelFavorites(key: string): [string[], (reference: string) => void] {
  const read = () =>
    parseFavorites(
      typeof window === 'undefined' ? null : window.localStorage.getItem(favoritesKey(key)),
    )
  const [favorites, setFavorites] = useState<string[]>(read)
  useEffect(() => {
    setFavorites(read())
    const hear = (event: Event) => {
      if ((event as CustomEvent<string>).detail === key) setFavorites(read())
    }
    window.addEventListener('koharu:model-favorites', hear)
    return () => window.removeEventListener('koharu:model-favorites', hear)
    // `read` closes over `key` alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const toggle = (reference: string) => {
    const next = toggleFavorite(read(), reference)
    window.localStorage.setItem(favoritesKey(key), JSON.stringify(next))
    setFavorites(next)
    window.dispatchEvent(new CustomEvent('koharu:model-favorites', { detail: key }))
  }
  return [favorites, toggle]
}

/** A model's star: filled while it's a favorite. Pressing it stars or unstars without picking
 * the model, so the press stops before the row under it hears it. */
export function FavoriteStar({
  name,
  favorite,
  onToggle,
  className,
}: {
  name: string
  favorite: boolean
  onToggle: () => void
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <button
      type='button'
      aria-label={t(favorite ? 'modelPicker.removeFavorite' : 'modelPicker.addFavorite', {
        model: name,
      })}
      aria-pressed={favorite}
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded transition-colors outline-none hover:text-amber-400 focus-visible:ring-2 focus-visible:ring-ring/50',
        favorite ? 'text-amber-400' : 'text-muted-foreground/60',
        className,
      )}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        event.stopPropagation()
        event.preventDefault()
      }}
      onClick={(event) => {
        event.stopPropagation()
        event.preventDefault()
        onToggle()
      }}
    >
      <Star className={cn('size-3.5', favorite && 'fill-amber-400')} />
    </button>
  )
}

/** Picks a model by its `vendor/model` reference, from Koharu's own and each vendor's that has a
 * key or a sign-in, as Claude's and Codex's model menus do: a search line, then the starred
 * favorites, the ones recommended for `targetLanguage` when the picker translates, and the rest
 * under their vendors one row each, the one in use checked, and the keyboard's arrows and Enter.
 * A row's star favorites it without picking it. `onBack` gives it a heading that goes back, for a
 * menu it opens inside of. */
export function ModelPicker({
  value,
  models,
  targetLanguage,
  loading = false,
  disabled = false,
  onBack,
  onSelect,
}: {
  value: string | null
  models: Model[]
  /** The language being translated into, for the recommended section; none, no section. */
  targetLanguage?: string
  loading?: boolean
  disabled?: boolean
  onBack?: () => void
  onSelect: (reference: string) => void
}) {
  const { t, i18n } = useTranslation()
  const [query, setQuery] = useState('')
  const [favorites, toggle] = useModelFavorites('models')
  const list = useRef<{ reveal: (index: number) => void }>(null)
  const ordered = useMemo(
    () => orderModels(models, favorites, targetLanguage),
    [models, favorites, targetLanguage],
  )
  const sections = useMemo(
    () => new Map(ordered.map(({ model, section }) => [model.reference, section])),
    [ordered],
  )
  const items = useMemo(() => ordered.map(({ model }) => model), [ordered])
  const headed = ordered.some(({ section }) => section !== 'all')

  const body = (
    <Combobox<Model>
      inline
      open
      virtualized
      items={items}
      value={items.find((model) => model.reference === value) ?? null}
      inputValue={query}
      readOnly={disabled}
      itemToStringLabel={(model) => model.name}
      isItemEqualToValue={(model, other) => model.reference === other.reference}
      filter={(model, text) => {
        const needle = text.trim().toLocaleLowerCase()
        return [model.name, model.reference, model.vendor].some((candidate) =>
          candidate.toLocaleLowerCase().includes(needle),
        )
      }}
      onInputValueChange={setQuery}
      onValueChange={(model) => model && onSelect(model.reference)}
      onItemHighlighted={(_, { reason, index }) => {
        if (reason === 'keyboard') list.current?.reveal(index)
      }}
    >
      <div className='mb-0.5 border-b border-border/60 pb-1'>
        <PickerSearch query={query} label={t('modelPicker.search')} onClear={() => setQuery('')} />
      </div>
      {/* Its children come only while nothing matches, so it's empty, and hidden, otherwise. */}
      <ComboboxEmpty className='flex items-center gap-2 px-2.5 py-5 empty:hidden'>
        {loading && models.length === 0 && <LoaderCircle className='size-3.5 animate-spin' />}
        {t(
          models.length > 0
            ? 'modelPicker.noResults'
            : loading
              ? 'modelPicker.loading'
              : 'modelPicker.empty',
        )}
      </ComboboxEmpty>
      <ComboboxList aria-label={t('modelPicker.title')} className='max-h-none overflow-visible p-0'>
        {/* Anew for each query, so a filtered list starts at its top. */}
        <ModelList
          key={query}
          selected={value}
          sections={sections}
          favorites={favorites}
          startAtTop={headed && query === ''}
          recommendedLabel={
            targetLanguage
              ? t('modelPicker.recommendedFor', {
                  language: languageName(targetLanguage, i18n.language),
                })
              : ''
          }
          onToggleFavorite={toggle}
          ref={list}
        />
      </ComboboxList>
    </Combobox>
  )
  return onBack ? (
    <MenuPanel title={t('modelPicker.title')} backDisabled={disabled} onBack={onBack}>
      {body}
    </MenuPanel>
  ) : (
    <div className='min-w-0 overflow-hidden'>{body}</div>
  )
}

/** The matches under their sections' and vendors' headings. Only the rows in view exist, as a
 * vendor such as OpenRouter lists hundreds of models; `reveal` scrolls to a match the keyboard
 * reaches. */
function ModelList({
  selected,
  sections,
  favorites,
  startAtTop,
  recommendedLabel,
  onToggleFavorite,
  ref,
}: {
  selected: string | null
  sections: Map<string, ModelSection>
  favorites: string[]
  startAtTop: boolean
  recommendedLabel: string
  onToggleFavorite: (reference: string) => void
  ref: Ref<{ reveal: (index: number) => void }>
}) {
  const { t } = useTranslation()
  const matches = useComboboxFilteredItems<Model>()
  const rows = useMemo(
    () =>
      matches.flatMap((model, index): Row[] => {
        const section = sections.get(model.reference) ?? 'all'
        const previous = matches[index - 1]
        const previousSection = previous ? (sections.get(previous.reference) ?? 'all') : null
        const heading =
          section !== previousSection
            ? section === 'favorites'
              ? { heading: t('modelPicker.favorites'), headingKey: 'section:favorites' }
              : section === 'recommended'
                ? { heading: recommendedLabel, headingKey: 'section:recommended' }
                : null
            : null
        const vendor =
          section === 'all' && (previousSection !== 'all' || previous?.vendor !== model.vendor)
            ? { heading: vendorName(model.vendor, t), headingKey: `vendor:${model.vendor}` }
            : null
        return [...(heading ? [heading] : []), ...(vendor ? [vendor] : []), { model, index }]
      }),
    [matches, sections, recommendedLabel, t],
  )
  const current = rows.findIndex((row) => 'model' in row && row.model.reference === selected)
  const viewport = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport.current,
    getItemKey: (index) => {
      const row = rows[index]
      return row ? ('model' in row ? row.model.reference : row.headingKey) : index
    },
    estimateSize: (index) => height(rows[index]),
    paddingStart: 2,
    paddingEnd: 2,
    overscan: 8,
    // The list opens on its favorites and recommendations when it has them, and otherwise on the
    // model in use, wherever it is, in its middle. The virtualizer scrolls here each time it
    // takes the list, as a second mount in Strict Mode does, where a scroll of the list's own
    // would be undone.
    initialOffset: () =>
      startAtTop || current < 0
        ? 0
        : Math.max(
            0,
            rows.slice(0, current).reduce((top, row) => top + height(row), 2) +
              (28 - LIST_HEIGHT) / 2,
          ),
    initialRect: { width: 256, height: LIST_HEIGHT },
  })

  useImperativeHandle(ref, () => ({
    reveal: (index) =>
      virtualizer.scrollToIndex(
        rows.findIndex((row) => 'model' in row && row.index === index),
        { align: 'auto' },
      ),
  }))

  if (rows.length === 0) return null
  return (
    <ScrollArea
      className='max-h-72 min-w-0 overflow-hidden'
      viewportClassName='h-auto max-h-72 min-w-0 overscroll-contain'
      viewportRef={viewport}
    >
      <div className='relative w-full min-w-0' style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index]
          if (!row) return null
          const place = { transform: `translateY(${item.start}px)` }
          if (!('model' in row)) {
            return (
              <div
                key={item.key}
                role='presentation'
                className='absolute top-0 left-0 flex h-6 w-full items-end truncate px-2 pb-0.5 text-[10px] text-muted-foreground'
                style={place}
              >
                {row.heading}
              </div>
            )
          }
          return (
            <ComboboxItem
              key={item.key}
              index={row.index}
              value={row.model}
              aria-label={t('modelPicker.useModel', {
                model: row.model.name,
                provider: vendorName(row.model.vendor, t),
              })}
              aria-setsize={matches.length}
              aria-posinset={row.index + 1}
              data-index={item.index}
              ref={virtualizer.measureElement}
              className='absolute top-0 left-0 pr-12'
              style={place}
            >
              {/* A name has no spaces to wrap at, and a long one differs from its neighbours only
                  at its end, such as a quantization, so it breaks anywhere rather than cut off. */}
              <span className='min-w-0 flex-1 wrap-anywhere'>{row.model.name}</span>
              {/* Before the tick's place at the row's end, which the item keeps for itself. */}
              <FavoriteStar
                name={row.model.name}
                favorite={favorites.includes(row.model.reference)}
                onToggle={() => onToggleFavorite(row.model.reference)}
                className='absolute right-6'
              />
            </ComboboxItem>
          )
        })}
      </div>
    </ScrollArea>
  )
}
