'use client'

import {
  ArrowLeftRight,
  Check,
  Copy,
  FileArchive,
  FolderOpen,
  Link2,
  Minus,
  Plus,
  RotateCcw,
  Trash2,
  TriangleAlert,
  Wand2,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ReferenceBatch } from '@/components/editor/ReferenceBatch'
import { ReferenceTransfer } from '@/components/editor/ReferenceTransfer'
import { formatError } from '@/lib/errors'
import { send, showError, useProject } from '@/lib/queries'
import {
  type Corners,
  type PassMode,
  IDENTITY_CORNERS,
  confidenceLevel,
  cornersMatrix,
  formatBytes,
  pairPages,
  sameReferencePages,
  unpairedReference,
} from '@/lib/reference'
import { setReference } from '@/lib/scene'
import { useKoharuStore } from '@/lib/store'
import {
  commands,
  type Reference,
  type ReferenceAlignment,
  type ReferenceStatus,
} from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import { cn } from '@koharu/ui/lib/utils'

type View = 'work' | 'reference' | 'blend' | 'blink'

const LEVEL_CLASS = {
  green: 'bg-emerald-500',
  amber: 'bg-amber-500',
  red: 'bg-red-500',
} as const

/** The linked reference edition the transfer stage reads from: pick one,
 * pair its pages with the project's by order, shift the pairing when
 * one edition carries an extra cover, and align each pair — an
 * automatic proposal or four dragged corners, judged by blend or
 * blink. Only a confirmed alignment is stored, as data of the pair;
 * passing its texts is the section under the alignment. */
