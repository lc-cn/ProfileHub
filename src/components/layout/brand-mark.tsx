import { cn } from '@/lib/utils'

/** 品牌图形：一个人像轮廓由三段不同分区色的弧组成，表示多个应用共用一个身份 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={cn('size-9 shrink-0', className)} aria-hidden>
      <rect width="40" height="40" rx="12" fill="var(--jade-soft)" />
      <circle cx="20" cy="15" r="5.5" fill="var(--primary)" />
      <g fill="none" strokeWidth="4" strokeLinecap="round">
        <path d="M9 30a11 11 0 0 1 4.2-6.2" stroke="var(--aqua)" />
        <path d="M18.2 21.9a11 11 0 0 1 5.6.6" stroke="var(--amber)" />
        <path d="M28.4 25.7A11 11 0 0 1 31 30" stroke="var(--coral)" />
      </g>
    </svg>
  )
}
