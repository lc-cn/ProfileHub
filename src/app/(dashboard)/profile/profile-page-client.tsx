'use client'

import { useState } from 'react'
import { getCsrfToken, signOut, useSession } from 'next-auth/react'
import { CircleUserRound } from 'lucide-react'
import { Field, PasswordInput } from '@/components/common/field'
import { FormAlert, FormDialog } from '@/components/common/form-dialog'
import { ListSkeleton, LoadFailed } from '@/components/common/states'
import { PageShell, PageHeader } from '@/components/layout/page-shell'
import { ConnectedAppsCard } from '@/components/profile/connected-apps-card'
import { ReauthNotice } from '@/components/profile/identity-notice'
import { ProfileSecurityCard } from '@/components/profile/profile-security-card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useErrorText } from '@/hooks/use-error-text'
import { useResource } from '@/hooks/use-resource'
import { useToast } from '@/hooks/use-toast'
import { useI18n } from '@/i18n/context'
import { requestJson } from '@/lib/request-json'

const PROFILE_TABS = ['general', 'password', 'security', 'apps', 'danger'] as const
export type ProfileTab = (typeof PROFILE_TABS)[number]

type ProfileUser = {
  id: string
  name: string
  email: string
  image: string | null
  avatar: string | null
  hasPassword: boolean
  emailVerified: boolean
}

const tabLabels: Record<ProfileTab, string> = {
  general: 'profile.tabGeneral',
  password: 'profile.tabPassword',
  security: 'profile.tabSecurity',
  apps: 'connectedApps.title',
  danger: 'profile.tabDanger',
}

export function ProfilePageClient({ initialTab = 'general' }: { initialTab?: ProfileTab }) {
  const { t } = useI18n()
  const { data, failed, reload } = useResource<{ user: ProfileUser; mailEnabled: boolean; recentSignIn: boolean }>('/api/profile')
  const [tab, setTab] = useState(initialTab)
  // 已在本页时从别处点进来（例如两步验证提示条），跟随地址里的标签
  const [linkedTab, setLinkedTab] = useState(initialTab)
  if (linkedTab !== initialTab) {
    setLinkedTab(initialTab)
    setTab(initialTab)
  }
  const user = data?.user

  return (
    <PageShell mainVariant="narrow">
      <PageHeader title={t('profile.title')} description={t('profile.subtitle')} />
      {failed ? (
        <Card><CardContent><LoadFailed onRetry={reload} /></CardContent></Card>
      ) : !user ? (
        <Card><CardContent className="pt-5"><ListSkeleton rows={4} /></CardContent></Card>
      ) : (
        <Tabs value={tab} onValueChange={(value) => setTab(value as ProfileTab)}>
          <TabsList aria-label={t('profile.title')} className="grid w-full grid-cols-2 max-sm:*:last:col-span-2 sm:inline-flex sm:w-auto">
            {PROFILE_TABS.map((value) => <TabsTrigger key={value} value={value}>{t(tabLabels[value])}</TabsTrigger>)}
          </TabsList>
          {/* 保留未显示的标签，切换时不丢正在填写的内容 */}
          <TabsContent value="general" forceMount className="data-[state=inactive]:hidden">
            <ProfileForm user={user} mailEnabled={data.mailEnabled} recentSignIn={data.recentSignIn} onSaved={reload} />
          </TabsContent>
          <TabsContent value="password" forceMount className="data-[state=inactive]:hidden">
            <PasswordForm user={user} recentSignIn={data.recentSignIn} onSaved={reload} />
          </TabsContent>
          <TabsContent value="security" forceMount className="data-[state=inactive]:hidden">
            <ProfileSecurityCard />
          </TabsContent>
          <TabsContent value="apps">
            <ConnectedAppsCard />
          </TabsContent>
          <TabsContent value="danger">
            <DeleteAccount user={user} recentSignIn={data.recentSignIn} />
          </TabsContent>
        </Tabs>
      )}
    </PageShell>
  )
}

