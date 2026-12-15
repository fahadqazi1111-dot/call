'use client'

import { create } from 'zustand'
import { toast } from 'sonner'
import { api, ApiError, isNetworkError, setToken as persistToken } from './api'
import { socketClient } from './socket'
import { callManager } from './callManager'
import { roomManager } from './roomManager'
import { liveManager, battleManager } from './liveManager'
import { conferenceManager } from './conferenceManager'
import type { ConferenceSnapshot, ConfInviteUser } from './conferenceTypes'
import { soundKit } from './sound'
import { isNativeApp } from './native'
import {
  cacheChats,
  cacheConversation,
  cacheContacts,
  cacheMe,
  enqueueOutbox,
  getCachedChats,
  getCachedContacts,
  getCachedConversation,
  getCachedMe,
  getOutbox,
  removeFromOutbox,
  wipeOfflineCache,
  type OutboxItem,
} from './offline'
import type {
  AppNotification,
  BankAccountItem,
  CallRecord,
  CallState,
  ChatSummary,
  CoinLedgerItem,
  CoinSettings,
  CoinWalletSnapshot,
  ContactItem,
  GiftReceivedItem,
  LedgerEntryItem,
  Me,
  Message,
  WalletInfo,
  WithdrawalItem,
} from './types'

export type AppPhase = 'splash' | 'boot' | 'onboarding' | 'auth' | 'main'
export type AppTab = 'chats' | 'calls' | 'rooms' | 'live' | 'contacts' | 'profile'
export type AppOverlay = 'ai' | 'admin' | 'notifications' | 'wallet' | 'ads' | 'story-composer' | 'coin-store' | null
/** Staff members land in the console; they can switch to the normal user app. */
export type StaffView = 'console' | 'app'

const SESSION_KEY = 'call.session.v1'

interface SessionPersist {
  token: string
  user: Me
}

/* ================= native-app offline outbox ================= */

/** Local shape of a queued (offline) message bubble. */
function pendingMessageOf(item: OutboxItem): Message {
  return {
    id: item.tempId,
    type: item.type,
    content: item.type === 'text' ? item.content : '',
    duration: item.durationSec ?? null,
    createdAt: new Date(item.createdAt).toISOString(),
    deliveredAt: null,
    readAt: null,
    deletedAt: null,
    forwarded: false,
    mine: true,
    pending: true,
  }
}

/** Mirror a queued bubble into the chat list preview (clock icon). */
function previewWithQueued(chats: ChatSummary[], peerId: string, msg: Message): ChatSummary[] {
  const idx = chats.findIndex((c) => c.peer.id === peerId)
  if (idx < 0) return chats
  const c = chats[idx]
  const updated: ChatSummary = {
    ...c,
    lastMessage: {
      id: msg.id,
      type: msg.type,
      content: msg.content,
      duration: msg.duration ?? null,
      createdAt: msg.createdAt,
      mine: true,
      senderName: '',
      pending: true,
    },
    lastActivity: msg.createdAt,
  }
  const arr = [...chats]
  arr.splice(idx, 1)
  return [updated, ...arr]
}

/** Queue a message composed while offline — never pretends it was sent. */
async function queueOutgoingMessage(
  peerId: string,
  item: Omit<OutboxItem, 'tempId' | 'createdAt' | 'tries' | 'peerName' | 'peerId'>
) {
  const st = useApp.getState()
  const tempId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const peerName =
    st.chats.find((c) => c.peer.id === peerId)?.peer.name ?? st.peersById[peerId]?.name ?? 'Chat'
  const full: OutboxItem = { ...item, peerId, tempId, peerName, createdAt: Date.now(), tries: 0 }
  await enqueueOutbox(full)
  const msg = pendingMessageOf(full)
  const nextChats = previewWithQueued(useApp.getState().chats, peerId, msg)
  useApp.setState((s) => ({
    messages: { ...s.messages, [peerId]: [...(s.messages[peerId] ?? []), msg] },
    chats: nextChats,
  }))
  // persist both (native offline cache) so the pending bubble + list preview
  // survive an app restart while offline
  void cacheChats(nextChats)
  // keep the pending bubble across app restarts
  void cacheConversation(
    peerId,
    useApp.getState().peersById[peerId] ??
      st.chats.find((c) => c.peer.id === peerId)?.peer ?? {
        id: peerId,
        name: peerName,
        username: '',
        phone: '',
        about: '',
        avatarKey: 0,
        avatarUrl: null,
        lastSeen: null,
      },
    useApp.getState().messages[peerId] ?? []
  )
}

/** Re-attach queued (clock) bubbles after a restart — native app only. */
async function hydrateOutboxBubbles(): Promise<void> {
  if (!isNativeApp()) return
  const items = await getOutbox()
  if (!items.length) return
  useApp.setState((s) => {
    const messages = { ...s.messages }
    for (const item of items) {
      messages[item.peerId] = [...(messages[item.peerId] ?? []), pendingMessageOf(item)]
    }
    return { messages }
  })
}

/* flush mutex — the "back online" moment can fire several listeners at once
 * (window.online + Capacitor Network + resume probe). Without this guard,
 * two concurrent flushes both read the same queue and DOUBLE-SEND. */
let outboxFlushRunning = false
let outboxFlushQueued = false

function loadSession(): SessionPersist | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const s = JSON.parse(raw) as SessionPersist
    return s.token && s.user?.id ? s : null
  } catch {
    return null
  }
}

function saveSession(s: SessionPersist | null) {
  if (typeof window === 'undefined') return
  if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s))
  else localStorage.removeItem(SESSION_KEY)
}

function notifyDesktop(title: string, body: string) {
  if (typeof document === 'undefined') return
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, { body })
    } catch {}
  }
}

