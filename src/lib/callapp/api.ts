import type {
  AdCampaignItem,
  AdItem,
  AdPackageItem,
  AdminPaymentRow,
  AdminReportRow,
  AdminWithdrawalRow,
  AiConversationItem,
  AiMsg,
  AppNotification,
  BattleHistoryItem,
  BattleInfo,
  BankAccountItem,
  BroadcastRow,
  CallRecord,
  ChatSummary,
  CheckoutResult,
  CoinLedgerItem,
  CoinSettings,
  CoinWalletSnapshot,
  ContactItem,
  FinanceSummary,
  GiftItem,
  GiftRecipient,
  GiftReceivedItem,
  GiftSendResult,
  GiftSessionStats,
  GroupItem,
  GroupMessageItem,
  BattleParticipantInfo,
  LedgerEntryItem,
  LiveComment,
  LiveSessionItem,
  Me,
  Message,
  PaymentInfo,
  ReportReason,
  RoomChatMsg,
  SafetyBlockedUser,
  StoryGroup,
  StoryViewer,
  VoiceRoomItem,
  WalletInfo,
  WalletSnapshot,
  WithdrawalItem,
} from './types'

const TOKEN_KEY = 'call.auth.token'
/** cookie mirror of the token — native push registrars use it (see setToken) */
const AUTH_COOKIE = 'call_auth_token'

