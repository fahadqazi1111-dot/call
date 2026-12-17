'use client'

import { MessageCircle, Phone, Users, User, Radio, Clapperboard } from 'lucide-react'
import { motion } from 'framer-motion'
import { useApp, type AppTab } from '@/lib/callapp/store'

const TABS: { key: AppTab; label: string; Icon: typeof MessageCircle }[] = [
  { key: 'chats', label: 'Chats', Icon: MessageCircle },
  { key: 'calls', label: 'Calls', Icon: Phone },
  { key: 'rooms', label: 'Rooms', Icon: Radio },
  { key: 'live', label: 'Live', Icon: Clapperboard },
  { key: 'contacts', label: 'Contacts', Icon: Users },
  { key: 'profile', label: 'Me', Icon: User },
]

export function TabBar() {
  const tab = useApp((s) => s.tab)
  const setTab = useApp((s) => s.setTab)
  const unreadTotal = useApp((s) => s.chats.reduce((n, c) => n + c.unread, 0))

  return (
    <nav
      className="relative z-30 flex w-full flex-none items-start justify-around border-t border-cline bg-white/90 pb-[max(env(safe-area-inset-bottom),10px)] pt-1 shadow-[0_-1px_0_rgba(14,23,38,0.02)] backdrop-blur-xl"
      aria-label="Main navigation"
    >
      {TABS.map(({ key, label, Icon }) => {
        const active = tab === key
        return (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`relative flex min-h-[52px] w-1/6 flex-col items-center justify-start gap-[3px] px-1 pb-1.5 pt-2 text-[10px] font-semibold transition-colors ${
              active ? 'text-cbrand' : 'text-[#7A8499]'
            }`}
            aria-current={active ? 'page' : undefined}
          >
            <span className={`relative transition-transform duration-150 active:scale-95 ${active ? 'scale-[1.06]' : 'scale-100'}`}>
              <Icon size={22} strokeWidth={active ? 2.3 : 1.8} />
              {key === 'chats' && unreadTotal > 0 && (
                <span className="absolute -right-2.5 -top-2 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-cbrand px-1 text-[10px] font-bold text-white shadow-[0_3px_8px_rgba(47,91,234,0.4)] ring-[2.5px] ring-white">
                  {unreadTotal > 99 ? '99+' : unreadTotal}
                </span>
              )}
            </span>
            {label}
            {/* active indicator — slides between tabs */}
            {active && (
              <motion.span
                layoutId="tab-indicator"
                className="absolute bottom-[7px] left-[calc(50%-12px)] h-[3px] w-6 rounded-full bg-cbrand"
                transition={{ type: 'spring', stiffness: 500, damping: 38 }}
              />
            )}
          </button>
        )
      })}
    </nav>
  )
}
