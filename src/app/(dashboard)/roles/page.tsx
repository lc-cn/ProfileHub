import { redirect } from 'next/navigation'

/** 角色已移到应用详情的“角色”标签，保留旧地址 */
export default function MovedToApplicationsPage() {
  redirect('/applications')
}
