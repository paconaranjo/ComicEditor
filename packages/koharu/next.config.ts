import { withSentryConfig } from '@sentry/nextjs/config'
import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // `next dev` otherwise writes an AGENTS.md here whenever a coding agent runs it; the
  // repository keeps its own agent rules.
  agentRules: false,
  devIndicators: false,
  transpilePackages: ['@koharu/ipc', '@koharu/ui'],
  output: 'export',
  images: {
    unoptimized: true,
  },
}

// Source maps go only to ComicEditor's own Sentry project, and only when
// its own build variables are set. The upstream SENTRY_* names are
// deliberately not read, so an inherited environment cannot upload to
// upstream's project; without all three, the build is plain Next. A pull
// request build never uploads: it runs the request's code, so a build
// credential must not be usable from it even if one reaches its
// environment by mistake.
const sentryOrg = process.env.COMICEDITOR_SENTRY_ORG
const sentryProject = process.env.COMICEDITOR_SENTRY_PROJECT
const sentryAuthToken = process.env.COMICEDITOR_SENTRY_AUTH_TOKEN
const pullRequest = process.env.GITHUB_EVENT_NAME?.startsWith('pull_request')

export default sentryOrg && sentryProject && sentryAuthToken && !pullRequest
  ? withSentryConfig(nextConfig, {
      org: sentryOrg,
      // The interface's events reach Sentry through the Rust SDK, so its
      // source maps go to the same ComicEditor project, where they resolve.
      project: sentryProject,
      authToken: sentryAuthToken,
      silent: !process.env.CI,
      // The build plugin reports nothing about itself, and the maps it
      // uploads do not stay in the exported interface Tauri bundles.
      telemetry: false,
      sourcemaps: { deleteSourcemapsAfterUpload: true },
    })
  : nextConfig