interface AppState {
  phase: AppPhase
  /** admin-controlled splash toggle (cached locally, refreshed at boot) */
  splashEnabled: boolean
  me: Me | null
  token: string | null
  tab: AppTab
  overlay: AppOverlay
  staffView: StaffView
  openPeerId: string | null
  chats: ChatSummary[]
  messages: Record<string, Message[]>
  contacts: ContactItem[]
  calls: CallRecord[]
  online: Record<string, boolean>
  typing: Record<string, boolean>
  call: CallState | null
  /** multi-party conference (mirrors conferenceManager state) */
  conference: ConferenceSnapshot
  booted: boolean
  chatsLoaded: boolean
  /** peer profiles resolved from opened conversations / messages loads —
   *  lets a chat screen open even before (or without) the chats list */
  peersById: Record<string, Me>
  /** native app: connection state from the net monitor (false on the website) */
  offline: boolean
  /** user dismissed the offline banner for THIS outage */
  offlineBannerDismissed: boolean

  wallet: WalletInfo | null
  walletCurrency: string
  walletLedger: LedgerEntryItem[]
  walletGifts: GiftReceivedItem[]
  withdrawals: WithdrawalItem[]
  bankAccounts: BankAccountItem[]
  notifications: AppNotification[]
  unreadNotifs: number
  /** userIds I blocked (safety) — refreshed by loadBlockedIds */
  blockedIds: Record<string, boolean>

  /* coin system — virtual currency for sending gifts (parallel to USD wallet) */
  coinWallet: CoinWalletSnapshot | null
  coinLedger: CoinLedgerItem[]
  coinSettings: CoinSettings | null

  setPhase: (p: AppPhase) => void
  setTab: (t: AppTab) => void
  setOverlay: (o: AppOverlay) => void
  setStaffView: (v: StaffView) => void
  /** plain URL-driven setter (no side effects) — used by the URL router */
  setOpenPeerId: (peerId: string | null) => void
  setOffline: (offline: boolean) => void
  dismissOfflineBanner: () => void
  bootstrap: () => Promise<void>
  loginSuccess: (token: string, user: Me) => void
  updateMe: (patch: {
    name?: string
    about?: string
    avatarUrl?: string | null
    username?: string
    allowNonContacts?: boolean
    privacyLastSeen?: 'everyone' | 'contacts' | 'nobody'
    privacyProfilePic?: 'everyone' | 'contacts' | 'nobody'
    privacyAbout?: 'everyone' | 'contacts' | 'nobody'
    privacyGroups?: 'everyone' | 'contacts' | 'nobody'
    hidePhoneNumber?: boolean
  }) => Promise<void>
  updateAvatar: (blob: Blob, mime: string) => Promise<void>
  markPasswordSet: () => void
  /** Replace the signed-in user's phone after the CURRENT phone has been
   *  verified (currentCode) AND the NEW phone has been verified (code).
   *  Updates `me` in-memory and in the persisted session. */
  changePhone: (currentCode: string, newPhone: string, code: string, clientKey: string) => Promise<void>
  /** Replace the signed-in user's email after the CURRENT email has been
   *  verified (currentCode) AND the NEW email has been verified (code).
   *  Phone-only accounts (no current email) pass an empty currentCode.
   *  Updates `me` in-memory and in the persisted session. */
  changeEmail: (currentCode: string, newEmail: string, code: string, clientKey: string) => Promise<void>
  logout: () => void
  /** Permanently delete the authenticated user's account + all personal data.
   *  App Store / Play Store compliance. Requires `confirm: true` and, when the
   *  user has a password set, the correct password. On success, clears all
   *  local state and bounces back to the auth screen. */
  deleteAccount: (password: string | null) => Promise<void>

  loadChats: () => Promise<void>
  openChat: (peerId: string | null) => void
  closeChat: () => void
  loadMessages: (peerId: string) => Promise<boolean>
  sendText: (peerId: string, text: string, opts?: { disappearing?: 'off' | '24h' | 'once' }) => Promise<void>
  sendVoice: (peerId: string, blob: Blob, durationSec: number, effect?: string, opts?: { disappearing?: 'off' | '24h' | 'once' }) => Promise<void>
  /** photo / video message — blob already cropped/trimmed by the MediaComposer */
  sendMedia: (peerId: string, kind: 'image' | 'video', blob: Blob, durationSec?: number, opts?: { disappearing?: 'off' | '24h' | 'once' }) => Promise<void>
  /** native app: sync the offline outbox (queued messages) with the server */
  flushOutbox: () => Promise<void>
  markReadIfOpen: (peerId: string) => Promise<void>
  handleIncomingMessage: (fromId: string | null, message: Message) => Promise<void>
  /** unsend (everyone) or delete-for-me; relays `msg:deleted` for everyone-scope */
  deleteMessages: (peerId: string, ids: string[], scope: 'everyone' | 'me') => Promise<void>
  /** forward selected messages to one or more peers (Messenger-style) */
  forwardMessages: (toPeerIds: string[], msgs: Message[]) => Promise<void>

  loadContacts: () => Promise<void>
  addContact: (name: string, phone: string) => Promise<boolean>
  /** add a registered CALL user by @username (or userId); resolves their phone/name on the server. */
  addContactByUsername: (username: string) => Promise<boolean>
  syncDeviceContacts: (list: { name: string; phone: string }[]) => Promise<{ saved: number; matched: number } | null>
  deleteContact: (id: string) => Promise<void>

  loadCalls: () => Promise<void>
  startCall: (peer: { id: string; name: string; avatarKey: number }, type: 'voice' | 'video') => void
  acceptCall: () => void
  declineCall: () => void
  hangup: () => void

  /* conferences */
  startConference: (type: 'voice' | 'video') => Promise<void>
  conferenceInvite: (users: ConfInviteUser[]) => void
  confirmConferenceComposer: (users: ConfInviteUser[]) => Promise<void>
  acceptConferenceInvite: () => Promise<void>
  declineConferenceInvite: () => void
  conferenceToggleMute: () => void
  conferenceToggleCamera: () => Promise<void>
  conferenceLeave: () => void
  conferenceEnd: () => void
  openConferenceComposer: (type: 'voice' | 'video') => void
  closeConferenceComposer: () => void
  upgradeCallToConference: () => Promise<void>

