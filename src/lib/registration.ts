import { githubConfigured } from '@/lib/github-login'
import { mailConfigured } from '@/lib/mailer'
import { registrationOpen } from '@/lib/tenant-policy'

/** 新用户现在能不能自己注册：已开放，且至少有一种注册方式可用 */
export function registrationAvailable(): boolean {
  return registrationOpen() && (githubConfigured() || mailConfigured())
}
