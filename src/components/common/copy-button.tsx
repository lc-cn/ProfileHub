'use client'

import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'

export function CopyButton({ value, label, text, size = 'sm' }: { value: string; label: string; text?: string; size?: 'sm' | 'default' }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
    } catch {
      toast({ title: t('experience.copyFail'), variant: 'destructive' })
    }
  }

  const Icon = copied ? Check : Copy
  return (
    <Button type="button" size={size} variant="outline" disabled={!value} onClick={() => void copy()} aria-label={copied ? t('ui.copied') : label}>
      <Icon className={copied ? 'size-3.5 text-success' : 'size-3.5'} aria-hidden />
      <span aria-live="polite">{copied ? t('ui.copied') : text ?? t('experience.copy')}</span>
    </Button>
  )
}