  loadWallet: () => Promise<void>
  withdraw: (amount: number, bankAccountId: string) => Promise<{ id: string; amount: number; status: string } | null>

  /** Buy coins — either a pre-defined pack or a custom USD amount.
   *  Returns a Stripe checkoutUrl (redirect) or a sandbox paymentId
   *  (caller shows the PaymentModal). Returns null on failure. */
  buyCoins: (packId: string | null, amountUsd: number) => Promise<{
    paymentId: string
    checkoutUrl?: string
    coins: number
    amountUsd: number
    provider: string
    isTest: boolean
  } | null>
  /** Convert USD wallet earnings into coins at a bonus rate. Refreshes both
   *  wallets and returns the number of coins credited (null on failure). */
  convertUsdToCoins: (amountUsd: number) => Promise<number | null>
  /** Send a gift by spending coins. Returns the new coin balance (null on
   *  failure). Mirrors the existing giftSendWallet flow but debits coins. */
  sendGiftWithCoins: (args: {
    giftId: string
    toUserId: string
    context: 'room' | 'live' | 'battle'
    roomId?: string
    liveId?: string
    battleId?: string
    battleSide?: number
  }) => Promise<{ sendId: string; coins: number } | null>

  loadNotifications: () => Promise<void>
  markNotifs: (payload: { ids?: string[]; all?: boolean }) => Promise<void>
  pushNotification: (n: AppNotification) => void

  loadBlockedIds: () => Promise<void>
}