export function ReferencePanel() {
  const { t } = useTranslation()
  const project = useProject().data
  const reference = project?.meta.reference ?? null
  const pages = project?.pages ?? []
  const setReferenceOpen = useKoharuStore((state) => state.setReferenceOpen)
  const showPanel = useKoharuStore((state) => state.showPanel)
  const [selected, setSelected] = useState(0)
  const [view, setView] = useState<View>('blend')
  const [opacity, setOpacity] = useState(0.5)
  const [blinkOn, setBlinkOn] = useState(true)
  const [proposal, setProposal] = useState<{
    page: string
    corners: Corners
    confidence: number | null
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [passMode, setPassMode] = useState<PassMode>('texts')
  const [colorIntensity, setColorIntensity] = useState(1)
  const [colorKeepLines, setColorKeepLines] = useState(true)
  const [images, setImages] = useState<{ work: string; reference: string; aspect: number } | null>(
    null,
  )
  const frame = useRef<HTMLDivElement>(null)
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 })
  const dragging = useRef<number | null>(null)
  const [badges, setBadges] = useState<{ number: number; x: number; y: number }[]>([])
  const [status, setStatus] = useState<ReferenceStatus | null>(null)
  const [confirmingSwap, setConfirmingSwap] = useState(false)
  const [acting, setActing] = useState(false)
  const warnedFor = useRef<string | null>(null)

  const offset = reference?.offset ?? 0
  const rows = reference ? pairPages(pages.length, reference.pages, offset) : []
  const row = rows[selected]
  const page = pages[selected]
  const referenceIndex = selected + offset
  const stored: ReferenceAlignment | undefined = reference?.alignments?.find(
    (alignment) => alignment.page === page?.id && alignment.reference === row?.reference,
  )
  const active =
    proposal && proposal.page === page?.id
      ? proposal
      : stored
        ? { page: stored.page, corners: stored.corners as Corners, confidence: stored.confidence }
        : null
  const corners = active?.corners ?? IDENTITY_CORNERS
  const confidence = active?.confidence ?? null
  const confirmed = Boolean(stored) && !proposal
  const storedColor = reference?.colors?.find(
    (color) => color.page === page?.id && color.reference === row?.reference,
  )

  // The colour controls start from what the selected page already
  // holds, so adjusting and passing again starts where it stands.
  useEffect(() => {
    if (storedColor) {
      setColorIntensity(storedColor.intensity)
      setColorKeepLines(storedColor.keep_lines ?? true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedColor?.page, storedColor?.reference])

  // Whether the linked reference can still be read where it lives.
  // Missing, the project stays editable and pairing and passing wait;
  // the warning shows once per missing source, and the panel keeps
  // the locate buttons.
  const missing = status?.found === false
  useEffect(() => {
    let alive = true
    setStatus(null)
    if (!reference) return
    void commands
      .referenceStatus()
      .then((answer) => {
        if (!alive) return
        setStatus(answer)
        if (!answer.found && warnedFor.current !== reference.source) {
          warnedFor.current = reference.source
          showError(t('reference.missing'), t('reference.missingHint'))
        }
      })
      .catch(() => {
        if (alive) setStatus(null)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference?.source, reference?.embedded?.length])

  // The blink judges the drawing: the reference page comes and goes
  // over the work page every 0.6 s. Balloons change because the
  // lettering differs; the panels should not move.
  useEffect(() => {
    if (view !== 'blink') return
    const timer = setInterval(() => setBlinkOn((on) => !on), 600)
    return () => clearInterval(timer)
  }, [view])

  // Both previews for the selected pair, as object URLs.
  useEffect(() => {
    let alive = true
    const urls: string[] = []
    setImages(null)
    if (!reference || !page || !row?.reference || missing) return
    void (async () => {
      try {
        const [work, referencePage] = await Promise.all([
          commands.getPageBackgroundPreview(page.id),
          commands.getReferencePage(referenceIndex),
        ])
        if (!alive) return
        const workUrl = URL.createObjectURL(new Blob([work], { type: 'image/webp' }))
        const referenceUrl = URL.createObjectURL(new Blob([referencePage], { type: 'image/webp' }))
        urls.push(workUrl, referenceUrl)
        const probe = new Image()
        probe.onload = () => {
          if (alive) {
            setImages({
              work: workUrl,
              reference: referenceUrl,
              aspect: probe.naturalWidth / Math.max(1, probe.naturalHeight),
            })
          }
        }
        probe.src = workUrl
      } catch (error) {
        if (alive) showError(t('reference.alignFailed'), formatError(error, t))
      }
    })()
    return () => {
      alive = false
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference?.source, page?.id, referenceIndex, row?.reference, missing])

  useEffect(() => {
    const element = frame.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      setFrameSize({ width: element.clientWidth, height: element.clientHeight })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [images])

  const pick = async (folder: boolean) => {
    const source = await commands.pickReference(folder)
    if (!source) return
    const next: Reference = {
      source: source.path,
      fingerprint: source.fingerprint,
      pages: source.pages,
      offset: 0,
      enabled: false,
      alignments: [],
      transfers: [],
      colors: [],
      embedded: [],
    }
    setProposal(null)
    setSelected(0)
    send(setReference, next)
  }

  if (!reference) {
    return (
      <div className='grid gap-2 overflow-y-auto p-3'>
        <p className='text-[11px] leading-4 text-muted-foreground'>{t('reference.empty')}</p>
        <div className='flex flex-wrap gap-1'>
          <Button type='button' variant='outline' size='xs' onClick={() => void pick(false)}>
            <FileArchive className='size-3' /> {t('reference.pickFile')}
          </Button>
          <Button type='button' variant='outline' size='xs' onClick={() => void pick(true)}>
            <FolderOpen className='size-3' /> {t('reference.pickFolder')}
          </Button>
        </div>
        <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.linked')}</p>
      </div>
    )
  }

  const paired = rows.filter((entry) => entry.reference !== null).length
  const name = reference.source.replaceAll('\\', '/').split('/').at(-1) || reference.source
  const shift = (by: number) => {
    // A new pairing makes every stored alignment stale.
    setProposal(null)
    setBadges([])
    send(setReference, {
      ...reference,
      offset: offset + by,
      alignments: [],
      transfers: [],
      colors: [],
    })
  }
  const remove = () => {
    send(setReference, null)
    setReferenceOpen(false)
    showPanel('story')
  }
  // Relinking a moved reference with the same picker: only the same
  // pages in the same order relink, so the pairing and alignments
  // keep naming the pages they were made against.
  const locate = async (folder: boolean) => {
    const source = await commands.pickReference(folder)
    if (!source) return
    if (!sameReferencePages(reference.pages, source.pages)) {
      showError(t('reference.missing'), t('reference.locateMismatch'))
      return
    }
    warnedFor.current = null
    send(setReference, {
      ...reference,
      source: source.path,
      fingerprint: source.fingerprint,
      embedded: [],
    })
  }
  const swap = async () => {
    if (acting) return
    setActing(true)
    try {
      await commands.swapReferenceRoles()
      setConfirmingSwap(false)
      setProposal(null)
      setBadges([])
      setSelected(0)
    } catch (error) {
      showError(t('reference.swapFailed'), formatError(error, t))
    } finally {
      setActing(false)
    }
  }
  const embed = async () => {
    if (acting) return
    setActing(true)
    try {
      setStatus(await commands.embedReference())
    } catch (error) {
      showError(t('reference.embedFailed'), formatError(error, t))
    } finally {
      setActing(false)
    }
  }
  const align = async () => {
    if (!page || !row?.reference || busy) return
    setBusy(true)
    try {
      const answer = await commands.alignReference(page.id, referenceIndex)
      setProposal({
        page: page.id,
        corners: answer.corners as Corners,
        confidence: answer.confidence,
      })
    } catch (error) {
      showError(t('reference.alignFailed'), formatError(error, t))
    } finally {
      setBusy(false)
    }
  }
  const confirm = () => {
    if (!page || !row?.reference) return
    const alignment: ReferenceAlignment = {
      page: page.id,
      reference: row.reference,
      corners,
      confidence: confidence ?? 0,
    }
    const alignments = [
      ...(reference.alignments ?? []).filter((entry) => entry.page !== page.id),
      alignment,
    ]
    setProposal(null)
    send(setReference, { ...reference, alignments })
  }
  const reset = () => {
    if (!page) return
    setProposal({ page: page.id, corners: IDENTITY_CORNERS, confidence: null })
  }
  const moveCorner = (index: number, event: React.PointerEvent) => {
    const element = frame.current
    if (!element || !page) return
    const rect = element.getBoundingClientRect()
    const x = Math.min(1.25, Math.max(-0.25, (event.clientX - rect.left) / rect.width))
    const y = Math.min(1.25, Math.max(-0.25, (event.clientY - rect.top) / rect.height))
    const next = corners.map((corner, at) =>
      at === index ? ([x, y] as [number, number]) : corner,
    ) as Corners
    setProposal({ page: page.id, corners: next, confidence })
  }
  // In colour modes the frame previews the colour itself: the
  // reference warped by the corners, blended as it will pass over
  // the work background, at the chosen intensity.
  const colorPreview = passMode !== 'texts'
  const referenceOpacity = colorPreview
    ? colorIntensity
    : view === 'work'
      ? 0
      : view === 'reference'
        ? 1
        : view === 'blink'
          ? blinkOn
            ? 1
            : 0
          : opacity

  return (
    <div className='grid min-h-0 gap-2 overflow-y-auto p-3'>
      <div className='grid gap-0.5'>
        <p
          className='flex items-center gap-1 truncate text-[11px] font-medium'
          title={reference.source}
        >
          <Link2 className='size-3 shrink-0' /> {name}
        </p>
        <p className='text-[9px] leading-3 text-muted-foreground'>
          {t('reference.summary', {
            paired,
            total: pages.length,
            unpaired: unpairedReference(pages.length, reference.pages, offset),
          })}
        </p>
      </div>
      {missing ? (
        <div className='grid gap-1.5 rounded-md border border-amber-500/50 p-2' role='alert'>
          <p className='flex items-center gap-1 text-[11px] font-medium'>
            <TriangleAlert className='size-3 shrink-0' /> {t('reference.missing')}
          </p>
          <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.missingHint')}</p>
          <div className='flex flex-wrap gap-1'>
            <Button type='button' variant='outline' size='xs' onClick={() => void locate(false)}>
              <FileArchive className='size-3' /> {t('reference.locateFile')}
            </Button>
            <Button type='button' variant='outline' size='xs' onClick={() => void locate(true)}>
              <FolderOpen className='size-3' /> {t('reference.locateFolder')}
            </Button>
          </div>
        </div>
      ) : (
        <div className='grid gap-1'>
          <div className='flex flex-wrap items-center gap-1'>
            <Button
              type='button'
              variant='outline'
              size='xs'
              disabled={acting}
              onClick={() => setConfirmingSwap((held) => !held)}
            >
              <ArrowLeftRight className='size-3' /> {t('reference.swap')}
            </Button>
            {status && !status.embedded && (
              <Button
                type='button'
                variant='outline'
                size='xs'
                disabled={acting}
                onClick={() => void embed()}
              >
                <Copy className='size-3' />{' '}
                {t('reference.embed', { size: formatBytes(status.reference_bytes) })}
              </Button>
            )}
            {status?.embedded && (
              <span className='text-[9px] text-muted-foreground'>{t('reference.embedded')}</span>
            )}
          </div>
          {status && !status.embedded && (
            <p className='text-[9px] leading-3 text-muted-foreground'>
              {t('reference.embedHint', {
                project: formatBytes(status.project_bytes),
                total: formatBytes(status.project_bytes + status.reference_bytes),
              })}
            </p>
          )}
          {confirmingSwap && (
            <div className='grid gap-1.5 rounded-md border p-2'>
              <p className='text-[9px] leading-3 text-muted-foreground'>
                {t('reference.swapHint')}
              </p>
              <div className='flex gap-1'>
                <Button type='button' size='xs' disabled={acting} onClick={() => void swap()}>
                  <ArrowLeftRight className='size-3' /> {t('reference.swapConfirm')}
                </Button>
                <Button
                  type='button'
                  variant='ghost'
                  size='xs'
                  onClick={() => setConfirmingSwap(false)}
                >
                  {t('reference.swapCancel')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      <div className='flex items-center gap-1'>
        <span className='text-[11px]'>{t('reference.offset')}</span>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          aria-label={t('reference.offsetLess')}
          disabled={missing}
          onClick={() => shift(-1)}
        >
          <Minus className='size-3' />
        </Button>
        <span className='min-w-6 text-center text-[11px] tabular-nums'>{offset}</span>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          aria-label={t('reference.offsetMore')}
          disabled={missing}
          onClick={() => shift(1)}
        >
          <Plus className='size-3' />
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          aria-label={t('reference.remove')}
          className='ml-auto text-muted-foreground'
          onClick={remove}
        >
          <Trash2 className='size-3' />
        </Button>
      </div>
      <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.offsetHint')}</p>
      <ol className='grid max-h-40 gap-0.5 overflow-y-auto'>
        {rows.map((entry) => {
          const alignment = reference.alignments?.find(
            (candidate) =>
              candidate.page === pages[entry.work]?.id && candidate.reference === entry.reference,
          )
          return (
            <li key={entry.work}>
              <button
                type='button'
                aria-pressed={entry.work === selected}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-1.5 py-0.5 text-left text-[11px] hover:bg-primary/10',
                  entry.work === selected && 'bg-primary/15',
                )}
                onClick={() => {
                  setSelected(entry.work)
                  setProposal(null)
                  setBadges([])
                }}
              >
                <span className='shrink-0 text-muted-foreground tabular-nums'>
                  {t('reference.workPage', { number: entry.work + 1 })}
                </span>
                <span
                  className={
                    entry.reference
                      ? 'min-w-0 flex-1 truncate'
                      : 'flex-1 text-muted-foreground italic'
                  }
                >
                  {entry.reference ?? t('reference.noPair')}
                </span>
                {alignment && (
                  <span
                    role='img'
                    aria-label={t('reference.aligned', {
                      confidence: Math.round(alignment.confidence),
                    })}
                    title={t('reference.aligned', {
                      confidence: Math.round(alignment.confidence),
                    })}
                    className={cn(
                      'size-2 shrink-0 rounded-full',
                      LEVEL_CLASS[confidenceLevel(alignment.confidence)],
                    )}
                  />
                )}
              </button>
            </li>
          )
        })}
      </ol>

      {!missing && (
        <ReferenceBatch
          pages={pages}
          reference={reference}
          history={project?.history}
          passMode={passMode}
          colorIntensity={colorIntensity}
          colorKeepLines={colorKeepLines}
        />
      )}
      {row?.reference && page && !missing ? (
        <section aria-label={t('reference.align')} className='grid gap-1.5'>
          <div className='flex flex-wrap items-center gap-1'>
            {(['work', 'reference', 'blend', 'blink'] as View[]).map((mode) => (
              <Button
                key={mode}
                type='button'
                variant={view === mode ? 'secondary' : 'ghost'}
                size='xs'
                aria-pressed={view === mode}
                onClick={() => setView(mode)}
              >
                {t(`reference.view.${mode}`)}
              </Button>
            ))}
          </div>
          {view === 'blend' && (
            <label className='flex items-center gap-2 text-[11px]'>
              {t('reference.opacity')}
              <input
                type='range'
                min={0}
                max={1}
                step={0.05}
                value={opacity}
                aria-label={t('reference.opacity')}
                className='min-w-0 flex-1'
                onChange={(event) => setOpacity(Number(event.target.value))}
              />
            </label>
          )}
          <div
            ref={frame}
            className='relative w-full touch-none overflow-hidden rounded-md bg-muted select-none'
            style={{ aspectRatio: images?.aspect ?? 0.7 }}
          >
            {images && (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={images.work}
                  alt=''
                  draggable={false}
                  className='absolute inset-0 h-full w-full'
                />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={images.reference}
                  alt=''
                  draggable={false}
                  className='absolute inset-0 h-full w-full origin-top-left'
                  style={{
                    opacity: referenceOpacity,
                    mixBlendMode: colorPreview && colorKeepLines ? 'color' : 'normal',
                    transform: cornersMatrix(corners, frameSize.width, frameSize.height),
                  }}
                />
                {corners.map(([x, y], index) => (
                  <button
                    key={index}
                    type='button'
                    aria-label={t('reference.corner', { number: index + 1 })}
                    className='absolute size-3.5 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border-2 border-primary bg-background shadow'
                    style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
                    onPointerDown={(event) => {
                      dragging.current = index
                      event.currentTarget.setPointerCapture(event.pointerId)
                      moveCorner(index, event)
                    }}
                    onPointerMove={(event) => {
                      if (dragging.current === index) moveCorner(index, event)
                    }}
                    onPointerUp={() => {
                      dragging.current = null
                    }}
                    onPointerCancel={() => {
                      dragging.current = null
                    }}
                  />
                ))}
                {badges.map((badge) => (
                  <span
                    key={badge.number}
                    aria-hidden
                    className='absolute grid size-4 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-pink-500 text-[9px] font-medium text-white shadow'
                    style={{ left: `${badge.x}%`, top: `${badge.y}%` }}
                  >
                    {badge.number}
                  </span>
                ))}
              </>
            )}
          </div>
          <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.blinkHint')}</p>
          <div className='flex flex-wrap items-center gap-1'>
            <Button
              type='button'
              variant='outline'
              size='xs'
              disabled={busy}
              onClick={() => void align()}
            >
              <Wand2 className='size-3' /> {t('reference.alignAuto')}
            </Button>
            <Button type='button' variant='ghost' size='xs' onClick={reset}>
              <RotateCcw className='size-3' /> {t('reference.reset')}
            </Button>
            <Button
              type='button'
              size='xs'
              className='ml-auto'
              disabled={confirmed}
              onClick={confirm}
            >
              <Check className='size-3' /> {t('reference.confirm')}
            </Button>
          </div>
          <p className='flex items-center gap-1.5 text-[11px]' aria-live='polite'>
            {confidence !== null && (
              <span
                aria-hidden
                className={cn('size-2 rounded-full', LEVEL_CLASS[confidenceLevel(confidence)])}
              />
            )}
            {confirmed
              ? t('reference.aligned', { confidence: Math.round(confidence ?? 0) })
              : proposal
                ? confidence !== null
                  ? t('reference.proposal', { confidence: Math.round(confidence) })
                  : t('reference.manual')
                : t('reference.notAligned')}
          </p>
          {confidence !== null && confidence < 80 && (
            <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.lowHint')}</p>
          )}
        </section>
      ) : missing ? null : (
        <p className='text-[11px] text-muted-foreground'>{t('reference.noPair')}</p>
      )}
      {row?.reference && page && !missing && (
        <ReferenceTransfer
          key={`${page.id}:${row.reference}`}
          page={page.id}
          pageNumber={selected + 1}
          workSize={[page.size.width, page.size.height]}
          referenceIndex={referenceIndex}
          referenceName={row.reference}
          referenceImage={images?.reference ?? null}
          corners={corners}
          confirmed={confirmed}
          enabled={reference.enabled ?? false}
          stored={reference.transfers?.find(
            (transfer) => transfer.page === page.id && transfer.reference === row.reference,
          )}
          storedColor={storedColor}
          passMode={passMode}
          onPassMode={setPassMode}
          colorIntensity={colorIntensity}
          onColorIntensity={setColorIntensity}
          colorKeepLines={colorKeepLines}
          onColorKeepLines={setColorKeepLines}
          onToggleColor={() =>
            storedColor &&
            send(setReference, {
              ...reference,
              colors: (reference.colors ?? []).map((color) =>
                color.page === page.id && color.reference === row.reference
                  ? { ...color, visible: !(color.visible ?? true) }
                  : color,
              ),
            })
          }
          onRemoveColor={() =>
            send(setReference, {
              ...reference,
              colors: (reference.colors ?? []).filter(
                (color) => !(color.page === page.id && color.reference === row.reference),
              ),
            })
          }
          history={project?.history}
          onToggleStage={() =>
            send(setReference, { ...reference, enabled: !(reference.enabled ?? false) })
          }
          onBadges={setBadges}
        />
      )}
    </div>
  )
}
