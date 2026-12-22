import { createHash } from 'node:crypto'
import type { InStatement, ResultSet } from '@libsql/client'
import { z } from 'zod'
import { getDb, newId, nowIso } from '@/lib/db'
import { withWriteTx } from '@/lib/db-tx'
import { activeGrant } from '@/lib/role-expiry'
import { assertMayImportManifest, isConsoleApplication, roleChangeEntry, RolePolicyError, type RoleActor, type RoleChangeDetail } from '@/lib/role-policy'

/**
 * 权限清单：应用声明自己有哪些模块、权限和建议角色，管理员看过差异后导入。
 *
 * 上次导入的清单保存在 `Application.permissionManifestJson`，与现状、新清单三方对比：
 * - 现状仍与上次的清单一致，跟随新清单；不一致说明在后台改过，保持不动，只提示；
 * - 清单不再包含的权限先停用。角色里仍保留它，但不再返回给应用；重新声明后恢复；
 * - 后台自建的模块、权限和角色，以及角色分配和默认角色，清单都不涉及。
 */
const text = (label: string, max = 200) =>
  z.string({ error: `${label}必填` }).trim().min(1, `${label}必填`).max(max, `${label}不能超过 ${max} 个字符`)
const code = (label: string) => text(label).regex(/^\S+$/, `${label}不能包含空格`)
const description = z.string({ error: '描述格式不正确' }).trim().max(2000, '描述不能超过 2000 个字符').nullish().transform((v) => v || null)
const list = <T extends z.ZodType>(label: string, item: T, max: number) =>
  z.array(item, { error: `缺少${label}，或格式不正确` }).max(max, `${label}不能超过 ${max} 项`)
const strict = <T extends z.ZodRawShape>(shape: T) =>
  z.strictObject(shape, { error: (issue) => (issue.code === 'unrecognized_keys' ? `有不认识的字段 ${issue.keys.join('、')}` : '格式不正确') })

const manifestSchema = strict({
  modules: list('模块列表 modules', strict({
    code: code('模块编码'), name: text('模块名称'), description,
    permissions: list('权限列表 permissions', strict({ code: code('权限编码'), name: text('权限名称'), description }), 500),
  }), 100),
  roles: list('角色列表 roles', strict({
    code: text('角色编码', 64).regex(/^[a-z0-9][a-z0-9_-]*$/, '角色编码只能包含小写字母、数字、连字符和下划线，并以字母或数字开头'),
    name: text('角色名称'), description,
    permissions: list('角色的权限列表 permissions', z.string({ error: '权限编码格式不正确' }).trim(), 500),
  }), 100).default([]),
})

export type PermissionManifest = z.output<typeof manifestSchema>

const firstDuplicate = (values: string[]) => values.find((value, index) => values.indexOf(value) !== index)

export function parseManifest(raw: unknown): { manifest: PermissionManifest; error?: undefined } | { manifest?: undefined; error: string } {
  const parsed = manifestSchema.safeParse(raw)
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0]
    const at = path.map((key) => (typeof key === 'number' ? `[${key + 1}]` : `.${String(key)}`)).join('').replace(/^\./, '')
    return { error: `清单${at ? ` ${at} ` : ''}有误：${message}` }
  }
  const manifest = { ...parsed.data, roles: parsed.data.roles.map((role) => ({ ...role, permissions: [...new Set(role.permissions)] })) }
  const codes = manifest.modules.flatMap((module) => module.permissions.map((permission) => permission.code))
  if (codes.length > 500) return { error: '清单有误：权限总数不能超过 500 个' }
  if (manifest.roles.reduce((sum, role) => sum + role.permissions.length, 0) > 5000) return { error: '清单有误：角色包含的权限过多' }
  for (const [label, values] of [
    ['模块编码', manifest.modules.map((module) => module.code)],
    ['权限编码', codes],
    ['角色编码', manifest.roles.map((role) => role.code)],
    ['角色名称', manifest.roles.map((role) => role.name)],
  ] as const) {
    const duplicate = firstDuplicate(values)
    if (duplicate) return { error: `清单有误：${label} ${duplicate} 重复` }
  }
  const known = new Set(codes)
  for (const role of manifest.roles) {
    const missing = role.permissions.find((permission) => !known.has(permission))
    if (missing) return { error: `清单有误：角色 ${role.code} 使用了没有声明的权限 ${missing}` }
  }
  return { manifest }
}