export const useApp = create<AppState>((set, get) => ({
  phase: 'splash',
  /** admin splash toggle — server renders `true`; the local cache is read
   * POST-hydration by SplashScreen so the first client render always matches */
  splashEnabled: true,
  me: null,
  token: null,
  tab: 'chats',
  overlay: null,
  staffView: 'app',
  openPeerId: null,
  chats: [],
  messages: {},
  contacts: [],
  calls: [],
  online: {},
  typing: {},
  call: null,
  conference: conferenceManager.snapshot(),
  booted: false,
  chatsLoaded: false,
  peersById: {},
  offline: false,
  offlineBannerDismissed: false,

  wallet: null,
  walletCurrency: 'USD',
  walletLedger: [],
  walletGifts: [],
  withdrawals: [],
  bankAccounts: [],
  notifications: [],
  unreadNotifs: 0,
  blockedIds: {},

  coinWallet: null,
  coinLedger: [],
  coinSettings: null,

  setPhase: (p) => set({ phase: p }),
  setTab: (t) => set({ tab: t }),
  setOverlay: (o) => set({ overlay: o }),
  setStaffView: (v) => set({ staffView: v, openPeerId: null }),
  setOpenPeerId: (peerId) => set({ openPeerId: peerId }),
  setOffline: (offline) => {
    set((s) => ({ offline, ...(offline && !s.offline ? { offlineBannerDismissed: false } : {}) }))
    if (!offline) {
      const st = get()
      if (st.me) {
        // back online — refresh data and sync the outbox
        void st.loadChats()
        void st.loadContacts()
        if (st.openPeerId) {
          void st.loadMessages(st.openPeerId).then(() => {
            const now = useApp.getState()
            if (now.openPeerId) void now.markReadIfOpen(now.openPeerId)
          })
        }
        void st.flushOutbox()
      }
    }
  },
  dismissOfflineBanner: () => set({ offlineBannerDismissed: true }),

  bootstrap: async () => {
    // splash setting — cached locally, refreshed from the admin config
    try {
      const cfg = await api.appConfig()
      try {
        window.localStorage.setItem('call.splash', cfg.splashEnabled ? '1' : '0')
      } catch {}
      set({ splashEnabled: cfg.splashEnabled })
    } catch {}
    const s = loadSession()
    if (!s) {
      set({ phase: 'onboarding', booted: true })
      return
    }
    try {
      persistToken(s.token)
      const { user } = await api.me()
      const staff = user.role === 'admin' || user.role === 'team'
      // Same URL-aware staffView logic as loginSuccess (see comment there)
      const currentPath = typeof window !== 'undefined' ? window.location.pathname : '/'
      const nonConsolePaths = ['/wallet', '/coins', '/ai', '/notifications', '/ads', '/stories/new', '/chats', '/calls', '/rooms', '/live', '/contacts', '/profile']
      const isNonConsolePath = nonConsolePaths.some(p => currentPath === p || currentPath.startsWith(p + '/') || currentPath.startsWith('/chat/'))
      const shouldGoConsole = staff && !isNonConsolePath && (currentPath === '/' || currentPath === '/admin' || currentPath === '')
      set({
        token: s.token,
        me: user,
        phase: 'main',
        booted: true,
        staffView: shouldGoConsole ? 'console' : 'app',
      })
      void cacheMe(user)
      void hydrateOutboxBubbles()
      void get().loadWallet()
      socketClient.connect(user.id, user.name)
      callManager.setMe({ id: user.id, name: user.name })
      conferenceManager.setMe({ id: user.id, name: user.name, avatarKey: user.avatarKey, avatarUrl: user.avatarUrl })
      void get().loadChats()
      void get().loadContacts()
      void get().loadCalls()
      void get().loadNotifications()
      void get().loadBlockedIds()
      void get().flushOutbox()
      if ('Notification' in window && Notification.permission === 'default') {
        void Notification.requestPermission()
      }
    } catch (e) {
      /* OFFLINE SESSION PRESERVATION (native app):
       * The network is unavailable (or the server is unreachable) but the
       * user HAS a saved session. Never bounce them to the login screen —
       * hydrate the offline cache and enter the app in offline mode, exactly
       * like WhatsApp. A truly dead token (401) still logs out cleanly. */
      if (isNativeApp() && !(e instanceof ApiError)) {
        const cachedMe = await getCachedMe()
        if (cachedMe) {
          persistToken(s.token)
          const cachedChats = await getCachedChats()
          const cachedContacts = await getCachedContacts()
          set({
            token: s.token,
            me: cachedMe,
            phase: 'main',
            booted: true,
            staffView: 'app',
            chats: cachedChats,
            chatsLoaded: true,
            contacts: cachedContacts,
            offline: true,
          })
          void hydrateOutboxBubbles()
          return
        }
      }
      persistToken(null)
      saveSession(null)
      set({ phase: 'onboarding', booted: true })
    }
  },

  loginSuccess: (token, user) => {
    persistToken(token)
    saveSession({ token, user })
    void cacheMe(user)
    const staff = user.role === 'admin' || user.role === 'team'
    // CRITICAL: check the URL BEFORE setting staffView. If the user refreshed
    // on /wallet, /coins, /chats, etc., we must NOT force the admin console
    // (staffView='console') — that would override the URL and send them back
    // to admin. Only go to console if the URL is /admin or / (home).
    const currentPath = typeof window !== 'undefined' ? window.location.pathname : '/'
    const nonConsolePaths = ['/wallet', '/coins', '/ai', '/notifications', '/ads', '/stories/new', '/chats', '/calls', '/rooms', '/live', '/contacts', '/profile']
    const isNonConsolePath = nonConsolePaths.some(p => currentPath === p || currentPath.startsWith(p + '/') || currentPath.startsWith('/chat/'))
    const shouldGoConsole = staff && !isNonConsolePath && (currentPath === '/' || currentPath === '/admin' || currentPath === '')
    set({ token, me: user, phase: 'main', staffView: shouldGoConsole ? 'console' : 'app' })
    void hydrateOutboxBubbles()
    socketClient.connect(user.id, user.name)
    callManager.setMe({ id: user.id, name: user.name })
    conferenceManager.setMe({ id: user.id, name: user.name, avatarKey: user.avatarKey, avatarUrl: user.avatarUrl })
    void get().loadChats()
    void get().loadContacts()
    void get().loadCalls()
    void get().loadWallet()
    void get().loadNotifications()
    void get().loadBlockedIds()
    if ('Notification' in window && Notification.permission === 'default') {
      void Notification.requestPermission()
    }
  },

  updateMe: async (patch) => {
    const { user } = await api.updateMe(patch)
    set({ me: user })
    const s = loadSession()
    if (s) saveSession({ ...s, user })
  },

  updateAvatar: async (blob, mime) => {
    const up = await api.uploadAvatar(blob, mime)
    const { user } = await api.updateMe({ avatarUrl: `/api/media/${up.id}` })
    set({ me: user })
    const s = loadSession()
    if (s) saveSession({ ...s, user })
    // refresh chats so peers that mirror my profile pick up the new photo
    void get().loadChats()
  },

  /** after a successful password change/set, reflect hasPassword locally + in the stored session */
  markPasswordSet: () => {
    set((s) => (s.me ? { me: { ...s.me, hasPassword: true } } : s))
    const sess = loadSession()
    if (sess && sess.user) saveSession({ ...sess, user: { ...sess.user, hasPassword: true } })
  },

  changePhone: async (currentCode, newPhone, code, clientKey) => {
    const { user } = await api.changePhone({ currentCode, newPhone, code, clientKey })
    set({ me: user })
    const s = loadSession()
    if (s) saveSession({ ...s, user })
    // phone is used by chat peer-mirrors + contacts; refresh so the new
    // number is reflected everywhere.
    void get().loadChats()
    void get().loadContacts()
  },

  changeEmail: async (currentCode, newEmail, code, clientKey) => {
    const { user } = await api.changeEmail({ currentCode, newEmail, code, clientKey })
    set({ me: user })
    const s = loadSession()
    if (s) saveSession({ ...s, user })
  },

  logout: () => {
    if (get().call) callManager.hangup()
    conferenceManager.leave()
    void roomManager.leave(true)
    void liveManager.leave(true)
    callManager.setMe(null)
    conferenceManager.setMe(null)
    socketClient.disconnectAll()
    persistToken(null)
    saveSession(null)
    void wipeOfflineCache()
    set({
      phase: 'auth',
      me: null,
      token: null,
      chats: [],
      messages: {},
      contacts: [],
      calls: [],
      openPeerId: null,
      chatsLoaded: false,
      peersById: {},
      offline: false,
      offlineBannerDismissed: false,
      wallet: null,
      walletCurrency: 'USD',
      walletLedger: [],
      walletGifts: [],
      withdrawals: [],
      bankAccounts: [],
      notifications: [],
      unreadNotifs: 0,
      blockedIds: {},
      overlay: null,
      staffView: 'app',
      coinWallet: null,
      coinLedger: [],
      coinSettings: null,
    })
  },

  deleteAccount: async (password) => {
    // Call the server first — if it fails, we keep the user logged in so they
    // can retry. Only when the server confirms deletion do we wipe local state.
    await api.deleteAccount({ password: password ?? undefined, confirm: true })
    // Mirror logout(): tear down every manager + clear state, then go to auth.
    if (get().call) callManager.hangup()
    conferenceManager.leave()
    void roomManager.leave(true)
    void liveManager.leave(true)
    callManager.setMe(null)
    conferenceManager.setMe(null)
    socketClient.disconnectAll()
    persistToken(null)
    saveSession(null)
    void wipeOfflineCache()
    set({
      phase: 'auth',
      me: null,
      token: null,
      chats: [],
      messages: {},
      contacts: [],
      calls: [],
      openPeerId: null,
      chatsLoaded: false,
      peersById: {},
      offline: false,
      offlineBannerDismissed: false,
      wallet: null,
      walletCurrency: 'USD',
      walletLedger: [],
      walletGifts: [],
      withdrawals: [],
      bankAccounts: [],
      notifications: [],
      unreadNotifs: 0,
      blockedIds: {},
      overlay: null,
      staffView: 'app',
      coinWallet: null,
      coinLedger: [],
      coinSettings: null,
    })
    // Hard redirect to "/" so the whole app remounts on the login screen — no
    // stale socket listeners, no cached query data, no chance of the deleted
    // session being re-hydrated from a tab that was open elsewhere.
    if (typeof window !== 'undefined') {
      window.location.href = '/'
    }
  },

  loadChats: async () => {
    try {
      const { chats } = await api.chats()
      set({ chats, chatsLoaded: true })
      void cacheChats(chats)
    } catch {
      // offline / server unreachable — surface the cached copy so the home
      // screen renders instead of loading forever (native app benefit).
      if (!get().chatsLoaded) {
        const cached = await getCachedChats()
        if (cached.length) set({ chats: cached, chatsLoaded: true })
      }
    }
  },

  loadBlockedIds: async () => {
    try {
      const { blocked } = await api.safetyList()
      const map: Record<string, boolean> = {}
      for (const u of blocked) map[u.id] = true
      set({ blockedIds: map })
    } catch {}
  },

  openChat: (peerId) => {
    set({ openPeerId: peerId })
    if (peerId) {
      void get().loadMessages(peerId).then(() => get().markReadIfOpen(peerId))
    }
  },

  closeChat: () => set({ openPeerId: null }),

  loadMessages: async (peerId) => {
    try {
      const { peer, messages } = await api.messages(peerId)
      set((st) => ({
        messages: { ...st.messages, [peerId]: messages },
        peersById: { ...st.peersById, [peerId]: peer },
      }))
      void cacheConversation(peerId, peer, messages)
      return true
    } catch {
      // offline — fall back to the cached copy of this conversation
      const cached = await getCachedConversation(peerId)
      if (cached) {
        set((st) => ({
          messages: { ...st.messages, [peerId]: cached.messages },
          peersById: { ...st.peersById, [peerId]: cached.peer },
        }))
      }
      return false
    }
  },

  sendText: async (peerId, text, opts) => {
    const trimmed = text.trim()
    if (!trimmed) return
    /* Native app + offline: queue with a clock status — never pretend the
     * message was delivered. It syncs automatically on reconnect. */
    if (get().offline && isNativeApp()) {
      await queueOutgoingMessage(peerId, { type: 'text', content: trimmed, disappearing: opts?.disappearing })
      return
    }
    try {
      const { message } = await api.sendMessage({ to: peerId, type: 'text', content: trimmed, disappearing: opts?.disappearing })
      set((st) => ({ messages: { ...st.messages, [peerId]: [...(st.messages[peerId] ?? []), message] } }))
      socketClient.emit('msg:new', { to: peerId, message })
      soundKit.pop(true)
      get().loadChats()
    } catch (e) {
      throw e
    }
  },

  sendVoice: async (peerId, blob, durationSec, effect, opts) => {
    if (get().offline && isNativeApp()) {
      await queueOutgoingMessage(peerId, { type: 'voice', content: '', blob, ext: 'webm', durationSec, disappearing: opts?.disappearing })
      return
    }
    try {
      const up = await api.uploadVoice(blob)
      const { message } = await api.sendMessage({
        to: peerId,
        type: 'voice',
        content: up.id,
        duration: durationSec,
        disappearing: opts?.disappearing,
      })
      if (effect && effect !== 'original') {
        // annotate the message locally only (effect name is cosmetic info)
        message.duration = message.duration
      }
      set((st) => ({ messages: { ...st.messages, [peerId]: [...(st.messages[peerId] ?? []), message] } }))
      socketClient.emit('msg:new', { to: peerId, message })
      get().loadChats()
    } catch (e) {
      throw e
    }
  },

  sendMedia: async (peerId, kind, blob, durationSec, opts) => {
    if (get().offline && isNativeApp()) {
      await queueOutgoingMessage(peerId, { type: kind, content: '', blob, ext: kind === 'image' ? 'img' : 'vid', durationSec, disappearing: opts?.disappearing })
      return
    }
    try {
      const up = kind === 'image' ? await api.uploadImage(blob) : await api.uploadVideo(blob)
      const { message } = await api.sendMessage({
        to: peerId,
        type: kind,
        content: up.id,
        duration: durationSec,
        disappearing: opts?.disappearing,
      })
      set((st) => ({ messages: { ...st.messages, [peerId]: [...(st.messages[peerId] ?? []), message] } }))
      socketClient.emit('msg:new', { to: peerId, message })
      soundKit.pop(true)
      get().loadChats()
    } catch (e) {
      throw e
    }
  },

  flushOutbox: async () => {
    if (!isNativeApp()) return
    const st = get()
    if (st.offline || !st.me) return
    if (outboxFlushRunning) {
      outboxFlushQueued = true // re-run after the current pass
      return
    }
    outboxFlushRunning = true
    try {
      const items = await getOutbox()
      for (const item of items) {
        try {
          let message: Message | null = null
          /* CONFLICT-SAFE SYNC: if a previous flush attempt stored this exact
           * message on the server but the response was lost mid-flight, the
           * duplicate check finds it — we never double-send or lose a message.
           * (A duplicate can only have been created AFTER the item was queued,
           * so the window starts at the item's own creation time.) */
          try {
            const { messages } = await api.messages(item.peerId)
            const windowStart = item.createdAt - 5_000
            const dup = messages.find(
              (m) =>
                m.mine &&
                m.type === item.type &&
                !m.deletedAt &&
                Date.parse(m.createdAt) >= windowStart &&
                (item.type === 'text' ? m.content === item.content : true),
            )
            if (dup) message = dup
          } catch {
            // probe failed — still try the send below
          }
          if (!message) {
            if (item.type === 'text') {
              const res = await api.sendMessage({
                to: item.peerId,
                type: 'text',
                content: item.content,
                disappearing: item.disappearing,
              })
              message = res.message
            } else if (item.blob) {
              const up =
                item.type === 'voice'
                  ? await api.uploadVoice(item.blob)
                  : item.type === 'image'
                    ? await api.uploadImage(item.blob)
                    : await api.uploadVideo(item.blob)
              const res = await api.sendMessage({
                to: item.peerId,
                type: item.type,
                content: up.id,
                duration: item.durationSec,
                disappearing: item.disappearing,
              })
              message = res.message
            }
            if (message) socketClient.emit('msg:new', { to: item.peerId, message })
          }
          if (message) {
            const sent = message
            useApp.setState((s) => ({
              messages: {
                ...s.messages,
                [item.peerId]: (s.messages[item.peerId] ?? []).map((m) =>
                  m.id === item.tempId ? sent : m,
                ),
              },
            }))
          }
          await removeFromOutbox(item.tempId)
        } catch (e) {
          if (isNetworkError(e)) {
            // connection dropped mid-flush — stop and retry next time
            useApp.setState({ offline: true })
            break
          }
          // server REJECTED this message (blocked contact, official account…) —
          // drop it from the queue, keep the UI honest.
          await removeFromOutbox(item.tempId)
          useApp.setState((s) => ({
            messages: {
              ...s.messages,
              [item.peerId]: (s.messages[item.peerId] ?? []).filter((m) => m.id !== item.tempId),
            },
          }))
          toast.error(e instanceof Error ? e.message : 'Message could not be sent')
        }
      }
    } finally {
      outboxFlushRunning = false
      if (outboxFlushQueued) {
        outboxFlushQueued = false
        void get().flushOutbox()
      }
    }
    void get().loadChats()
  },

  markReadIfOpen: async (peerId) => {
    try {
      await api.markRead(peerId)
      socketClient.emit('msg:read', { to: peerId, peerId: get().me?.id })
      set((st) => ({
        chats: st.chats.map((c) => (c.peer.id === peerId ? { ...c, unread: 0 } : c)),
        messages: {
          ...st.messages,
          [peerId]: (st.messages[peerId] ?? []).map((m) => (m.mine ? m : { ...m, readAt: m.readAt ?? new Date().toISOString() })),
        },
      }))
    } catch {}
  },

  deleteMessages: async (peerId, ids, scope) => {
    if (!ids.length) return
    const now = new Date().toISOString()
    let deletedAt: string | null = null
    try {
      for (const id of ids) {
        const res = await api.deleteMessage(id, scope)
        if (res.deletedAt) deletedAt = res.deletedAt
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not delete message')
      return
    }
    set((st) => {
      if (scope === 'me') {
        const msgs = { ...st.messages, [peerId]: (st.messages[peerId] ?? []).filter((m) => !ids.includes(m.id)) }
        return { messages: msgs }
      }
      const stamp = deletedAt ?? now
      const msgs = {
        ...st.messages,
        [peerId]: (st.messages[peerId] ?? []).map((m) => (ids.includes(m.id) ? { ...m, deletedAt: stamp, content: '' } : m)),
      }
      const chats = st.chats.map((c) =>
        c.peer.id === peerId && c.lastMessage && ids.includes(c.lastMessage.id)
          ? { ...c, lastMessage: { ...c.lastMessage, deletedAt: stamp, content: '' } }
          : c,
      )
      return { messages: msgs, chats }
    })
    if (scope === 'everyone') {
      socketClient.emit('msg:deleted', { to: peerId, ids })
    }
    void get().loadChats()
  },

  forwardMessages: async (toPeerIds, msgs) => {
    for (const to of toPeerIds) {
      for (const m of msgs) {
        // call-log bubbles are not forwardable content
        if (m.type === 'call' || m.deletedAt) continue
        try {
          const { message } = await api.sendMessage({
            to,
            type: m.type,
            content: m.content,
            duration: m.duration ?? undefined,
            forwarded: true,
          })
          socketClient.emit('msg:new', { to, message })
          useApp.setState((st) => ({ messages: { ...st.messages, [to]: [...(st.messages[to] ?? []), message] } }))
        } catch (e) {
          toast.error(e instanceof Error ? e.message : `Could not forward to one recipient`)
        }
      }
    }
    void get().loadChats()
  },

  handleIncomingMessage: async (fromId, message) => {
    if (!fromId) return
    const incoming: Message = { ...message, mine: false }
    const st = get()
    const isOpen = st.openPeerId === fromId
    set((s) => {
      const msgs = { ...s.messages, [fromId]: [...(s.messages[fromId] ?? []), incoming] }
      const chats = [...s.chats]
      const idx = chats.findIndex((c) => c.peer.id === fromId)
      const payload = {
        id: message.id,
        type: message.type,
        content: message.content,
        duration: message.duration,
        createdAt: message.createdAt,
        mine: false,
        senderName: '',
      }
      if (idx >= 0) {
        const c = chats[idx]
        chats[idx] = {
          ...c,
          lastMessage: { ...payload, senderName: c.peer.name },
          lastActivity: message.createdAt,
          unread: isOpen ? 0 : c.unread + 1,
        }
        chats.unshift(...chats.splice(idx, 1))
      }
      return { messages: msgs, chats }
    })
    if (!st.chats.some((c) => c.peer.id === fromId)) void get().loadChats()
    /* MUTED / BLOCKED SUPPRESSION — WhatsApp behavior: the unread badge above
     * still increments silently, but muted chats (and blocked contacts, which
     * the server rejects anyway — guarded here too) never play the received
     * sound and never bump a desktop notification. */
    const chatRow = st.chats.find((c) => c.peer.id === fromId)
    const silent = !!chatRow?.muted || !!chatRow?.blockedMe || !!st.blockedIds[fromId]
    if (!silent) {
      soundKit.pop(false)
      const peer = chatRow?.peer
      notifyDesktop(peer?.name ?? 'New message', message.type === 'text' ? message.content : message.type === 'voice' ? 'Voice message' : 'Call log')
    }
    // DELIVERY RECEIPT — acknowledge to the sender instantly + persist server-side
    socketClient.emit('msg:delivered', { to: fromId, ids: [message.id] })
    void api.markDelivered([message.id]).catch(() => {})
    if (isOpen) void get().markReadIfOpen(fromId)
    // keep the offline copy fresh so the conversation is readable on the
    // next no-internet session (native app cache)
    if (isNativeApp()) {
      const after = useApp.getState()
      const peer =
        after.chats.find((c) => c.peer.id === fromId)?.peer ??
        after.peersById[fromId] ?? {
          id: fromId,
          name: 'User',
          username: '',
          phone: '',
          about: '',
          avatarKey: 0,
          avatarUrl: null,
          lastSeen: null,
        }
      void cacheConversation(fromId, peer, after.messages[fromId] ?? [])
    }
  },

  loadContacts: async () => {
    try {
      const { contacts } = await api.contacts()
      set({ contacts })
      void cacheContacts(contacts)
    } catch {
      if (!get().contacts.length) {
        const cached = await getCachedContacts()
        if (cached.length) set({ contacts: cached })
      }
    }
  },

  addContact: async (name, phone) => {
    try {
      await api.addContact({ name, phone })
      await get().loadContacts()
      return true
    } catch {
      return false
    }
  },

  addContactByUsername: async (username) => {
    try {
      await api.addContact({ username })
      await get().loadContacts()
      return true
    } catch {
      return false
    }
  },

  syncDeviceContacts: async (list) => {
    try {
      const res = await api.syncContacts(list)
      await get().loadContacts()
      return res
    } catch {
      return null
    }
  },

  deleteContact: async (id) => {
    try {
      await api.removeContact(id)
      await get().loadContacts()
    } catch {}
  },

  loadCalls: async () => {
    try {
      const { calls } = await api.calls()
      set({ calls })
    } catch {}
  },

  startCall: (peer, type) => void callManager.startCall(peer, type),
  acceptCall: () => void callManager.acceptCall(),
  declineCall: () => callManager.declineCall(),
  hangup: () => callManager.hangup(),

  /* conferences */
  startConference: (type) => conferenceManager.createConference(type),
  conferenceInvite: (users) => conferenceManager.invite(users),
  confirmConferenceComposer: async (users) => {
    const conf = conferenceManager.snapshot().conf
    if (conf) conferenceManager.invite(users)
    else await conferenceManager.createAndInvite(get().conference.composerOpen ?? 'voice', users)
  },
  acceptConferenceInvite: () => conferenceManager.acceptInvite(),
  declineConferenceInvite: () => conferenceManager.declineInvite(),
  conferenceToggleMute: () => conferenceManager.toggleMute(),
  conferenceToggleCamera: () => conferenceManager.toggleCamera(),
  conferenceLeave: () => conferenceManager.leave(),
  conferenceEnd: () => conferenceManager.endConf(),
  openConferenceComposer: (type) => conferenceManager.openComposer(type),
  closeConferenceComposer: () => conferenceManager.closeComposer(),
  upgradeCallToConference: () => conferenceManager.upgradeFromCall(),

  loadWallet: async () => {
    try {
      const res = await api.wallet()
      set({
        wallet: res.wallet,
        walletCurrency: res.currency,
        walletLedger: res.ledger,
        walletGifts: res.gifts,
        withdrawals: res.withdrawals,
        bankAccounts: res.bankAccounts,
        coinWallet: res.coinWallet ?? null,
        coinLedger: res.coinLedger ?? [],
        coinSettings: res.coinSettings ?? null,
      })
    } catch {}
  },

  withdraw: async (amount, bankAccountId) => {
    try {
      const res = await api.requestWithdrawal(amount, bankAccountId)
      await get().loadWallet()
      return res.withdrawal
    } catch {
      return null
    }
  },

  buyCoins: async (packId, amountUsd) => {
    if (!packId && (!amountUsd || amountUsd <= 0)) {
      toast.error('Pick a coin pack or enter a USD amount')
      return null
    }
    try {
      const res = await api.coinTopup({
        packId: packId ?? undefined,
        amountUsd: amountUsd > 0 ? amountUsd : undefined,
        clientKey: `coin:${packId ?? 'custom'}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      })
      // Stripe: the caller redirects to res.checkoutUrl; coins are credited by
      // the webhook after verified payment. Sandbox: caller opens the
      // PaymentModal; coins are credited on confirmation.
      if (res.provider === 'stripe' && res.checkoutUrl) {
        toast.loading('Opening secure checkout…', { duration: 2500 })
        if (typeof window !== 'undefined') window.location.href = res.checkoutUrl
      } else {
        toast.success(res.isTest
          ? `Test purchase — ${res.coins.toLocaleString()} coins pending verification`
          : `Purchase started — ${res.coins.toLocaleString()} coins`)
      }
      return {
        paymentId: res.paymentId,
        checkoutUrl: res.checkoutUrl,
        coins: res.coins,
        amountUsd: res.amountUsd,
        provider: res.provider,
        isTest: res.isTest,
      }
    } catch (e) {
      toast.error((e as Error).message || 'Could not start coin purchase')
      return null
    }
  },

  convertUsdToCoins: async (amountUsd) => {
    if (!amountUsd || amountUsd <= 0) {
      toast.error('Enter a USD amount to convert')
      return null
    }
    const wallet = get().wallet
    if (wallet && amountUsd > wallet.available) {
      toast.error('Amount exceeds your available USD balance')
      return null
    }
    try {
      const res = await api.coinConvert({
        amountUsd,
        clientKey: `coinconvert:${amountUsd}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      })
      // Server returns both snapshots — apply directly (no extra round-trip).
      const prev = get().wallet
      set({
        wallet: prev
          ? { ...prev, available: res.wallet.available, reserved: res.wallet.reserved }
          : { available: res.wallet.available, reserved: res.wallet.reserved, totalReceived: res.wallet.totalReceived, totalEarned: res.wallet.totalEarned, totalWithdrawn: res.wallet.totalWithdrawn },
        coinWallet: res.coinWallet,
      })
      // Refresh the ledger lists so the convert_in entry shows up immediately.
      void get().loadWallet()
      toast.success(`Converted $${amountUsd.toFixed(2)} → ${res.coins.toLocaleString()} coins`)
      return res.coins
    } catch (e) {
      toast.error((e as Error).message || 'Conversion failed')
      return null
    }
  },

  sendGiftWithCoins: async ({ giftId, toUserId, context, roomId, liveId, battleId, battleSide }) => {
    try {
      const res = await api.giftSendCoins({
        giftId,
        toUserId,
        context,
        roomId,
        liveId,
        battleId,
        battleSide,
        clientKey: `giftn:${giftId}:${toUserId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      })
      set({ coinWallet: res.coinWallet })
      toast.success('Sent with coins!')
      // Refresh the coin ledger so the spend line shows up.
      void get().loadWallet()
      return { sendId: res.sendId, coins: res.coinWallet.coins }
    } catch (e) {
      const msg = (e as Error).message || 'Could not send the gift'
      toast.error(msg)
      return null
    }
  },

  loadNotifications: async () => {
    try {
      const res = await api.notifications()
      set({ notifications: res.notifications, unreadNotifs: res.unread })
    } catch {}
  },

  markNotifs: async (payload) => {
    try {
      const res = await api.markNotifications(payload)
      set((st) => ({
        notifications: st.notifications.map((n) =>
          payload.all || payload.ids?.includes(n.id) ? { ...n, read: true } : n
        ),
        unreadNotifs: res.unread,
      }))
    } catch {}
  },

  pushNotification: (n) => {
    set((st) => ({
      notifications: [n, ...st.notifications].slice(0, 100),
      unreadNotifs: n.read ? st.unreadNotifs : st.unreadNotifs + 1,
    }))
    notifyDesktop(n.title, n.body || 'CALL')
  },
}))

/** Global socket wiring: presence, incoming messages, read receipts, typing, call events. */
export function bindGlobalSocketHandlers() {
  /* Session death watch: any API 401 with a stored token means the session is
   * gone (revoked / wiped DB / expired). Log out cleanly once — guarded on
   * `me` so 401s from failed login attempts never wipe the auth form state. */
  window.addEventListener('call:unauthorized', () => {
    if (useApp.getState().me) useApp.getState().logout()
  })
  callManager.bindSocket()
  roomManager.bindSocket()
  liveManager.bindSocket()
  battleManager.bindSocket()
  conferenceManager.bindSocket()
  conferenceManager.setToast((msg, opts) => {
    const kind = opts?.kind ?? 'info'
    const description = opts?.description
    if (kind === 'error') toast.error(msg, { description })
    else if (kind === 'warning') toast.warning(msg, { description })
    else toast.info(msg, { description })
  })
  callManager.setCallMessageHandler((peerId, message) => {
    // Append the call summary to my own chat and push it to the peer in realtime.
    const msg = message as Message
    useApp.setState((st) => ({
      messages: { ...st.messages, [peerId]: [...(st.messages[peerId] ?? []), msg] },
    }))
    socketClient.emit('msg:new', { to: peerId, message: msg })
  })
  socketClient.on('presence', (p) => {
    const { userId, online } = p as { userId: string; online: boolean }
    useApp.setState((st) => ({ online: { ...st.online, [userId]: online } }))
  })
  socketClient.on('presence:list', (p) => {
    const ids = (p as { ids: string[] }).ids
    const map: Record<string, boolean> = {}
    ids.forEach((id) => (map[id] = true))
    useApp.setState((st) => ({ online: { ...st.online, ...map } }))
  })
  socketClient.on('msg:incoming', (p) => {
    const { message, from } = p as { message: Message; from: string | null }
    void useApp.getState().handleIncomingMessage(from, message)
  })
  socketClient.on('msg:read', (p) => {
    const { peerId, at } = p as { peerId: string; at: string }
    useApp.setState((st) => ({
      messages: {
        ...st.messages,
        [peerId]: (st.messages[peerId] ?? []).map((m) => (m.mine ? { ...m, readAt: m.readAt ?? at } : m)),
      },
    }))
  })
  // DELIVERY receipts: the recipient's device acknowledged my messages
  socketClient.on('msg:delivered', (p) => {
    const { ids } = p as { ids: string[] }
    if (!Array.isArray(ids) || ids.length === 0) return
    const mark = (list: Message[]) => list.map((m) => (ids.includes(m.id) && m.mine ? { ...m, deliveredAt: m.deliveredAt ?? new Date().toISOString() } : m))
    const messages = useApp.getState().messages
    const next: Record<string, Message[]> = {}
    for (const [peer, list] of Object.entries(messages)) {
      if (list.some((m) => ids.includes(m.id))) next[peer] = mark(list)
    }
    if (Object.keys(next).length) useApp.setState({ messages: { ...messages, ...next } })
  })
  // UNSEND: the sender removed these messages for everyone
  socketClient.on('msg:deleted', (p) => {
    const { ids } = p as { ids: string[] }
    if (!Array.isArray(ids) || ids.length === 0) return
    const stamp = new Date().toISOString()
    useApp.setState((st) => {
      const messages: Record<string, Message[]> = {}
      for (const [peer, list] of Object.entries(st.messages)) {
        if (list.some((m) => ids.includes(m.id))) {
          messages[peer] = list.map((m) => (ids.includes(m.id) ? { ...m, deletedAt: stamp, content: '' } : m))
        }
      }
      const chats = st.chats.map((c) =>
        c.lastMessage && ids.includes(c.lastMessage.id) ? { ...c, lastMessage: { ...c.lastMessage, deletedAt: stamp, content: '' } } : c,
      )
      return { messages: { ...st.messages, ...messages }, chats }
    })
  })
  socketClient.on('typing', (p) => {
    const { peerId, isTyping } = p as { peerId: string; isTyping: boolean }
    useApp.setState((st) => ({ typing: { ...st.typing, [peerId]: isTyping } }))
    if (isTyping) {
      window.setTimeout(() => {
        useApp.setState((st) => ({ typing: { ...st.typing, [peerId]: false } }))
      }, 3000)
    }
  })
  socketClient.on('notify:incoming', (p) => {
    const n = (p as { payload: AppNotification }).payload
    if (n) useApp.getState().pushNotification(n)
  })
  socketClient.on('connect', () => {
    const me = useApp.getState().me
    if (me) socketClient.emit('register', { userId: me.id, name: me.name })
  })
  callManager.subscribe((s) => useApp.setState({ call: s }))
  conferenceManager.subscribe((s) => useApp.setState({ conference: s }))
}
