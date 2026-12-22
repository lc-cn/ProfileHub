const flag = (name: string) => process.env[name]?.trim().toLowerCase() ?? ''
const isOff = (v: string) => ['0', 'false', 'no', 'off'].includes(v)
const isOn = (v: string) => ['1', 'true', 'yes', 'on'].includes(v)

/**
 * 谁可以新建组织。任何人都能注册账号，而新建组织会得到控制台权限，
 * 因此默认只有平台管理员可以；设为开启值才对所有人开放，设为关闭值则全部禁止。
 */
export function allowSelfServiceTenantCreate(isPlatformAdmin: boolean): boolean {
  const v = flag('ALLOW_SELF_SERVICE_TENANT_CREATE')
  return isOn(v) || (isPlatformAdmin && !isOff(v))
}

/** 是否允许新用户自己创建账号（邮箱注册和 GitHub 首次登录） */
export function registrationOpen(): boolean {
  return !isOff(flag('REGISTRATION_OPEN'))
}