/** 会失去或获得某个权限的范围。`everyone` 表示默认角色包含它，影响所有没有单独分配角色的人 */
type Impact = { roles: string[]; people: number; everyone: boolean }
type Renamed = { previousName?: string }

export type ManifestChange = { code: string; name: string } & (
  | { kind: 'module_added' }
  | ({ kind: 'module_updated' } & Renamed)
  | { kind: 'permission_added'; roles: string[] }
  | ({ kind: 'permission_updated' } & Renamed)
  | ({ kind: 'permission_disabled' | 'permission_restored' } & Impact)
  | { kind: 'role_added'; permissions: string[] }
  | ({ kind: 'role_updated'; added: string[]; removed: string[]; people: number; everyone: boolean } & Renamed)
)

/** 清单与后台的修改不一致，保持后台现状。`missing` 是清单建议、但角色里没有的权限 */
export type ManifestKept = { kind: 'module' | 'permission' | 'role'; code: string; name: string; reason: 'edited' | 'deleted'; missing?: string[] }

export type ManifestPlan = {
  changes: ManifestChange[]
  kept: ManifestKept[]
  /** 解决之前不能导入 */
  conflicts: { kind: 'role_name' | 'permission_code'; value: string }[]
  /** 清单没有提到的后台自建内容 */
  untouched: { permissions: number; roles: number }
  /** 与上次导入的清单完全相同，且没有要改的 */
  upToDate: boolean
  /** 应用时带回；期间清单或现状有变化就对不上 */
  fingerprint: string
}

const stateQueries = (applicationId: string): InStatement[] => [
  { sql: `SELECT "id","name","tenantId","code","permissionManifestJson" FROM "Application" WHERE "id" = ?`, args: [applicationId] },
  { sql: `SELECT "id","code","name","description" FROM "Feature" WHERE "applicationId" = ? ORDER BY "createdAt", "id"`, args: [applicationId] },
  {
    sql: `SELECT p."id", p."code", p."name", p."description", p."disabledAt", f."code" AS "module"
          FROM "Permission" p JOIN "Feature" f ON f."id" = p."featureId" WHERE f."applicationId" = ? ORDER BY p."createdAt", p."id"`,
    args: [applicationId],
  },
  { sql: `SELECT "id","code","name","description","isDefault" FROM "Role" WHERE "applicationId" = ? ORDER BY "createdAt", "id"`, args: [applicationId] },
  {
    sql: `SELECT rp."roleId", rp."permissionId" FROM "RolePermission" rp JOIN "Role" r ON r."id" = rp."roleId"
          WHERE r."applicationId" = ? ORDER BY rp."roleId", rp."permissionId"`,
    args: [applicationId],
  },
  {
    sql: `SELECT ur."roleId", ur."userId" FROM "UserRole" ur JOIN "Role" r ON r."id" = ur."roleId"
          WHERE r."applicationId" = ? AND ${activeGrant('ur')}`,
    args: [applicationId],
  },
]

type Details = { name: string; description: string | null; module?: string }

/** 三方对比：返回要写入的值，以及是否有后台改过、因此没有跟随清单的内容 */
function follow(current: Details, next: Details, base: Details | undefined) {
  const result = { ...current }
  let edited = false
  for (const key of Object.keys(next) as (keyof Details)[]) {
    if (current[key] === next[key]) continue
    if (base && current[key] === base[key]) Object.assign(result, { [key]: next[key] })
    else edited = true
  }
  const changed = (Object.keys(next) as (keyof Details)[]).some((key) => result[key] !== current[key])
  return { result, changed, edited, renamed: result.name === current.name ? {} : { previousName: current.name } }
}

const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((value) => b.has(value))
const byCode = <T extends { code: string }>(items: T[] = []) => new Map(items.map((item) => [item.code, item]))
const flatPermissions = (manifest: PermissionManifest | null) =>
  byCode(manifest?.modules.flatMap((module) => module.permissions.map((permission) => ({ ...permission, module: module.code }))))

