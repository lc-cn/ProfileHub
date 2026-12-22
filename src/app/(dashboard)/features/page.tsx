import { redirect } from 'next/navigation'

/** 功能模块和权限已移到应用详情的“模块与权限”标签，保留旧地址 */
export default function MovedToApplicationsPage() {
  redirect('/applications')
}
