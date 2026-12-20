/** ComicEditor's own releases; never upstream Koharu's. */
export const releasesUrl = 'https://github.com/paconaranjo/ComicEditor/releases'

export type Release = {
  version: string
  url: string
  notes: string
}

type GitHubRelease = {
  tag_name?: unknown
  html_url?: unknown
  body?: unknown
  draft?: unknown
}

/** The newest `v*` release newer than `current`, or null when up to date.
 * Nightly pre-releases are not updates: only version tags count. */
export function newerRelease(releases: GitHubRelease[], current: string): Release | null {
  let best: Release | null = null
  for (const release of releases) {
    if (release.draft === true || typeof release.tag_name !== 'string') continue
    const version = release.tag_name.replace(/^v/, '')
    if (!/^\d+\.\d+\.\d+$/.test(version)) continue
    if (compareVersions(version, current) <= 0) continue
    if (best && compareVersions(version, best.version) <= 0) continue
    best = {
      version,
      url: typeof release.html_url === 'string' ? release.html_url : releasesUrl,
      notes: typeof release.body === 'string' ? release.body.trim() : '',
    }
  }
  return best
}

export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let index = 0; index < 3; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/** A newer release the signed updater can download and install in place.
 * The signature is verified against the public key in tauri.conf.json
 * before anything is installed; the private key never leaves the
 * maintainer's release secrets. */
export type SignedUpdate = {
  version: string
  notes: string
  install: (onProgress: (percent: number | null) => void) => Promise<void>
}

/** Asks the signed updater endpoint (this repository's `latest.json`).
 * Returns null when up to date and throws when no signed manifest is
 * published yet, so the caller can fall back to the release page. */
export async function checkSignedUpdate(): Promise<SignedUpdate | null> {
  const { check } = await import('@tauri-apps/plugin-updater')
  const update = await check()
  if (!update) return null
  return {
    version: update.version,
    notes: (update.body ?? '').trim(),
    install: async (onProgress) => {
      let total = 0
      let downloaded = 0
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0
          onProgress(total > 0 ? 0 : null)
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength
          onProgress(total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null)
        } else if (event.event === 'Finished') {
          onProgress(100)
        }
      })
      const { relaunch } = await import('@tauri-apps/plugin-process')
      await relaunch()
    },
  }
}

/** Asks GitHub for ComicEditor releases. Called only from Help → Check for
 * updates, so the app makes no network request at startup. */
export async function checkForUpdate(current: string): Promise<Release | null> {
  const response = await fetch(
    'https://api.github.com/repos/paconaranjo/ComicEditor/releases?per_page=20',
    { headers: { Accept: 'application/vnd.github+json' } },
  )
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  return newerRelease((await response.json()) as GitHubRelease[], current)
}
