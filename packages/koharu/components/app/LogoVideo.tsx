'use client'

import { useEffect, useRef } from 'react'

import { logoStatic, logoVideo } from '@/lib/logo'

/**
 * Calcifer animado en bucle.
 *
 * React no refleja `muted` como atributo en el DOM, y sin ese atributo
 * WebView2 (Windows) bloquea el autoplay: el video se quedaba en el
 * poster. Por eso se fija `muted` directamente sobre el elemento y se
 * llama a `play()` al montar y cuando puede reproducir.
 */
export function LogoVideo({
  size,
  className,
}: {
  size: number
  className?: string
}) {
  const ref = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const video = ref.current
    if (!video) return
    video.muted = true
    video.defaultMuted = true
    video.setAttribute('muted', '')
    video.play().catch(() => {})
  }, [])

  return (
    <video
      ref={ref}
      className={className}
      src={logoVideo}
      poster={logoStatic}
      width={size}
      height={size}
      autoPlay
      loop
      muted
      playsInline
      preload='auto'
      disablePictureInPicture
      aria-hidden='true'
      onCanPlay={(event) => {
        event.currentTarget.muted = true
        event.currentTarget.play().catch(() => {})
      }}
    />
  )
}
