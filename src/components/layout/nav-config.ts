import {
  AppWindow,
  Building2,
  CircleUser,
  Key,
  Landmark,
  Layers,
  LayoutDashboard,
  Mail,
  ScrollText,
  Settings,
  Shield,
  Users,
  type LucideIcon,
} from 'lucide-react'

/** 分区色，取值见 src/app/tokens.css */
export type Tone = 'jade' | 'aqua' | 'amber' | 'coral' | 'rose' | 'moss'

type Section = { icon: LucideIcon; tone: Tone }

const sections: Record<string, Section> = {
  '/': { icon: LayoutDashboard, tone: 'jade' },
  '/organizations': { icon: Landmark, tone: 'jade' },
  '/users': { icon: Users, tone: 'jade' },
  '/invitations': { icon: Mail, tone: 'jade' },
  '/applications': { icon: AppWindow, tone: 'aqua' },
  '/features': { icon: Layers, tone: 'aqua' },
  '/permissions': { icon: Key, tone: 'amber' },
  '/roles': { icon: Shield, tone: 'amber' },
  '/role-changes': { icon: ScrollText, tone: 'amber' },
  '/profile': { icon: CircleUser, tone: 'rose' },
  '/platform': { icon: Building2, tone: 'moss' },
  '/system-config': { icon: Settings, tone: 'moss' },
}

/** 按路径第一段找到所属分区；未登记的页面用首页的分区 */
export function sectionForPath(pathname: string): Section {
  return sections[`/${pathname.split('/')[1] ?? ''}`] ?? sections['/']
}
