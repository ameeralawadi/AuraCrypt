import { NavItemData } from '@kaspersky/hexa-ui'
import { Grid, AppUpdate, Server, Bulb, Settings2, UserAccount, Desktop } from '@kaspersky/hexa-ui-icons/16'

export const beforeItems: NavItemData[] = []
export const favItems: Record<string, unknown>[] = []

export const navUserItems: NavItemData[] = [
  {
    iconClass: 'settings',
    icon: Settings2,
    state: 'settings',
    weight: 100,
    key: 'Settings',
    klId: 'navigation.settings',
    isRoot: true,
  },
  {
    iconClass: 'support',
    icon: UserAccount,
    state: 'support',
    weight: 200,
    key: 'Support',
    klId: 'navigation.support',
    isRoot: true,
  }
]

export const getNavItems = (activePage: string, setActivePage: (page: string) => void): Record<string, unknown>[] => [
  {
    state: 'dashboard',
    weight: 100,
    key: 'Dashboard',
    icon: Grid,
    klId: 'navigation.main.dashboard',
    isRoot: true,
    active: activePage === 'dashboard',
    onClick: () => setActivePage('dashboard')
  },
  {
    state: 'encrypted_vault',
    weight: 200,
    key: 'Vault',
    icon: Desktop,
    klId: 'navigation.main.encrypted_vault',
    isRoot: true,
    active: activePage === 'encrypted_vault',
    onClick: () => setActivePage('encrypted_vault')
  },
  {
    state: 'file_names',
    weight: 300,
    key: 'File Names',
    icon: AppUpdate,
    klId: 'navigation.main.file_names',
    isRoot: true,
    active: activePage === 'file_names',
    onClick: () => setActivePage('file_names')
  },
  {
    state: 'ai_assistant',
    weight: 400,
    key: 'AI Assistant',
    icon: Server,
    klId: 'navigation.main.ai_assistant',
    isRoot: true,
    active: activePage === 'ai_assistant',
    onClick: () => setActivePage('ai_assistant')
  },
  {
    state: 'settings',
    weight: 500,
    key: 'Settings',
    icon: Bulb,
    klId: 'navigation.main.settings',
    isRoot: true,
    active: activePage === 'settings',
    onClick: () => setActivePage('settings')
  }
]