/** API error carrying the server-side error code (e.g. ai_high_traffic). */
export class ApiError extends Error {
  code?: string
  status?: number
  constructor(message: string, code?: string, status?: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

/** True when the request never reached the server (offline / DNS / timeout). */
export function isNetworkError(e: unknown): boolean {
  if (e instanceof ApiError) return false // server answered — not offline
  return e instanceof TypeError || (e instanceof Error && /fetch|network/i.test(e.message))
}

export function getToken(): string | null {
  if (typeof window === 'undefined') return null
  return localStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string | null) {
  if (typeof window === 'undefined') return
  if (token) {
    localStorage.setItem(TOKEN_KEY, token)
    // Mirror the session token into a cookie so the NATIVE app layers
    // (Android PushRegistrar / iOS PushRegistrar) can attach the logged-in
    // user when they POST /api/push/register natively — they cannot read
    // localStorage. Cookie is same-origin, SameSite=Lax, Secure.
    try {
      document.cookie = `${AUTH_COOKIE}=${encodeURIComponent(token)}; path=/; max-age=${60 * 60 * 24 * 180}; Secure; SameSite=Lax`
    } catch {}
  } else {
    localStorage.removeItem(TOKEN_KEY)
    try {
      document.cookie = `${AUTH_COOKIE}=; path=/; max-age=0; Secure; SameSite=Lax`
    } catch {}
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken()
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined),
  }
  if (!(init?.body instanceof FormData)) headers['Content-Type'] = 'application/json'
  if (token) headers['x-auth-token'] = token
  const res = await fetch(path, { ...init, headers, cache: 'no-store' })
  if (res.status === 401 && token) {
    // Session is no longer valid (revoked, wiped DB, expired). Tell the app so
    // it can log out cleanly instead of polling forever against a dead token.
    window.dispatchEvent(new CustomEvent('call:unauthorized'))
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError((data as { error?: string })?.error || `Request failed (${res.status})`, (data as { code?: string })?.code, res.status)
  return data as T
}

export async function uploadFile(file: Blob, filename: string, kind: 'media' | 'avatar' | 'story' = 'media') {
  const form = new FormData()
  form.append('file', file, filename)
  form.append('kind', kind)
  return request<{ ok: boolean; id: string; mime: string }>('/api/upload', { method: 'POST', body: form })
}

export const api = {
  /* ---------- auth ---------- */
  requestOtp: (phone: string) =>
    request<{
      ok: boolean
      phone: string
      /** delivery channel: 'sms' | 'whatsapp' | 'sandbox' */
      channel?: string
      /** true when the code was surfaced in-app (no SMS/email provider configured) */
      sandbox?: boolean
      /** the code itself, present only when sandbox=true (legacy field kept for back-compat) */
      devCode: string
      /** the code itself, present only when sandbox=true */
      code?: string
      expiresInSec: number
      cooldownSec?: number
    }>('/api/auth/otp', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),
  verifyOtp: (phone: string, code: string, name?: string, username?: string, email?: string) =>
    request<{ ok?: boolean; needName?: boolean; token?: string; user?: Me; error?: string }>('/api/auth/verify', {
      method: 'POST',
      body: JSON.stringify({ phone, code, name, username, email }),
    }),
  /** Pre-registration phone OTP check — validates the code WITHOUT creating an account. */
  verifyPhoneOtp: (phone: string, code: string, googlePendingToken?: string) =>
    request<{
      ok: boolean
      verified?: boolean
      /** Google signup completed — new account was created */
      created?: boolean
      /** Google link-mode — verified phone attached to existing account */
      linked?: boolean
      phone?: string
      verifiedAt?: string
      token?: string
      user?: Me
    }>('/api/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ phone, code, googlePendingToken }),
    }),
  usernameCheck: (username: string) =>
    request<{ ok: boolean; available: boolean; reason?: string; mine?: boolean }>(
      `/api/auth/username/check?u=${encodeURIComponent(username)}`
    ),
  authConfig: () =>
    request<{
      googleClientId: string | null
      googleEnabled: boolean
      policy: {
        requirePhoneVerification: boolean
        requireEmailVerification: boolean
        allowEmailOnlyRegistration: boolean
        allowPhoneOnlyRegistration: boolean
      }
      delivery: { sms: boolean; whatsapp: boolean; email: boolean }
      firebaseEnabled: boolean
      firebase: {
        apiKey: string
        authDomain: string
        projectId: string
        messagingSenderId: string
        appId: string
      } | null
    }>('/api/auth/config'),
  emailRequestCode: (email: string, purpose?: 'verify' | 'reset' | 'change_email') =>
    request<{
      ok: boolean
      email: string
      /** 'email' | 'sandbox' */
      channel?: string
      sandbox?: boolean
      /** true when a real email was sent */
      delivered: boolean
      /** the code itself, present only when sandbox=true (legacy field kept for back-compat) */
      devCode: string
      /** the code itself, present only when sandbox=true */
      code?: string
      expiresInSec: number
      cooldownSec?: number
    }>('/api/auth/email/request-code', {
      method: 'POST',
      body: JSON.stringify({ email, purpose }),
    }),
  emailVerify: (email: string, code: string, linkToken?: string, purpose?: 'verify' | 'reset' | 'change_email') =>
    request<{ verified?: boolean; ok?: boolean; token?: string; user?: Me }>('/api/auth/email/verify', {
      method: 'POST',
      body: JSON.stringify({ email, code, linkToken, purpose }),
    }),
  passwordRegister: (payload: {
    name: string
    phone: string
    email?: string
    password: string
    username?: string
    phoneVerified?: boolean
    emailVerified?: boolean
  }) =>
    request<{
      ok: boolean
      token: string
      user?: Me
      emailVerified?: boolean
      phoneVerified?: boolean
      needEmailVerification?: boolean
    }>('/api/auth/password/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  passwordLogin: (email: string, password: string) =>
    request<{ ok: boolean; token: string; user: Me }>('/api/auth/password/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  passwordForgot: (email: string) =>
    request<{ ok: boolean; delivered: boolean; devCode?: string }>('/api/auth/password/forgot', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  passwordReset: (email: string, code: string, newPassword: string) =>
    request<{ ok: boolean; token: string; user: Me }>('/api/auth/password/reset', {
      method: 'POST',
      body: JSON.stringify({ email, code, newPassword }),
    }),
  /** Change (or first-time set) the signed-in user's own password. */
  passwordChange: (currentPassword: string | null, newPassword: string) =>
    request<{ ok: boolean }>('/api/auth/password/change', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  googleSignIn: (credential: string) =>
    request<{
      ok: boolean
      token?: string
      user?: Me
      googlePending?: boolean
      /** true when an EXISTING account (never-verified placeholder phone)
       *  must add & verify a real phone before login completes */
      linkMode?: boolean
      googlePendingToken?: string
      googleInfo?: { name: string; email: string; avatarUrl?: string | null }
    }>('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential }),
    }),

  /* ---------- team (admin panel staff management) ---------- */
  adminTeam: () =>
    request<{
      staff: Array<{ id: string; name: string; username: string; email: string; role: string; blocked: boolean; createdAt: string; lastSeen: string }>
      senders: {
        official: { id: string; name: string; username: string; role: string }
        staff: Array<{ id: string; name: string; username: string; role: string }>
      }
    }>('/api/admin/team'),
  adminTeamCreate: (payload: { name: string; email: string; password: string; role: 'admin' | 'team' }) =>
    request<{ ok: boolean }>('/api/admin/team', { method: 'POST', body: JSON.stringify(payload) }),
  adminTeamUpdate: (id: string, patch: { role?: string; password?: string }) =>
    request<{ ok: boolean }>('/api/admin/team', { method: 'PUT', body: JSON.stringify({ id, ...patch }) }),
  adminTeamRemove: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/team?id=${id}`, { method: 'DELETE' }),

  /* ---------- me ---------- */
  me: () => request<{ user: Me; wallet?: { available: number; reserved: number; totalEarned: number } }>('/api/me'),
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
  }) =>
    request<{ user: Me; nextChangeAt?: string }>('/api/me', { method: 'PUT', body: JSON.stringify(patch) }),
  /** Permanently delete the authenticated user's account (App Store / Play Store compliance). */
  deleteAccount: (body: { password?: string; confirm: boolean }) =>
    request<{ ok: boolean }>('/api/me/delete', { method: 'POST', body: JSON.stringify(body) }),
  /**
   * Swap the signed-in user's phone number. Requires a freshly-consumed
   * phone OTP for `newPhone` (see /api/auth/otp + /api/auth/otp/verify).
   * `clientKey` is the caller-generated idempotency tag.
   */
  changePhone: (body: { currentCode: string; newPhone: string; code: string; clientKey: string }) =>
    request<{ ok: boolean; user: Me }>('/api/me/change-phone', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  /**
   * Swap the signed-in user's email. Requires a freshly-consumed email OTP
   * (purpose='change_email' or 'verify') for `newEmail`.
   * `clientKey` is the caller-generated idempotency tag.
   */
  changeEmail: (body: { currentCode: string; newEmail: string; code: string; clientKey: string }) =>
    request<{ ok: boolean; user: Me }>('/api/me/change-email', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /* ---------- chats ---------- */
  chats: () => request<{ chats: ChatSummary[] }>('/api/chats'),
  chatsArchived: () => request<{ chats: ChatSummary[] }>('/api/chats?archived=1'),
  messages: (peerId: string) => request<{ peer: Me; messages: Message[] }>(`/api/chats/${peerId}/messages`),
  deleteChat: (peerId: string) => request<{ ok: boolean }>(`/api/chats/${peerId}`, { method: 'DELETE' }),
  chatState: (peerId: string, action: 'archive' | 'unarchive' | 'mute' | 'unmute') =>
    request<{ ok: boolean }>(`/api/chats/${peerId}`, { method: 'PATCH', body: JSON.stringify({ action }) }),
  sendMessage: (payload: { to: string; type: 'text' | 'voice' | 'call' | 'image' | 'video'; content: string; duration?: number; forwarded?: boolean; disappearing?: 'off' | '24h' | 'once' }) =>
    request<{ message: Message }>('/api/messages', { method: 'POST', body: JSON.stringify(payload) }),
  deleteMessage: (id: string, scope: 'everyone' | 'me') =>
    request<{ ok: boolean; scope: string; deletedAt?: string }>(`/api/messages/${id}?scope=${scope}`, { method: 'DELETE' }),
  markRead: (peerId: string) =>
    request<{ ok: boolean; updated: number }>('/api/messages/read', {
      method: 'POST',
      body: JSON.stringify({ peerId }),
    }),
  markDelivered: (ids: string[]) =>
    request<{ ok: boolean; updated: number }>('/api/messages/delivered', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  /* ---------- safety (block / restrict / report) ---------- */
  safetyBlock: (userId: string) =>
    request<{ ok: boolean }>('/api/safety/block', { method: 'POST', body: JSON.stringify({ userId }) }),
  safetyUnblock: (userId: string) =>
    request<{ ok: boolean }>('/api/safety/unblock', { method: 'POST', body: JSON.stringify({ userId }) }),
  safetyList: () => request<{ blocked: SafetyBlockedUser[] }>('/api/safety'),
  safetyRestrict: (userId: string) =>
    request<{ ok: boolean }>('/api/safety/restrict', { method: 'POST', body: JSON.stringify({ userId }) }),
  safetyUnrestrict: (userId: string) =>
    request<{ ok: boolean }>('/api/safety/unrestrict', { method: 'POST', body: JSON.stringify({ userId }) }),
  safetyReport: (payload: { userId: string; reason: ReportReason; details?: string; messageId?: string }) =>
    request<{ ok: boolean; reportId: string }>('/api/safety/report', { method: 'POST', body: JSON.stringify(payload) }),

  /* ---------- contacts ---------- */
  contacts: () => request<{ contacts: ContactItem[] }>('/api/contacts'),
  /**
   * Add a contact by any one of { username | userId | (name, phone) | phone }.
   * The server resolves username/userId to the registered user's name + phone,
   * then upserts a Contact row (the unique (ownerId, phone) constraint prevents
   * duplicates). Returns { ok, contact } — `contact.user` is the matched
   * registered CALL user if one exists.
   */
  addContact: (body: { username?: string; userId?: string; name?: string; phone?: string }) =>
    request<{ ok: boolean; contact: ContactItem }>('/api/contacts', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  /** @deprecated use removeContact — same backend, cleaner REST path. */
  deleteContact: (id: string) => request<{ ok: boolean }>(`/api/contacts?id=${id}`, { method: 'DELETE' }),
  /** DELETE /api/contacts/[id] — owned-by-me is enforced server-side. */
  removeContact: (id: string) => request<{ ok: boolean }>(`/api/contacts/${id}`, { method: 'DELETE' }),
  syncContacts: (contacts: { name: string; phone: string }[]) =>
    request<{ ok: boolean; saved: number; matched: number }>('/api/contacts/sync', {
      method: 'POST',
      body: JSON.stringify({ contacts }),
    }),

  /* ---------- calls ---------- */
  calls: () => request<{ calls: CallRecord[] }>('/api/calls'),
  logCall: (payload: {
    peerId: string
    type: 'voice' | 'video'
    status: CallRecord['status']
    durationSec: number
    addMessage?: boolean
  }) =>
    request<{ ok: boolean; callId: string; message: Message | null }>('/api/calls', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  uploadVoice: async (blob: Blob) => uploadFile(blob, 'voice.webm', 'media'),
  uploadImage: async (blob: Blob) => uploadFile(blob, 'photo.jpg', 'media'),
  uploadVideo: async (blob: Blob) => uploadFile(blob, 'video.webm', 'media'),
  uploadAvatar: async (blob: Blob, mime: string) => {
    const ext = mime === 'image/png' ? 'avatar.png' : mime === 'image/webp' ? 'avatar.webp' : 'avatar.jpg'
    return uploadFile(blob, ext, 'avatar')
  },
  uploadStoryMedia: async (blob: Blob, ext: string) => uploadFile(blob, `story.${ext}`, 'story'),

  /* ---------- wallet (REAL MONEY — direct payments, no coins) ---------- */
  wallet: () =>
    request<{
      wallet: WalletInfo
      currency: string
      minWithdrawal: number
      withdrawalMethods: string[]
      provider: { id: string; isTest: boolean }
      ledger: LedgerEntryItem[]
      gifts: GiftReceivedItem[]
      withdrawals: WithdrawalItem[]
      bankAccounts: BankAccountItem[]
      /** Coin system — present when the user's coin wallet is enabled. */
      coinWallet?: CoinWalletSnapshot
      coinLedger?: CoinLedgerItem[]
      coinSettings?: CoinSettings
    }>('/api/wallet'),
  bankAccounts: () => request<{ accounts: BankAccountItem[] }>('/api/wallet/bank'),
  addBankAccount: (payload: {
    holderName: string
    bankName: string
    accountNumber: string
    iban?: string
    swift?: string
    countryCode: string
    isDefault?: boolean
  }) => request<{ ok: boolean; account: BankAccountItem }>('/api/wallet/bank', { method: 'POST', body: JSON.stringify(payload) }),
  deleteBankAccount: (id: string) =>
    request<{ ok: boolean }>(`/api/wallet/bank?id=${id}`, { method: 'DELETE' }),
  requestWithdrawal: (amount: number, bankAccountId: string) =>
    request<{ ok: boolean; withdrawal: { id: string; amount: number; status: string } }>('/api/wallet/withdraw', {
      method: 'POST',
      body: JSON.stringify({ amount, bankAccountId }),
    }),
  paymentStatus: (paymentId: string) =>
    request<{ payment: PaymentInfo }>(`/api/payments/${paymentId}`),
  confirmSandboxPayment: (paymentId: string) =>
    request<{ ok: boolean; status: string }>(`/api/payments/${paymentId}/confirm`, { method: 'POST' }),

  /* ---------- gifts (direct money purchase flow) ---------- */
  gifts: (context: 'room' | 'live') =>
    request<{ gifts: GiftItem[]; platformCommission: number; currency: string }>(`/api/gifts?context=${context}`),
  giftRecipients: (query: { context: 'room' | 'live' | 'battle'; roomId?: string; liveId?: string; battleId?: string; battleSide?: number }) => {
    const qs = new URLSearchParams({ context: query.context })
    if (query.roomId) qs.set('roomId', query.roomId)
    if (query.liveId) qs.set('liveId', query.liveId)
    if (query.battleId) qs.set('battleId', query.battleId)
    if (typeof query.battleSide === 'number') qs.set('battleSide', String(query.battleSide))
    return request<{ recipients: GiftRecipient[] }>(`/api/gifts/recipients?${qs.toString()}`)
  },
  giftStats: (query: { roomId?: string; liveId?: string }) =>
    request<GiftSessionStats>(`/api/gifts/top?${query.roomId ? `roomId=${query.roomId}` : `liveId=${query.liveId}`}`),
  giftCheckout: (payload: {
    giftId: string
    toUserId: string
    context: 'room' | 'live' | 'battle'
    roomId?: string
    liveId?: string
    battleId?: string
    battleSide?: number
    clientKey?: string
  }) => request<CheckoutResult>('/api/gifts/checkout', { method: 'POST', body: JSON.stringify(payload) }),
  /** send a gift by spending wallet balance — instant, no card checkout */
  giftSendWallet: (payload: {
    giftId: string
    toUserId: string
    context: 'room' | 'live' | 'battle'
    roomId?: string
    liveId?: string
    battleId?: string
    battleSide?: number
    clientKey?: string
  }) =>
    request<{ ok: boolean; sendId: string | null; alreadyProcessed: boolean; wallet: { available: number } }>(
      '/api/gifts/send-wallet',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  /* ---------- coins (virtual currency — buy with USD, spend on gifts) ---------- */
  /** Buy coins: returns a Stripe checkout URL (production) or a sandbox
   *  paymentId (test mode). The caller redirects for Stripe, or opens the
   *  PaymentModal for the sandbox. */
  coinTopup: (body: { packId?: string; amountUsd?: number; clientKey: string }) =>
    request<{
      ok: boolean
      paymentId: string
      checkoutUrl?: string
      coins: number
      amountUsd: number
      provider: string
      isTest: boolean
    }>('/api/coins/topup', { method: 'POST', body: JSON.stringify(body) }),
  /** Convert USD wallet earnings into coins at a bonus rate (10% bonus vs.
   *  withdrawing). The USD wallet is debited server-side; both snapshots are
   *  returned so the UI refreshes in a single pass. */
  coinConvert: (body: { amountUsd: number; clientKey: string }) =>
    request<{ ok: boolean; coins: number; wallet: WalletSnapshot; coinWallet: CoinWalletSnapshot }>(
      '/api/coins/convert',
      { method: 'POST', body: JSON.stringify(body) }
    ),
  /** Send a gift by spending coins (not USD). Mirrors giftSendWallet but
   *  deducts from the coin wallet. The animation still arrives via socket
   *  relay for everyone in the room/live. */
  giftSendCoins: (body: {
    giftId: string
    toUserId: string
    context: 'room' | 'live' | 'battle'
    roomId?: string
    liveId?: string
    battleId?: string
    battleSide?: number
    clientKey: string
  }) =>
    request<{ ok: boolean; sendId: string; coinWallet: CoinWalletSnapshot }>(
      '/api/gifts/send-coins',
      { method: 'POST', body: JSON.stringify(body) }
    ),

  /* ---------- stories ---------- */
  stories: () => request<{ groups: StoryGroup[] }>('/api/stories'),
  publishStory: (payload: {
    clips: Array<{ kind: string; mediaId?: string; text?: string; overlayJson?: string; bgColor?: string; durationMs?: number }>
    privacy?: string
  }) => request<{ ok: boolean; groupId: string; clips: number }>('/api/stories', { method: 'POST', body: JSON.stringify(payload) }),
  storyView: (id: string) => request<{ ok: boolean }>(`/api/stories/${id}/view`, { method: 'POST' }),
  storyViews: (id: string) => request<{ count: number; viewers: StoryViewer[] }>(`/api/stories/${id}/views`),
  storyReact: (id: string, emoji: string) =>
    request<{ ok: boolean }>(`/api/stories/${id}/react`, { method: 'POST', body: JSON.stringify({ emoji }) }),
  deleteStory: (id: string) => request<{ ok: boolean }>(`/api/stories/${id}`, { method: 'DELETE' }),

  /* ---------- voice rooms ---------- */
  rooms: () =>
    request<{
      rooms: VoiceRoomItem[]
      settings: { maxSpeakers: number; maxEntryFee: number; allowPaidRooms: boolean }
    }>('/api/rooms'),
  createRoom: (payload: { title: string; description?: string; isPaid?: boolean; entryFee?: number }) =>
    request<{ ok: boolean; room: { id: string; title: string } }>('/api/rooms', { method: 'POST', body: JSON.stringify(payload) }),
  room: (id: string) =>
    request<{
      room: VoiceRoomItem & { status: string }
      membership: { role: string; blocked: boolean; entryPaid: boolean } | null
    }>(`/api/rooms/${id}`),
  roomEntry: (id: string) =>
    request<{
      ok: boolean
      charged?: number
      alreadyPaid?: boolean
      host?: boolean
      needsPayment?: boolean
      amount?: number
      currency?: string
      paymentId?: string
      provider?: 'stripe' | 'sandbox'
      isTest?: boolean
      checkoutUrl?: string | null
      error?: string
    }>(`/api/rooms/${id}/entry`, { method: 'POST' }),
  roomEntryState: (id: string) =>
    request<{ entryPaid: boolean; entryFee?: number; isHost?: boolean }>(`/api/rooms/${id}/entry`),
  roomLeave: (id: string) => request<{ ok: boolean }>(`/api/rooms/${id}/leave`, { method: 'POST' }),
  roomEnd: (id: string) => request<{ ok: boolean }>(`/api/rooms/${id}`, { method: 'DELETE' }),
  roomMessages: (id: string) => request<{ messages: RoomChatMsg[] }>(`/api/rooms/${id}/messages?limit=50`),
  roomSendMsg: (id: string, text: string) =>
    request<{ message: RoomChatMsg }>(`/api/rooms/${id}/messages`, { method: 'POST', body: JSON.stringify({ text }) }),
  roomModerate: (id: string, action: string, targetId: string) =>
    request<{ ok: boolean }>(`/api/rooms/${id}/moderate`, { method: 'POST', body: JSON.stringify({ action, targetId }) }),
  roomStage: (id: string, action: string, extra?: Record<string, unknown>) =>
    request<{ ok: boolean }>(`/api/rooms/${id}/stage`, { method: 'POST', body: JSON.stringify({ action, ...extra }) }),

  /* ---------- live + battles ---------- */
  liveSessions: () =>
    request<{
      sessions: LiveSessionItem[]
      settings: { maxViewers: number; allowBattles: boolean; battleDurations: number[] }
    }>('/api/live'),
  createLive: (title: string, mode: string) =>
    request<{ ok: boolean; session: { id: string; mode: string } }>('/api/live', {
      method: 'POST',
      body: JSON.stringify({ title, mode }),
    }),
  liveSession: (id: string) => request<{ session: LiveSessionItem & { status: string; battleId?: string | null } }>(`/api/live/${id}`),
  liveHeartbeat: (id: string, viewerCount: number) =>
    request<{ ok: boolean }>(`/api/live/${id}`, { method: 'POST', body: JSON.stringify({ viewerCount }) }),
  liveEnd: (id: string) => request<{ ok: boolean }>(`/api/live/${id}`, { method: 'DELETE' }),
  liveComments: (id: string) => request<{ comments: LiveComment[] }>(`/api/live/${id}/comments?limit=60`),
  liveSendComment: (id: string, text: string) =>
    request<{ comment: LiveComment }>(`/api/live/${id}/comments`, { method: 'POST', body: JSON.stringify({ text }) }),
  battleInvite: (liveId: string, mode: '1v1' | '2v2', targetIds: string[], durationSec?: number) =>
    request<{ ok: boolean; battle: { id: string; mode: string; durationSec: number; status: string } }>('/api/battles/invite', {
      method: 'POST',
      body: JSON.stringify({ liveId, mode, targetIds, durationSec }),
    }),
  battleRespond: (battleId: string, accept: boolean) =>
    request<{ ok: boolean; status: string }>('/api/battles/respond', {
      method: 'POST',
      body: JSON.stringify({ battleId, accept }),
    }),
  battleFinish: (battleId: string) =>
    request<{ ok: boolean; winnerSide: number | null; sideScores: number[] }>('/api/battles/finish', {
      method: 'POST',
      body: JSON.stringify({ battleId }),
    }),
  battleHistory: () => request<{ battles: BattleHistoryItem[] }>('/api/battles'),
  battleDetail: (battleId: string) => request<{ battle: BattleInfo }>('/api/battles', { method: 'POST', body: JSON.stringify({ battleId }) }),
  battleStart: (battleId: string) =>
    request<{ ok: boolean; battleId: string; sideScores: number[] }>('/api/battles/start', {
      method: 'POST',
      body: JSON.stringify({ battleId }),
    }),
  /** active battle for a live — late-join catch-up (real scores on join) */
  battleForLive: (liveId: string) =>
    request<{ battle: { id: string; status: string; mode: string; endsAt: number | null; sideScores: number[]; participants: BattleParticipantInfo[] } | null }>(
      `/api/battles/live?liveId=${encodeURIComponent(liveId)}`
    ),
  battleTap: (battleId: string, side: number) =>
    request<{ ok: boolean; side: number; total: number }>('/api/battles/tap', {
      method: 'POST',
      body: JSON.stringify({ battleId, side }),
    }),
  liveViewers: (id: string) =>
    request<{ viewers: Array<{ userId: string; name: string; avatarKey: number; avatarUrl: string | null }> }>(
      `/api/live/${id}/viewers`
    ),
  /**
   * Search every registered CALL user by @username (prefix) or phone (exact
   * digits). Returns an array of public-user fields (no email / password /
   * role). The backend uses `startsWith` on the normalized lowercase username
   * so it works on SQLite (dev) and MySQL (prod) alike.
   */
  searchUsers: (q: string) =>
    request<Array<{ id: string; name: string; username: string; avatarKey: number; avatarUrl: string | null; phone: string; about: string; isOfficial: boolean }>>(
      `/api/users/search?q=${encodeURIComponent(q)}`
    ),
  appConfig: () => request<{ splashEnabled: boolean }>('/api/config'),

  /* ---------- group chats ---------- */
  groups: () => request<{ groups: GroupItem[] }>('/api/groups'),
  createGroup: (name: string, memberIds: string[], avatarUrl?: string | null) =>
    request<{ group: GroupItem }>('/api/groups', { method: 'POST', body: JSON.stringify({ name, memberIds, avatarUrl }) }),
  groupUpdate: (id: string, patch: { name?: string; avatarUrl?: string | null }) =>
    request<{ ok: boolean; name: string; avatarUrl: string | null }>(`/api/groups/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  groupDetail: (id: string) => request<{ group: GroupItem & { myRole: string }; messages: GroupMessageItem[] }>(`/api/groups/${id}`),
  groupMessages: (id: string, before?: string) =>
    request<{ messages: GroupMessageItem[] }>(
      `/api/groups/${id}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`
    ),
  groupSend: (
    id: string,
    payload: { type: 'text' | 'voice' | 'image' | 'video'; content?: string; mediaId?: string; duration?: number }
  ) =>
    request<{ message: GroupMessageItem }>(`/api/groups/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  groupAddMembers: (id: string, memberIds: string[]) =>
    request<{ ok: boolean; added: number }>(`/api/groups/${id}/members`, { method: 'POST', body: JSON.stringify({ memberIds }) }),
  groupSetRole: (id: string, userId: string, role: 'admin' | 'member') =>
    request<{ ok: boolean; role: string }>(`/api/groups/${id}/members`, { method: 'PATCH', body: JSON.stringify({ userId, role }) }),
  groupLeave: (id: string) =>
    request<{ ok: boolean; dissolved: boolean; newOwner?: string }>(`/api/groups/${id}`, { method: 'DELETE' }),
  /** per-user chat state — WhatsApp style, only affects the caller's own view */
  groupChatState: (id: string, action: 'clear' | 'delete') =>
    request<{ ok: boolean; action: string }>(`/api/groups/${id}/chat-state`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  /* ---------- notifications ---------- */
  notifications: (unreadOnly?: boolean) =>
    request<{ notifications: AppNotification[]; unread: number }>(`/api/notifications${unreadOnly ? '?unreadOnly=1' : ''}`),
  markNotifications: (payload: { ids?: string[]; all?: boolean }) =>
    request<{ ok: boolean; unread: number }>('/api/notifications', { method: 'POST', body: JSON.stringify(payload) }),

  /* ---------- ads (serving + USER CAMPAIGNS) ---------- */
  ads: (placement: string, exclude?: string[]) => {
    const q = new URLSearchParams({ placement })
    if (exclude?.length) q.set('exclude', exclude.join(','))
    return request<{ ads: AdItem[]; enabled: boolean; chatAd?: { firstAfter: number; interval: number } }>(
      `/api/ads?${q.toString()}`
    )
  },
  adEvent: (id: string, action: 'impression' | 'click', viewerKey?: string) =>
    request<{ ok: boolean; counted?: boolean }>(`/api/ads/${id}/${action}`, {
      method: 'POST',
      body: JSON.stringify({ viewerKey: viewerKey || undefined }),
    }),
  adAnalytics: () =>
    request<{
      totals: { impressions: number; clicks: number; ctr: number; spend: number; activeCampaigns: number; campaigns: number }
      campaigns: Array<{
        id: string
        title: string
        status: string
        placements: string
        budget: number
        totalCost: number
        impressions: number
        clicks: number
        ctr: number
        startsAt: string | null
        endsAt: string | null
        createdAt: string
        rejectionReason: string | null
        last14Days: { impressions: number; clicks: number }
      }>
      daily: Array<{ day: string; impressions: number; clicks: number }>
    }>('/api/ads/analytics'),
  adPackages: () => request<{ packages: AdPackageItem[] }>('/api/ads/packages'),
  adCampaigns: () =>
    request<{ campaigns: AdCampaignItem[]; payments: Array<{ id: string; status: string; amount: number; isTest: boolean; createdAt: string }> }>(
      '/api/ads/campaigns'
    ),
  adCampaignCreate: (payload: {
    title: string
    body?: string
    imageUrl?: string
    mediaKind?: 'image' | 'video'
    linkUrl?: string
    placements?: string[]
    packageId: string
    budget?: number
    clientKey?: string
  }) =>
    request<{
      ok: boolean
      campaign: { id: string; title: string; totalCost: number }
      paymentId: string
      amount: number
      provider: 'stripe' | 'sandbox'
      isTest: boolean
      checkoutUrl: string | null
    }>('/api/ads/campaigns', { method: 'POST', body: JSON.stringify(payload) }),

  /* ---------- CALL AI ---------- */
  aiChat: (payload: { conversationId?: string; text: string }) =>
    request<{
      conversationId: string
      userMessage: AiMsg
      reply: AiMsg
      voiceReplies: boolean
      usageLeft: number
    }>('/api/ai/chat', { method: 'POST', body: JSON.stringify(payload) }),
  aiConversations: () => request<{ conversations: AiConversationItem[] }>('/api/ai/conversations'),
  aiConversation: (id: string) => request<{ conversation: { id: string; title: string; messages: AiMsg[] } }>(`/api/ai/conversations/${id}`),
  aiDeleteConversation: (id: string) => request<{ ok: boolean }>(`/api/ai/conversations/${id}`, { method: 'DELETE' }),
  aiImage: (payload: { prompt: string; conversationId?: string }) =>
    request<{ ok: boolean; mediaId: string; url: string; prompt: string; conversationId?: string }>('/api/ai/image', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  aiSpeak: (text: string, init?: { signal?: AbortSignal }) =>
    request<{ ok: boolean; mediaId: string; url: string }>('/api/ai/speak', {
      method: 'POST',
      body: JSON.stringify({ text }),
      signal: init?.signal,
    }),
  aiTranscribe: async (blob: Blob) => {
    const form = new FormData()
    form.append('file', blob, 'speech.webm')
    return request<{ ok: boolean; text: string }>('/api/ai/transcribe', { method: 'POST', body: form })
  },
  aiVision: (mediaId: string, question: string) =>
    request<{ ok: boolean; reply: string }>('/api/ai/vision', { method: 'POST', body: JSON.stringify({ mediaId, question }) }),
  aiUsage: () =>
    request<{
      usage: { text: number; image: number; voice: number }
      limits: { text: number; image: number; voice: number; voiceReplies: boolean; imageGen: boolean }
      provider: { name: string; model: string }
    }>('/api/ai/usage'),

  /* ---------- admin ---------- */
  adminSettings: () => request<{ settings: Record<string, unknown> }>('/api/admin/settings'),
  adminSaveSettings: (key: string, value: unknown) =>
    request<{ ok: boolean }>('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ key, value }) }),
  adminSmtpTest: (config?: Record<string, unknown>, to?: string) =>
    request<{ ok: boolean; to?: string; message?: string }>('/api/admin/settings/smtp/test', {
      method: 'POST',
      body: JSON.stringify({ config, to }),
    }),
  /** Admin OTP tools: connection checks + send a real test OTP to a phone number. */
  adminOtpTest: (body: {
    mode: 'connect' | 'deliver'
    phone?: string
    channel?: 'auto' | 'sms' | 'whatsapp'
    config?: Record<string, unknown>
  }) =>
    request<{
      mode?: string
      ok: boolean
      sandbox?: boolean
      channel?: string
      phone?: string
      error?: string
      message?: string
      results?: Record<string, { ok: boolean; error?: string }>
    }>('/api/admin/otp/test', { method: 'POST', body: JSON.stringify(body) }),
  /** Verify a Google Sign-In Client ID (live probe against Google). */
  adminGoogleTest: (clientId?: string) =>
    request<{ ok: boolean; configured: boolean; message: string; origins?: string[] }>(
      '/api/admin/google/test',
      { method: 'POST', body: JSON.stringify({ clientId }) }
    ),
  /** TCP-reachability test for TURN/STUN servers (stored or given ones). */
  adminCallsTest: (servers?: Array<{ urls?: string | string[]; username?: string; credential?: string }>) =>
    request<{
      ok: boolean
      tested: number
      message: string
      results: Array<{ url: string; host: string; port: number; ok: boolean; latencyMs?: number; error?: string }>
    }>('/api/admin/calls/test', { method: 'POST', body: JSON.stringify({ servers }) }),
  adminUsers: (q?: string) =>
    request<{
      users: Array<{
        id: string
        name: string
        username: string
        phone: string
        email: string | null
        role: string
        blocked: boolean
        createdAt: string
        lastSeen: string
        available: number
        reserved: number
        totalEarned: number
        totalWithdrawn: number
        /** Spendable coin balance (0 when the user has no coin wallet yet). */
        coins: number
      }>
    }>(`/api/admin/users?q=${encodeURIComponent(q || '')}`),
  adminUserAction: (targetId: string, action: string, value?: number, note?: string) =>
    request<{ ok: boolean }>('/api/admin/users', { method: 'POST', body: JSON.stringify({ targetId, action, value, note }) }),
  adminUserCreate: (payload: { name: string; username?: string; phone: string; email?: string; password: string; role: 'user' | 'team' | 'admin' }) =>
    request<{ ok: boolean; user: { id: string; name: string; username: string; phone: string; email: string | null; role: string } }>(
      '/api/admin/users/create',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  adminGifts: () => request<{ gifts: GiftItem[] }>('/api/admin/gifts'),
  adminGiftCreate: (body: { name: string; emoji: string; priceUsd: number; priceCoins?: number; animKind?: string; category?: string }) =>
    request<{ ok: boolean }>('/api/admin/gifts', { method: 'POST', body: JSON.stringify(body) }),
  adminGiftUpdate: (id: string, patch: { priceUsd?: number; priceCoins?: number; active?: boolean }) =>
    request<{ ok: boolean }>('/api/admin/gifts', { method: 'PUT', body: JSON.stringify({ id, ...patch }) }),
  adminGiftDelete: (id: string) => request<{ ok: boolean }>(`/api/admin/gifts?id=${id}`, { method: 'DELETE' }),
  /** Admin adjusts a user's coin balance (credit or debit) — recorded in the coin ledger. */
  adminCoinAdjust: (body: { userId: string; amount: number; note: string }) =>
    request<{ ok: boolean; coinWallet: CoinWalletSnapshot }>('/api/admin/coins/adjust', { method: 'POST', body: JSON.stringify(body) }),
  adminFinance: (filters?: { from?: string; to?: string; purpose?: string; provider?: string; status?: string; userId?: string }) => {
    const qs = new URLSearchParams()
    if (filters?.from) qs.set('from', filters.from)
    if (filters?.to) qs.set('to', filters.to)
    if (filters?.purpose) qs.set('purpose', filters.purpose)
    if (filters?.provider) qs.set('provider', filters.provider)
    if (filters?.status) qs.set('status', filters.status)
    if (filters?.userId) qs.set('userId', filters.userId)
    return request<{ summary: FinanceSummary; transactions: AdminPaymentRow[] }>(`/api/admin/finance?${qs.toString()}`)
  },
  adminBalanceAdjust: (userId: string, amount: number, note?: string) =>
    request<{ ok: boolean }>('/api/admin/finance', { method: 'POST', body: JSON.stringify({ userId, amount, note }) }),
  adminWithdrawals: (status?: string) =>
    request<{ withdrawals: AdminWithdrawalRow[] }>(`/api/admin/withdrawals${status ? `?status=${status}` : ''}`),
  adminWithdrawalReview: (id: string, action: 'under_review' | 'approve' | 'reject' | 'paid', note?: string, transferRef?: string) =>
    request<{ ok: boolean; status: string }>('/api/admin/withdrawals', {
      method: 'POST',
      body: JSON.stringify({ id, action, note, transferRef }),
    }),
  adminModeration: () =>
    request<{
      rooms: Array<{ id: string; title: string; host: string; participants: number; isPaid: boolean; entryFee: number }>,
      lives: Array<{ id: string; title: string; host: string; viewerCount: number; mode: string }>,
      stories: Array<{ id: string; kind: string; user: string; privacy: string }>,
      reports: AdminReportRow[]
    }>('/api/admin/moderation'),
  adminModerate: (type: 'room' | 'live' | 'story' | 'report', id: string, action?: 'resolve' | 'dismiss' | 'ban', note?: string) =>
    request<{ ok: boolean }>('/api/admin/moderation', {
      method: 'POST',
      body: JSON.stringify({ type, id, action, note }),
    }),
  adminBroadcasts: () => request<{ broadcasts: BroadcastRow[] }>('/api/admin/broadcast'),
  adminBroadcast: (title: string, body: string, senderId?: string) =>
    request<{ ok: boolean; broadcastId: string; delivered: number; failed: number; total: number; senderName: string }>('/api/admin/broadcast', {
      method: 'POST',
      body: JSON.stringify({ title, body, senderId }),
    }),
  adminBroadcastRetry: (broadcastId: string) =>
    request<{ ok: boolean; fixed: number; deliveredCount: number; failedCount: number }>('/api/admin/broadcast', {
      method: 'POST',
      body: JSON.stringify({ action: 'retry', broadcastId }),
    }),
  adminAi: () =>
    request<{
      config: Record<string, unknown>
      auth: { googleConfigured: boolean }
      usage: { totals: { text: number; image: number; voice: number }; conversations: number; messages: number }
    }>('/api/admin/ai'),
  adminAiSave: (config: Record<string, unknown>) =>
    request<{ ok: boolean }>('/api/admin/ai', { method: 'PUT', body: JSON.stringify({ config }) }),
  adminAiTest: (payload: { provider: string; model?: string; apiKey?: string; baseUrl?: string }) =>
    request<{ ok: boolean; latencyMs: number; reply?: string; model?: string; error?: string }>('/api/admin/ai/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  adminAds: () =>
    request<{
      ads: Array<{
        id: string
        title: string
        body: string
        imageUrl: string | null
        linkUrl: string | null
        mediaKind: string
        placements: string
        status: string
        isUserAd: boolean
        owner: { id: string; name: string; username: string; email: string | null } | null
        pkg: { id: string; name: string; durationDays: number; priceUsd: number } | null
        budget: number
        totalCost: number
        paymentId: string | null
        rejectionReason: string | null
        impressions: number
        clicks: number
        startsAt: string | null
        endsAt: string | null
        createdAt: string
      }>
    }>('/api/admin/ads'),
  adminAdCreate: (payload: { title: string; body?: string; linkUrl?: string; placements?: string[]; weight?: number }) =>
    request<{ ok: boolean }>('/api/admin/ads', { method: 'POST', body: JSON.stringify(payload) }),
  adminAdUpdate: (id: string, patch: Record<string, unknown>) =>
    request<{ ok: boolean }>('/api/admin/ads', { method: 'PUT', body: JSON.stringify({ id, ...patch }) }),
  adminAdAction: (id: string, action: 'approve' | 'reject' | 'activate' | 'pause' | 'complete', reason?: string) =>
    request<{ ok: boolean; status: string }>('/api/admin/ads', {
      method: 'PUT',
      body: JSON.stringify({ id, action, reason }),
    }),
  adminAdDelete: (id: string) => request<{ ok: boolean }>(`/api/admin/ads?id=${id}`, { method: 'DELETE' }),
  adminAdPackages: () => request<{ packages: Array<{ id: string; name: string; description: string; priceUsd: number; durationDays: number; placements: string; minBudget: number; order: number; active: boolean }> }>(
    '/api/admin/adpackages'
  ),
  adminAdPackageCreate: (payload: Record<string, unknown>) =>
    request<{ ok: boolean }>('/api/admin/adpackages', { method: 'POST', body: JSON.stringify(payload) }),
  adminAdPackageUpdate: (id: string, patch: Record<string, unknown>) =>
    request<{ ok: boolean }>('/api/admin/adpackages', { method: 'PUT', body: JSON.stringify({ id, ...patch }) }),
  adminAdPackageDelete: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/adpackages?id=${id}`, { method: 'DELETE' }),

  /* ---------- push notifications (FCM) ---------- */
  /** Register a web/mobile device token so the backend can target it. */
  pushRegister: (body: { token: string; platform: string }) =>
    request<{ ok: boolean }>('/api/push/register', { method: 'POST', body: JSON.stringify(body) }),
  /** Unregister a device token (e.g. on logout). */
  pushUnregister: (body: { token: string }) =>
    request<{ ok: boolean }>('/api/push/unregister', { method: 'POST', body: JSON.stringify(body) }),
  /** Admin sends a custom push — broadcast or to a single user. */
  adminPush: (body: { title: string; body: string; userId?: string; imageUrl?: string }) =>
    request<{ ok: boolean; sent: number }>('/api/admin/push', { method: 'POST', body: JSON.stringify(body) }),
}
