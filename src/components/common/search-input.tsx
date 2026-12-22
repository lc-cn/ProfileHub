'use client'

import { Search, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n/context'

export function SearchInput({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  const { t } = useI18n()
  return (
    <div className="relative w-full sm:max-w-sm">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        type="text"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        placeholder={label}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="px-9"
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={t('experience.clearSearch')}
          className="absolute right-0 top-0 grid h-full w-10 place-items-center rounded-lg text-muted-foreground hover:text-foreground"
        >
          <X className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  )
}
