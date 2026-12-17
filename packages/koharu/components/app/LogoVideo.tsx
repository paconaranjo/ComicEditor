'use client'

import { logoAnimated, logoStatic } from '@/lib/logo'

/**
 * Calcifer animado en bucle.
 *
 * Va como GIF animado en <img>: el WebP animado y el video MP4 con
 * autoplay se quedaban quietos en WebView2 (Windows) en la PC de
 * Pakito, incluso fijando `muted` en el DOM y llamando a `play()`.
 * Un GIF no depende de permisos de reproducción: el navegador lo
 * anima siempre. Si el GIF fallara, se cae al PNG estático.
 */
export function LogoVideo({
  size,
  className,
}: {
  size: number
  className?: string
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className={className}
      src={logoAnimated}
      width={size}
      height={size}
      alt=''
      aria-hidden='true'
      draggable={false}
      onError={(event) => {
        if (event.currentTarget.src !== logoStatic) {
          event.currentTarget.src = logoStatic
        }
      }}
    />
  )
}
