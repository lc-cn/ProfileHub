import { NewOrganizationView } from '@/components/organizations/new-organization-view'

/** 已登录即可访问：无租户时用于首次建组织；有租户时可再建新组织并自动切换上下文 */
export default function NewOrganizationPage() {
  return <NewOrganizationView />
}
