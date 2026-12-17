'use client'

import { InferenceControl } from '@/components/editor/InferenceControl'
import { send, usePage, usePreferences } from '@/lib/queries'
import { pipelineStages, useKoharuStore, type PipelineScope } from '@/lib/store'
import { commands, type PageId, type Stage, type Target } from '@koharu/ipc/protocol'

export function CanvasCommandBar() {
  const page = usePage().data
  const preferences = usePreferences().data
  const selectedPages = useKoharuStore((state) => state.selectedPages)
  const jobs = useKoharuStore((state) => state.jobs)
  const running = Object.values(jobs).find((job) => job.state === 'running')

  const run = (selection: PipelineScope, stages: Stage[]) => {
    const target: Target = selection === 'project' ? 'project' : { pages: selectedPages }
    // A run takes its stages in the pipeline's order, whichever order they were picked in.
    const ordered = pipelineStages.filter((stage) => stages.includes(stage))
    const preview =
      ordered.includes('restore') &&
      (preferences?.pipeline.restorer?.preview ?? true) &&
      selection === 'selected-pages' &&
      selectedPages.length === 1
    if (!preview) {
      send(commands.runPipeline, target, ordered)
      return
    }
    void runWithPreview(target, selectedPages[0], ordered)
  }

  return (
    <header className='flex h-10 shrink-0 items-center gap-2 border-b border-border/80 bg-[var(--surface-toolbar)] px-2.5'>
      <div className='min-w-0 flex-1' />
      <InferenceControl disabled={!page || Boolean(running)} onRun={run} />
    </header>
  )
}

/** Restoration alone first, then its before/after preview over the canvas:
 * Apply keeps the restored base and runs the rest, Discard undoes the
 * restoration (one undo step) and runs the rest on the original. */
async function runWithPreview(target: Target, page: PageId, ordered: Stage[]) {
  const before = await previewImage(page)
  const known = new Set(Object.keys(useKoharuStore.getState().jobs))
  send(commands.runPipeline, target, ['restore'])
  const outcome = await waitForRun(known)
  const rest = ordered.filter((stage) => stage !== 'restore')
  const continueRest = () => {
    if (rest.length > 0) send(commands.runPipeline, target, rest)
  }
  if (outcome !== 'done' || !before) {
    // A failed or stopped restoration has nothing to preview; the rest
    // still runs on the original, as a run past a failed page does.
    continueRest()
    return
  }
  const after = await previewImage(page)
  if (!after) {
    continueRest()
    return
  }
  const close = () => {
    useKoharuStore.getState().setRestorePreview(null)
    URL.revokeObjectURL(before)
    URL.revokeObjectURL(after)
  }
  useKoharuStore.getState().setRestorePreview({
    before,
    after,
    apply: () => {
      close()
      continueRest()
    },
    discard: () => {
      close()
      // The rest waits for the undo, or it would read the restored page.
      void commands
        .undo()
        .catch(() => undefined)
        .then(continueRest)
    },
  })
}

/** Near full height, not the rail's 256-pixel thumbnail: stretched over
 * the canvas, the thumbnail made before and after equally blurry. */
async function previewImage(page: PageId): Promise<string | null> {
  try {
    const bytes = new Uint8Array(await commands.getPagePreview(page))
    return URL.createObjectURL(new Blob([bytes.buffer], { type: 'image/webp' }))
  } catch {
    return null
  }
}

/** The state the next run ends in, once it appears and finishes. */
function waitForRun(known: Set<string>): Promise<string> {
  return new Promise((resolve) => {
    const check = () => {
      const jobs = Object.values(useKoharuStore.getState().jobs).filter(
        (job) => !known.has(String(job.id)),
      )
      const ended = jobs.find((job) => job.state !== 'running')
      if (ended) {
        unsubscribe()
        resolve(ended.state)
      }
    }
    const unsubscribe = useKoharuStore.subscribe(check)
    check()
  })
}
