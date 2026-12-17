'use client'

import { logoStatic } from '@/lib/logo'

/** Calcifer, logotipo fijo de ComicEditor, con fondo transparente. */
export function Logo({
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
      src={logoStatic}
      width={size}
      height={size}
      alt=''
      aria-hidden='true'
      draggable={false}
    />
  )
}
