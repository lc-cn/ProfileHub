import { NextResponse } from 'next/server'
import { z } from 'zod'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@/lib/password'

const requiredText = (label: string, max = 200) =>
  z.string({ error: `${label}必填` }).trim().min(1, `${label}必填`).max(max, `${label}不能超过 ${max} 个字符`)
const description = z.string({ error: '描述格式不正确' }).max(2000, '描述不能超过 2000 个字符').nullish()
const status = z.boolean({ error: '状态格式不正确' }).optional()
const idList = (label: string) => z.array(z.string(), { error: `${label}格式不正确` }).max(1000, `${label}过多`).optional()

export const applicationBody = z.object({ name: requiredText('应用名'), code: requiredText('编码'), description, status })
export const featureBody = z.object({
  name: requiredText('功能名'), code: requiredText('编码'), description, applicationId: requiredText('所属应用'),
})
export const permissionBody = z.object({
  name: requiredText('权限名'), code: requiredText('编码'), description, featureId: requiredText('所属功能'),
})
const roleFields = { name: requiredText('角色名'), description, permissionIds: idList('权限列表'),
  isDefault: z.boolean({ error: '默认角色格式不正确' }).optional() }
export const createRoleBody = z.object({
  ...roleFields,
  applicationId: requiredText('所属应用'),
  code: requiredText('角色编码', 64).regex(/^[a-z0-9][a-z0-9_-]*$/, '角色编码只能包含小写字母、数字、连字符和下划线，并以字母或数字开头'),
})
/** 应用和编码创建后固定；仅用于确认没有改动，或为未归属的旧角色补选应用 */
export const updateRoleBody = z.object({
  ...roleFields, applicationId: requiredText('所属应用').optional(), code: requiredText('角色编码').optional(),
})

export const emailField = z.string({ error: '邮箱必填' }).trim().max(320, '邮箱过长').regex(/^[^\s@]+@[^\s@]+$/, '邮箱格式不正确')

const assignedRoleIds = z.array(z.string(), { error: '角色列表格式不正确' }).max(1000, '角色列表过多')
/** 到期时间须在将来，统一存成 UTC；null 表示长期 */
const expiresAt = z.iso.datetime({ offset: true, error: '到期时间格式不正确' })
  .transform((value) => new Date(value).toISOString())
  .refine((value) => value > new Date().toISOString(), '到期时间必须晚于现在')
  .nullish()
/** 按邮箱给某人加上本应用的角色，已有的保留，有效期只延长不缩短 */
export const addAssignmentBody = z.object({ email: emailField, roleIds: assignedRoleIds.min(1, '请选择角色'), expiresAt })
/** 把某人在本应用的角色改为给定列表，空列表表示全部收回 */
export const setAssignmentBody = z.object({ roleIds: assignedRoleIds, expiresAt, previousRoleIds: idList('原有角色') })

/** 清单内容由 permission-manifest.ts 校验，以便指出出错的位置 */
export const previewManifestBody = z.object({ manifest: z.unknown() })
export const applyManifestBody = z.object({ manifest: z.unknown(), fingerprint: z.string({ error: '请先查看差异' }).length(64, '请先查看差异') })

const userFields = {
  name: requiredText('姓名'),
  email: emailField,
  password: z.string({ error: '密码格式不正确' }).max(200, '密码不能超过 200 个字符').nullish(),
  avatar: z.string({ error: '头像格式不正确' }).nullish(),
  status,
  roleIds: idList('角色列表'),
}
export const createUserBody = z.object(userFields)
/** tenantRole 由路由按治理规则校验并返回稳定错误码 */
export const updateUserBody = z.object({ ...userFields, previousRoleIds: idList('原有角色'), tenantRole: z.unknown().optional() })

const newPassword = z.string({ error: '密码必填' })
  .min(MIN_PASSWORD_LENGTH, `密码至少 ${MIN_PASSWORD_LENGTH} 位`)
  .max(MAX_PASSWORD_LENGTH, `密码不能超过 ${MAX_PASSWORD_LENGTH} 个字符`)

export const registerBody = z.object({
  csrfToken: z.string({ error: '请求无效' }),
  token: z.string({ error: '链接无效' }),
  name: requiredText('姓名'),
  password: newPassword,
})

export const resetPasswordBody = z.object({
  csrfToken: z.string({ error: '请求无效' }),
  token: z.string({ error: '链接无效' }),
  password: newPassword,
  /** 动态码或备份码；账号开启了两步验证时必填 */
  code: z.string({ error: '请求无效' }).max(64, '验证失败').optional(),
})

export const systemConfigBody = z.object({
  configs: z.array(z.object({
    key: requiredText('配置键'),
    value: z.string({ error: '配置值格式不正确' }).max(10_000, '配置值过长'),
    group: z.string().max(200).default('general'),
    label: z.string().max(200).default(''),
  }), { error: '缺少 configs' }).max(200, '配置项过多'),
})

/** 解析并校验 JSON 请求体；失败时返回可直接响应的 400，而不是让数据库约束报出 500。 */
export async function parseJsonBody<T extends z.ZodType>(
  request: Request,
  schema: T
): Promise<{ data: z.output<T>; response?: undefined } | { data?: undefined; response: NextResponse }> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return { response: NextResponse.json({ error: '请求体不是有效的 JSON' }, { status: 400 }) }
  }
  const parsed = schema.safeParse(raw)
  if (parsed.success) return { data: parsed.data }
  return { response: NextResponse.json({ error: parsed.error.issues[0]?.message ?? '参数无效' }, { status: 400 }) }
}