function ProfileForm({ user, mailEnabled, recentSignIn, onSaved }: { user: ProfileUser; mailEnabled: boolean; recentSignIn: boolean; onSaved: () => void }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const { update: updateSession } = useSession()
  const errorText = useErrorText()
  const [name, setName] = useState(user.name)
  const [email, setEmail] = useState(user.email)
  const [image, setImage] = useState(user.image ?? '')
  const [avatar, setAvatar] = useState(user.avatar ?? '')
  const [password, setPassword] = useState('')
  const [sending, setSending] = useState(false)
  const emailChanged = email.trim() !== user.email
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const preview = /^https:\/\//i.test(image.trim()) ? image.trim() : ''

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const data = await requestJson<{ emailPending?: string | null; sessionPatch?: { name: string; email: string; image: string | null } }>('/api/profile', {
        method: 'PATCH',
        body: { name, email, image: image.trim() || null, avatar: avatar.trim() || null, ...(emailChanged ? { password } : {}) },
      })
      if (data.sessionPatch) {
        const { name, email, image } = data.sessionPatch
        await updateSession({ name, email, image })
      }
      setPassword('')
      if (data.emailPending) {
        setEmail(user.email)
        toast({ title: t('profile.profileUpdated'), description: t('identity.emailPending', { email: data.emailPending }) })
      } else {
        toast({ title: t('profile.profileUpdated') })
      }
      onSaved()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSaving(false)
    }
  }

  async function sendVerification() {
    setSending(true)
    setError('')
    try {
      await requestJson('/api/profile/email/request', { method: 'POST', body: { csrfToken: await getCsrfToken() } })
      toast({ title: t('identity.verificationSent') })
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSending(false)
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>{t('profile.sectionProfile')}</CardTitle></CardHeader>
      <CardContent>
        <form onSubmit={save} className="app-form-stack">
          <FormAlert>{error}</FormAlert>
          <Field label={t('profile.name')} required>
            {(control) => <Input {...control} autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label={t('profile.email')} required>
            {(control) => <Input {...control} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          {emailChanged ? (
            user.hasPassword ? (
              <Field label={t('profile.currentPassword')} hint={t('identity.emailNeedsPassword')} required>
                {(control) => <PasswordInput {...control} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
              </Field>
            ) : recentSignIn ? null : <ReauthNotice tab="general" />
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Badge variant={user.emailVerified ? 'success' : 'warning'}>{t(user.emailVerified ? 'identity.emailVerified' : 'identity.emailUnverified')}</Badge>
              {mailEnabled && !user.emailVerified ? (
                <Button type="button" variant="outline" size="sm" loading={sending} onClick={() => void sendVerification()}>{t('identity.sendVerification')}</Button>
              ) : null}
            </div>
          )}
          <div className="flex items-end gap-3">
            <span className="app-tone-tile size-11 overflow-hidden md:size-10">
              {preview ? (
                // 头像是用户填写的外部地址，不走图片优化代理
                // eslint-disable-next-line @next/next/no-img-element
                <img key={preview} src={preview} alt="" referrerPolicy="no-referrer" className="size-full object-cover" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} />
              ) : (
                <CircleUserRound className="size-5" aria-hidden />
              )}
            </span>
            <Field label={t('profile.imageUrl')} className="flex-1">
              {(control) => <Input {...control} type="url" inputMode="url" placeholder="https://" value={image} onChange={(e) => setImage(e.target.value)} />}
            </Field>
          </div>
          <Field label={t('profile.avatarUrl')}>
            {(control) => <Input {...control} type="url" inputMode="url" placeholder="https://" value={avatar} onChange={(e) => setAvatar(e.target.value)} />}
          </Field>
          <Button type="submit" className="sm:self-start" loading={saving}>{saving ? t('experience.saving') : t('profile.saveProfile')}</Button>
        </form>
      </CardContent>
    </Card>
  )
}

function PasswordForm({ user, recentSignIn, onSaved }: { user: ProfileUser; recentSignIn: boolean; onSaved: () => void }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const errorText = useErrorText()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [checked, setChecked] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const nextError = checked && next.length < 8 ? t('profile.passwordTooShort') : undefined
  const repeatError = checked && next !== repeat ? t('profile.passwordMismatch') : undefined

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (saving) return
    setChecked(true)
    setError('')
    if (next.length < 8 || next !== repeat) return
    setSaving(true)
    try {
      await requestJson('/api/profile/password', {
        method: 'PUT',
        body: { ...(user.hasPassword ? { currentPassword: current } : {}), newPassword: next },
      })
      setCurrent('')
      setNext('')
      setRepeat('')
      setChecked(false)
      toast({ title: t('profile.passwordChanged') })
      onSaved()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('profile.sectionPassword')}</CardTitle>
        {user.hasPassword ? null : <CardDescription>{t('profile.noPasswordHint')}</CardDescription>}
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="app-form-stack">
          {user.hasPassword || recentSignIn ? null : <ReauthNotice tab="password" />}
          <FormAlert>{error}</FormAlert>
          {user.hasPassword ? (
            <Field label={t('profile.currentPassword')}>
              {(control) => <PasswordInput {...control} autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />}
            </Field>
          ) : null}
          <Field label={t('profile.newPassword')} hint={nextError ? undefined : t('profile.passwordTooShort')} error={nextError}>
            {(control) => <PasswordInput {...control} autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} />}
          </Field>
          <Field label={t('profile.confirmNewPassword')} error={repeatError}>
            {(control) => <PasswordInput {...control} autoComplete="new-password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} />}
          </Field>
          <Button type="submit" className="sm:self-start" loading={saving}>{saving ? t('experience.saving') : t('profile.changePassword')}</Button>
        </form>
      </CardContent>
    </Card>
  )
}

function DeleteAccount({ user, recentSignIn }: { user: ProfileUser; recentSignIn: boolean }) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  async function remove() {
    setDeleting(true)
    setError('')
    try {
      await requestJson('/api/profile', { method: 'DELETE', body: user.hasPassword ? { password: value } : { confirmEmail: value } })
      await signOut({ callbackUrl: '/login' })
    } catch (failure) {
      setError(errorText(failure))
      setDeleting(false)
    }
  }

  function close() {
    setOpen(false)
    setValue('')
    setError('')
  }

  return (
    <Card className="border-danger/40">
      <CardHeader>
        <CardTitle className="text-danger">{t('profile.deleteAccount')}</CardTitle>
        <CardDescription>{t('profile.deleteWarning')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {user.hasPassword || recentSignIn ? null : <ReauthNotice tab="danger" />}
        <Button type="button" variant="destructive" disabled={!user.hasPassword && !recentSignIn} className="w-full sm:w-auto" onClick={() => setOpen(true)}>{t('profile.deleteAccount')}</Button>
      </CardContent>
      <FormDialog
        open={open}
        title={t('profile.deleteAccount')}
        submitLabel={t('profile.deleteConfirm')}
        savingLabel={t('ui.deletingAccount')}
        destructive
        saving={deleting}
        error={error}
        errors={noErrors}
        canSubmit={value !== ''}
        onClose={close}
        onSubmit={() => void remove()}
      >
        <p className="text-sm leading-[1.375rem] text-muted-foreground">{t('profile.deleteWarning')}</p>
        <Field label={t(user.hasPassword ? 'profile.deletePlaceholderPassword' : 'profile.deletePlaceholderEmail')}>
          {(control) =>
            user.hasPassword ? (
              <PasswordInput {...control} autoComplete="current-password" value={value} onChange={(e) => setValue(e.target.value)} />
            ) : (
              <Input {...control} type="email" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} />
            )
          }
        </Field>
      </FormDialog>
    </Card>
  )
}

const noErrors = {}
