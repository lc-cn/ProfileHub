import { MembersPage } from '@/components/members/members-page'
import { featureInvitesEnabled } from '@/lib/wave3-env'

export default function UsersPage() {
  return <MembersPage invites={featureInvitesEnabled()} />
}
