'use client'

import { Fragment } from 'react'
import { Field } from '@/components/common/field'
import { NativeSelect } from '@/components/common/native-select'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n/context'

export const formatExpiry = (value: string, locale: string) =>
  new Date(value).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })

/** 角色名列表，有到期时间的在后面注明 */
export function HeldRoles({ roles }: { roles: { id: string; name: string; expiresAt: string | null }[] }) {
  const { t, locale } = useI18n()
  return roles.map((role, index) => (
    <Fragment key={role.id}>
      {index > 0 ? t('assignments.separator') : null}
      {role.name}
      {role.expiresAt ? (
        <span className="text-[0.8125rem] font-normal text-muted-foreground">{t('expiry.inline', { time: formatExpiry(role.expiresAt, locale) })}</span>
      ) : null}
    </Fragment>
  ))
}

export type ExpiryChoice = { mode: 'keep' | 'never' | '7' | '30' | '90' | 'date'; date: string }

/** 选择的日期按本地时间当天结束计算 */
export function expiryValue({ mode, date }: ExpiryChoice): string | null | undefined {
  if (mode === 'keep') return undefined
  if (mode === 'never') return null
  if (mode === 'date') return new Date(`${date}T23:59:59`).toISOString()
  return new Date(Date.now() + Number(mode) * 86_400_000).toISOString()
}

export const expiryMissing = ({ mode, date }: ExpiryChoice) =>
  mode === 'date' && !(new Date(`${date}T23:59:59`).getTime() > Date.now())

/** 有效期。allowKeep 用于修改已有分配，默认不动原来的有效期。 */
export function ExpiryField({ value, onChange, allowKeep = false, error }: {
  value: ExpiryChoice
  onChange: (next: ExpiryChoice) => void
  allowKeep?: boolean
  error?: string
}) {
  const { t } = useI18n()
  return (
    <>
      <Field label={t('expiry.label')} hint={t(allowKeep ? 'expiry.hintEdit' : 'expiry.hint')}>
        {(control) => (
          <NativeSelect {...control} value={value.mode} onChange={(e) => onChange({ ...value, mode: e.target.value as ExpiryChoice['mode'] })}>
            {allowKeep ? <option value="keep">{t('expiry.keep')}</option> : null}
            <option value="never">{t('expiry.never')}</option>
            {(['7', '30', '90'] as const).map((days) => <option key={days} value={days}>{t('expiry.days', { count: days })}</option>)}
            <option value="date">{t('expiry.pickDate')}</option>
          </NativeSelect>
        )}
      </Field>
      {value.mode === 'date' ? (
        <Field label={t('expiry.date')} error={error} required>
          {(control) => <Input {...control} type="date" value={value.date} onChange={(e) => onChange({ ...value, date: e.target.value })} />}
        </Field>
      ) : null}
    </>
  )
}

/** 谁在什么时候分配的 */
export function GrantSource({ role: { createdAt, grantedBy } }: { role: { createdAt: string; grantedBy: { id: string | null; name: string | null } | null } }) {
  const { t, locale } = useI18n()
  const time = new Date(createdAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US', { dateStyle: 'medium' })
  if (!grantedBy) return t('accessQuery.grantedAt', { time })
  const name = grantedBy.name ?? t(grantedBy.id ? 'roleChanges.deletedAccount' : 'roleChanges.system')
  return t('accessQuery.grantedBy', { name, time })
}
