'use client'

import { Monitor, Moon, Sun } from 'lucide-react'
import { useTheme } from 'next-themes'
import { useSyncExternalStore } from 'react'
import { cn } from '@/lib/utils'
import { useI18n, type Locale } from '@/i18n/context'

const themes = [
  { value: 'light', icon: Sun, labelKey: 'common.themeLight' },
  { value: 'dark', icon: Moon, labelKey: 'common.themeDark' },
  { value: 'system', icon: Monitor, labelKey: 'common.themeSystem' },
]

const locales: { value: Locale; text: string; labelKey: string }[] = [
  { value: 'zh', text: '中', labelKey: 'common.localeZh' },
  { value: 'en', text: 'EN', labelKey: 'common.localeEn' },
]

const group = 'flex items-center rounded-full bg-foreground/6 p-0.5'
const option =
  'grid h-9 min-w-9 place-items-center rounded-full px-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground md:h-7 md:min-w-7 md:px-1.5'
const selected = 'bg-card text-foreground shadow-sm'

const subscribe = () => () => {}

/** 主题与语言切换；登录前后的页面共用 */
export function Preferences({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme()
  const { locale, setLocale, t } = useI18n()
  // 服务端不知道用户选了哪个主题，水合完成后再标记选中项
  const mounted = useSyncExternalStore(subscribe, () => true, () => false)

  return (
    <div className={cn('flex items-center gap-2', className)}>
      <div className={group} role="group" aria-label={t('common.appearance')}>
        {themes.map(({ value, icon: Icon, labelKey }) => (
          <button
            key={value}
            type="button"
            className={cn(option, mounted && theme === value && selected)}
            aria-pressed={mounted && theme === value}
            aria-label={t(labelKey)}
            title={t(labelKey)}
            onClick={() => setTheme(value)}
          >
            <Icon className="size-4 md:size-3.5" aria-hidden />
          </button>
        ))}
      </div>
      <div className={group} role="group" aria-label={t('common.language')}>
        {locales.map(({ value, text, labelKey }) => (
          <button
            key={value}
            type="button"
            className={cn(option, locale === value && selected)}
            aria-pressed={locale === value}
            aria-label={t(labelKey)}
            title={t(labelKey)}
            onClick={() => setLocale(value)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  )
}
