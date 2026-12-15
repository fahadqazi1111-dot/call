'use client'

import { useEffect, useRef } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import { useApp, type AppTab, type AppOverlay } from '@/lib/callapp/store'

/**
 * URL Router — syncs the browser URL with the app's tab/overlay state.
 *
 * CHAT DEEP LINKS (critical fix): /chat/<peerId> used to only set
 * staffView='app' WITHOUT opening the conversation — so refreshing,
 * deep-linking or arriving from a notification dropped the user back on the
 * Home screen. Now the peerId is applied to the store (openChat), the
 * conversation loads, and back/forward correctly closes/switches chats.
 *
 * HISTORY: opening a conversation PUSHES a history entry (hardware back on
 * Android/iOS then closes the chat instead of exiting the app); tab and
 * overlay switches REPLACE.
 *
 * OFFLINE (native app): soft navigation is skipped entirely — Next.js would
 * try to fetch an RSC payload and fail. Store state still drives the UI and
 * the URL catches up with one replace when connectivity returns.
 */

const TAB_TO_PATH: Record<AppTab, string> = {
  chats: '/chats',
  calls: '/calls',
  rooms: '/rooms',
  live: '/live',
  contacts: '/contacts',
  profile: '/profile',
}

const PATH_TO_TAB: Record<string, AppTab> = {
  '/chats': 'chats',
  '/calls': 'calls',
  '/rooms': 'rooms',
  '/live': 'live',
  '/contacts': 'contacts',
  '/profile': 'profile',
}

const OVERLAY_TO_PATH: Partial<Record<Exclude<AppOverlay, null>, string>> = {
  wallet: '/wallet',
  'coin-store': '/coins',
  ai: '/ai',
  admin: '/admin',
  notifications: '/notifications',
  ads: '/ads',
  'story-composer': '/stories/new',
}

const PATH_TO_OVERLAY: Record<string, AppOverlay> = {
  '/wallet': 'wallet',
  '/coins': 'coin-store',
  '/ai': 'ai',
  '/admin': 'admin',
  '/notifications': 'notifications',
  '/ads': 'ads',
  '/stories/new': 'story-composer',
}

interface UrlStateApi {
  setTab: (t: AppTab) => void
  setOverlay: (o: AppOverlay) => void
  setStaffView: (v: 'console' | 'app') => void
  openChat: (peerId: string) => void
  setOpenPeerId: (peerId: string | null) => void
}

/** Force-apply the URL to state (initial load + browser back/forward). */
function applyUrlToState(path: string, api: UrlStateApi) {
  const { setTab, setOverlay, setStaffView, openChat, setOpenPeerId } = api
  // Overlay path? (wallet, coins, ai, admin, notifications, etc.)
  if (PATH_TO_OVERLAY[path]) {
    // CRITICAL: if the URL is /wallet, /coins, etc., we must force staffView='app'
    // so the admin console does NOT render on top. Only /admin keeps staffView='console'.
    if (path !== '/admin') {
      setStaffView('app')
    }
    setOverlay(PATH_TO_OVERLAY[path])
    setOpenPeerId(null)
    return
  }
  // Chat detail path → open that conversation (deep link / refresh / back-forward)
  const chatMatch = path.match(/^\/chat\/(.+)$/)
  if (chatMatch) {
    setStaffView('app') // (also clears openPeerId — set again right after)
    setOverlay(null)
    let peerId = chatMatch[1]
    try {
      peerId = decodeURIComponent(peerId)
    } catch {}
    if (peerId) openChat(peerId)
    return
  }
  // Tab path? (chats, calls, rooms, live, contacts, profile)
  if (PATH_TO_TAB[path]) {
    setStaffView('app')
    setTab(PATH_TO_TAB[path])
    setOverlay(null)
    return
  }
  // Home or /login — default state (let loginSuccess decide staffView)
  if (path === '/' || path === '/login') {
    setTab('chats')
    setOverlay(null)
    setOpenPeerId(null)
  }
}

export function useUrlRouter() {
  const router = useRouter()
  const pathname = usePathname()
  const tab = useApp((s) => s.tab)
  const overlay = useApp((s) => s.overlay)
  const phase = useApp((s) => s.phase)
  const offline = useApp((s) => s.offline)
  const setTab = useApp((s) => s.setTab)
  const setOverlay = useApp((s) => s.setOverlay)
  const setStaffView = useApp((s) => s.setStaffView)
  const setOpenPeerId = useApp((s) => s.setOpenPeerId)
  const openPeerId = useApp((s) => s.openPeerId)
  const openChat = useApp((s) => s.openChat)

  const initializedRef = useRef(false)
  const lastPushedPathRef = useRef<string | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (phase !== 'main') return

    const currentPath = window.location.pathname

    // PHASE 1: INITIAL LOAD — URL → State
    if (!initializedRef.current) {
      initializedRef.current = true
      if (currentPath !== '/' && currentPath !== '/login') {
        applyUrlToState(currentPath, { setTab, setOverlay, setStaffView, openChat, setOpenPeerId })
      }
      const statePath = overlay ? (OVERLAY_TO_PATH[overlay] || TAB_TO_PATH[tab]) : openPeerId ? `/chat/${openPeerId}` : (TAB_TO_PATH[tab] || '/chats')
      lastPushedPathRef.current = statePath
      return
    }

    // OFFLINE (native app): no soft navigation — the RSC fetch would fail.
    // Remember where we WOULD go and sync once when reconnected.
    if (offline) {
      const statePath = overlay ? (OVERLAY_TO_PATH[overlay] || TAB_TO_PATH[tab]) : openPeerId ? `/chat/${openPeerId}` : (TAB_TO_PATH[tab] || '/chats')
      lastPushedPathRef.current = statePath
      return
    }

    // PHASE 2: SUBSEQUENT — State → URL
    let statePath: string
    if (overlay) {
      statePath = OVERLAY_TO_PATH[overlay] || TAB_TO_PATH[tab]
    } else if (openPeerId) {
      statePath = `/chat/${openPeerId}`
    } else {
      statePath = TAB_TO_PATH[tab] || '/chats'
    }

    if (statePath !== currentPath && statePath !== lastPushedPathRef.current) {
      // Opening a conversation PUSHES a history entry so the hardware back
      // button closes the chat (native-app feel) instead of leaving the app.
      const wasChat = (lastPushedPathRef.current || '').startsWith('/chat/')
      const isChat = statePath.startsWith('/chat/')
      lastPushedPathRef.current = statePath
      if (isChat && !wasChat) {
        router.push(statePath, { scroll: false })
      } else {
        router.replace(statePath, { scroll: false })
      }
    }
  }, [tab, overlay, phase, openPeerId, offline, router, setTab, setOverlay, setStaffView, setOpenPeerId, openChat])

  // Back/forward button: URL → State
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (phase !== 'main') return
    if (!initializedRef.current) return

    const currentPath = window.location.pathname
    if (currentPath === lastPushedPathRef.current) return

    applyUrlToState(currentPath, { setTab, setOverlay, setStaffView, openChat, setOpenPeerId })
    lastPushedPathRef.current = currentPath
  }, [pathname, phase, setTab, setOverlay, setStaffView, openChat, setOpenPeerId])
}