/** 计算差异和对应的写入语句。预览和导入共用，保证看到的就是执行的。 */
function buildPlan(applicationId: string, manifest: PermissionManifest, state: ResultSet[], actorUserId: string) {
  const [applications, featureRows, permissionRows, roleRows, linkRows, holderRows] = state.map((result) => result.rows)
  const application = applications[0]
  if (!application) return null
  if (isConsoleApplication(application.code)) throw new RolePolicyError('forbidden_console_catalog')

  const baseJson = application.permissionManifestJson == null ? null : String(application.permissionManifestJson)
  const manifestJson = JSON.stringify(manifest)
  const base = baseJson === null ? null : (JSON.parse(baseJson) as PermissionManifest)
  const details = (row: ResultSet['rows'][number]) => ({
    id: String(row.id), code: String(row.code), name: String(row.name), description: row.description == null ? null : String(row.description) || null,
  })
  const modules = byCode(featureRows.map(details))
  const existing = permissionRows.map((row) => ({ ...details(row), module: String(row.module), disabled: row.disabledAt != null }))
  const permissions = byCode(existing)
  const codeOf = new Map(existing.map((permission) => [permission.id, permission.code]))
  const roles = roleRows.map((row) => ({
    ...details(row),
    isDefault: !!Number(row.isDefault),
    held: new Set(linkRows.filter((link) => link.roleId === row.id).flatMap((link) => codeOf.get(String(link.permissionId)) ?? [])),
    holders: holderRows.filter((holder) => holder.roleId === row.id).map((holder) => String(holder.userId)),
  }))

  const now = nowIso()
  const changes: ManifestChange[] = []
  const kept: ManifestKept[] = []
  const statements: InStatement[] = []
  const conflicts: ManifestPlan['conflicts'] = []
  const duplicate = firstDuplicate(existing.map((permission) => permission.code))
  if (duplicate) conflicts.push({ kind: 'permission_code', value: duplicate })

  const baseModules = byCode(base?.modules)
  const moduleIds = new Map([...modules].map(([key, module]) => [key, module.id]))
  for (const { code, name, description } of manifest.modules) {
    const current = modules.get(code)
    if (!current) {
      const id = newId()
      moduleIds.set(code, id)
      changes.push({ kind: 'module_added', code, name })
      statements.push({
        sql: `INSERT INTO "Feature" ("id","name","code","description","applicationId","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
        args: [id, name, code, description, applicationId, now, now],
      })
      continue
    }
    const { result, changed, edited, renamed } = follow({ name: current.name, description: current.description }, { name, description }, baseModules.get(code))
    if (edited) kept.push({ kind: 'module', code, name: current.name, reason: 'edited' })
    if (!changed) continue
    changes.push({ kind: 'module_updated', code, name: result.name, ...renamed })
    statements.push({
      sql: `UPDATE "Feature" SET "name" = ?, "description" = ?, "updatedAt" = ? WHERE "id" = ?`,
      args: [result.name, result.description, now, current.id],
    })
  }

  const declared = flatPermissions(manifest)
  const basePermissions = flatPermissions(base)
  const permissionIds = new Map(existing.map((permission) => [permission.code, permission.id]))
  const added: Extract<ManifestChange, { kind: 'permission_added' }>[] = []
  const restored = new Set<string>()
  const disabledBefore = new Set(existing.filter((permission) => permission.disabled).map((permission) => permission.code))
  const existingRoles = byCode(roles)
  const declaredRoles = byCode(manifest.roles)
  const baseRoles = byCode(base?.roles)
  /** 权限仍与上次清单一致的角色跟随新清单，在后台改过的不动 */
  const following = new Map(roles.flatMap((role) => {
    const next = declaredRoles.get(role.code)
    const last = baseRoles.get(role.code)
    const active = new Set([...role.held].filter((permission) => !disabledBefore.has(permission)))
    return next && last && same(active, new Set(last.permissions)) ? [[role.code, new Set(next.permissions)] as const] : []
  }))
  const impact = (code: string): Impact => {
    const using = roles.filter((role) => role.held.has(code) && (!restored.has(code) || following.get(role.code)?.has(code) !== false))
    return { roles: using.map((role) => role.name), people: new Set(using.flatMap((role) => role.holders)).size, everyone: using.some((role) => role.isDefault) }
  }
  for (const [code, { name, description, module }] of declared) {
    const current = permissions.get(code)
    if (!current) {
      const id = newId()
      permissionIds.set(code, id)
      const change = { kind: 'permission_added' as const, code, name, roles: [] }
      added.push(change)
      changes.push(change)
      statements.push({
        sql: `INSERT INTO "Permission" ("id","name","code","description","featureId","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
        args: [id, name, code, description, moduleIds.get(module)!, now, now],
      })
      continue
    }
    const before = { name: current.name, description: current.description, module: current.module }
    // 停用的权限重新声明时，名称等直接以清单为准
    const { result, changed, edited, renamed } = follow(before, { name, description, module }, current.disabled ? before : basePermissions.get(code))
    if (edited) kept.push({ kind: 'permission', code, name: current.name, reason: 'edited' })
    if (current.disabled) {
      restored.add(code)
      changes.push({ kind: 'permission_restored', code, name: result.name, ...impact(code) })
    } else if (changed) changes.push({ kind: 'permission_updated', code, name: result.name, ...renamed })
    if (current.disabled || changed) statements.push({
      sql: `UPDATE "Permission" SET "name" = ?, "description" = ?, "featureId" = ?, "disabledAt" = NULL, "updatedAt" = ? WHERE "id" = ?`,
      args: [result.name, result.description, moduleIds.get(result.module!)!, now, current.id],
    })
  }

  const disabling = existing.filter(({ code, disabled }) => !disabled && basePermissions.has(code) && !declared.has(code))
  for (const { id, code, name } of disabling) {
    changes.push({ kind: 'permission_disabled', code, name, ...impact(code) })
    statements.push({ sql: `UPDATE "Permission" SET "disabledAt" = ?, "updatedAt" = ? WHERE "id" = ?`, args: [now, now, id] })
  }
  const disabledAfter = new Set([...[...disabledBefore].filter((code) => !restored.has(code)), ...disabling.map((permission) => permission.code)])

  const logged = { applicationId, applicationName: String(application.name) }
  const log = (action: 'role_created' | 'role_updated', role: { id: string; name: string }, detail: RoleChangeDetail) =>
    roleChangeEntry({ tenantId: String(application.tenantId), action, actorUserId, role: { ...role, ...logged }, detail })
  const link = (roleId: string, code: string): InStatement => ({
    sql: `INSERT INTO "RolePermission" ("roleId","permissionId","createdAt") VALUES (?,?,?)`,
    args: [roleId, permissionIds.get(code)!, now],
  })
  const noteAdded = (codes: string[], roleName: string) => {
    for (const change of added) if (codes.includes(change.code)) change.roles.push(roleName)
  }
  const finalNames: string[] = []

  for (const declaredRole of manifest.roles) {
    const { code, name, description } = declaredRole
    if (existingRoles.has(code)) continue
    // 导入过、又在后台删掉的角色不再重建
    if (baseRoles.has(code)) {
      kept.push({ kind: 'role', code, name, reason: 'deleted' })
      continue
    }
    const id = newId()
    finalNames.push(name)
    noteAdded(declaredRole.permissions, name)
    changes.push({ kind: 'role_added', code, name, permissions: declaredRole.permissions })
    statements.push(
      {
        sql: `INSERT INTO "Role" ("id","name","code","description","tenantId","applicationId","isDefault","createdAt","updatedAt") VALUES (?,?,?,?,?,?,0,?,?)`,
        args: [id, name, code, description, String(application.tenantId), applicationId, now, now],
      },
      ...declaredRole.permissions.map((permission) => link(id, permission)),
      log('role_created', { id, name }, { added: declaredRole.permissions }),
    )
  }

  for (const role of roles) {
    const declaredRole = declaredRoles.get(role.code)
    const baseRole = baseRoles.get(role.code)
    let finalName = role.name
    const detail: RoleChangeDetail = {}
    if (declaredRole) {
      const next = { name: declaredRole.name, description: declaredRole.description }
      const { result, changed, edited, renamed } = follow({ name: role.name, description: role.description }, next, baseRole)
      const wanted = new Set(declaredRole.permissions)
      const follows = following.has(role.code)
      const grants = follows ? [...wanted].filter((permission) => !role.held.has(permission)) : []
      // 停用的权限留在角色里，重新声明时才能恢复
      const removals = follows ? [...role.held].filter((permission) => !wanted.has(permission) && !disabledAfter.has(permission)) : []
      const remaining = new Set([...role.held].filter((permission) => !disabledAfter.has(permission)))
      const differs = !follows && !same(remaining, wanted)
      if (edited || differs) {
        const missing = differs ? [...wanted].filter((permission) => !remaining.has(permission)) : []
        kept.push({ kind: 'role', code: role.code, name: role.name, reason: 'edited', ...(missing.length ? { missing } : {}) })
      }
      finalName = result.name
      noteAdded(grants, finalName)
      if (changed || grants.length || removals.length) {
        changes.push({
          kind: 'role_updated', code: role.code, name: finalName, ...renamed, added: grants, removed: removals,
          people: new Set(role.holders).size, everyone: role.isDefault,
        })
        statements.push(
          { sql: `UPDATE "Role" SET "name" = ?, "description" = ?, "updatedAt" = ? WHERE "id" = ?`, args: [result.name, result.description, now, role.id] },
          ...removals.map((permission) => ({
            sql: `DELETE FROM "RolePermission" WHERE "roleId" = ? AND "permissionId" = ?`, args: [role.id, permissionIds.get(permission)!],
          })),
          ...grants.map((permission) => link(role.id, permission)),
        )
        if (grants.length) detail.added = grants
        if (removals.length) detail.removed = removals
        Object.assign(detail, renamed)
      }
    }
    finalNames.push(finalName)
    const disabled = disabling.filter((permission) => role.held.has(permission.code)).map((permission) => permission.code)
    const enabled = [...restored].filter((permission) => role.held.has(permission) && !detail.removed?.includes(permission))
    if (disabled.length) detail.disabled = disabled
    if (enabled.length) detail.restored = enabled
    if (Object.keys(detail).length) statements.push(log('role_updated', { id: role.id, name: finalName }, detail))
  }
  const clash = firstDuplicate(finalNames)
  if (clash) conflicts.push({ kind: 'role_name', value: clash })

  statements.push({ sql: `UPDATE "Application" SET "permissionManifestJson" = ?, "updatedAt" = ? WHERE "id" = ?`, args: [manifestJson, now, applicationId] })

  const visible = {
    changes, kept, conflicts,
    untouched: {
      permissions: existing.filter(({ code, disabled }) => !disabled && !declared.has(code) && !basePermissions.has(code)).length,
      roles: roles.filter((role) => !declaredRoles.has(role.code)).length,
    },
    upToDate: changes.length === 0 && baseJson === manifestJson,
  }
  // 人数随时会变，不影响要执行的内容，不计入
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([manifestJson, baseJson, visible], (key, value) => (key === 'people' ? undefined : value)))
    .digest('hex')
  const plan: ManifestPlan = { ...visible, fingerprint }
  return { plan, statements, tenantId: String(application.tenantId) }
}

/** 应用不属于 `tenantId` 时返回 null。 */
export async function previewManifest(applicationId: string, tenantId: string, manifest: PermissionManifest, actor: RoleActor): Promise<ManifestPlan | null> {
  const built = buildPlan(applicationId, manifest, await getDb().batch(stateQueries(applicationId), 'read'), actor.userId)
  return built?.tenantId === tenantId ? built.plan : null
}

/** 在写事务内重新计算差异，与管理员看过的不一致时拒绝。 */
export async function applyManifest(applicationId: string, tenantId: string, manifest: PermissionManifest, fingerprint: string, actor: RoleActor): Promise<ManifestPlan | null> {
  return withWriteTx(async (tx) => {
    await assertMayImportManifest(tx, tenantId, actor)
    const built = buildPlan(applicationId, manifest, await tx.batch(stateQueries(applicationId)), actor.userId)
    if (built?.tenantId !== tenantId) return null
    if (built.plan.fingerprint !== fingerprint) throw new RolePolicyError('manifest_changed')
    if (built.plan.conflicts.length) throw new RolePolicyError('manifest_conflict')
    await tx.batch(built.statements)
    return built.plan
  })
}
