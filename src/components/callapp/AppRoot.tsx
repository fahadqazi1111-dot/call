'use client'

import { useEffect } from 'react'
import { Loader2 } from 'lucide-react'
import { useApp, bindGlobalSocketHandlers } from '@/lib/callapp/store'
import { socketClient } from '@/lib/callapp/socket'
import { callManager } from '@/lib/callapp/callManager'
import { soundKit } from '@/lib/callapp/sound'
import { api } from '@/lib/callapp/api'
import {
  initFirebaseMessaging,
  registerServiceWorker,
  requestNotificationPermission,
} from '@/lib/callapp/firebaseClient'
import { Toaster, toast } from 'sonner'
import { useUrlRouter } from '@/lib/callapp/urlRouter'
import { SplashScreen } from './SplashScreen'
import { OnboardingScreen } from './OnboardingScreen'
import { AuthScreen } from './AuthScreen'
import { ChatsTab } from './ChatsTab'
import { ChatScreen } from './ChatScreen'
import { CallsTab } from './CallsTab'
import { RoomsTab } from './RoomsTab'
import { LiveTab } from './LiveTab'
import { ContactsTab } from './ContactsTab'
import { ProfileTab } from './ProfileTab'
import { TabBar } from './TabBar'
import { CallOverlay } from './CallOverlay'
import { DesktopShell } from './DesktopShell'
import { AuthBranding } from './AuthBranding'
import { StoryComposer } from './StoryComposer'
import { AiScreen } from './AiScreen'
import { WalletScreen } from './WalletScreen'
import { CoinStoreScreen } from './CoinStoreScreen'
import { AdsScreen } from './AdsScreen'
import { NotificationCenter } from './NotificationCenter'
import { AdminPanel } from './AdminPanel'
import { BattleInviteBridge } from './BattleInviteUI'
import { ConferenceInviteUI, ConferenceComposerSheet } from './ConferenceUI'
import { useIsDesktop } from './useMediaQuery'

let handlersBound = false

/** Global overlay host: renders store-driven overlays above any layout. */
function OverlayHost() {
  const overlay = useApp((s) => s.overlay)
  const setOverlay = useApp((s) => s.setOverlay)
  if (!overlay) return null
  return (
    <>
      {overlay === 'ai' && <AiScreen onClose={() => setOverlay(null)} />}
      {overlay === 'wallet' && <WalletScreen onClose={() => setOverlay(null)} />}
      {overlay === 'coin-store' && <CoinStoreScreen onClose={() => setOverlay(null)} />}
      {overlay === 'ads' && <AdsScreen onClose={() => setOverlay(null)} />}
      {overlay === 'notifications' && <NotificationCenter onClose={() => setOverlay(null)} />}
      {overlay === 'admin' && <AdminPanel onClose={() => setOverlay(null)} />}
      {overlay === 'story-composer' && <StoryComposer onClose={() => setOverlay(null)} />}
    </>
  )
}

/** Notification deep-links: open a room / live from the notification center. */
function DeepLinkHandler() {
  useEffect(() => {
    const openRoom = () => useApp.getState().setTab('rooms')
    const openLive = () => useApp.getState().setTab('live')
    window.addEventListener('call:open-room', openRoom)
    window.addEventListener('call:open-live', openLive)
    return () => {
      window.removeEventListener('call:open-room', openRoom)
      window.removeEventListener('call:open-live', openLive)
    }
  }, [])
  return null
}

export function AppRoot() {
  const phase = useApp((s) => s.phase)
  const tab = useApp((s) => s.tab)
  const openPeerId = useApp((s) => s.openPeerId)
  const call = useApp((s) => s.call)
  const me = useApp((s) => s.me)
  const staffView = useApp((s) => s.staffView)
  const splashEnabled = useApp((s) => s.splashEnabled)
  const isDesktop = useIsDesktop()

  // Sync browser URL with app state (so refresh/back/forward work)
  useUrlRouter()

  useEffect(() => {
    if (!handlersBound) {
      handlersBound = true
      bindGlobalSocketHandlers()
      // browsers suspend WebAudio until the first user gesture — without
      // this, gift animations would be silent for passive viewers
      soundKit.installUnlock()
      callManager.setToast((msg, opts) => {
        const kind = opts?.kind ?? 'info'
        const description = opts?.description
        if (kind === 'error') toast.error(msg, { description })
        else if (kind === 'warning') toast.warning(msg, { description })
        else toast.info(msg, { description })
      })
      callManager.setRefresh(() => {
        void useApp.getState().loadCalls()
        void useApp.getState().loadChats()
      })
      socketClient.on('disconnect', () => {
        if (useApp.getState().me) toast.warning('Connection lost — reconnecting…')
      })
    }
  }, [])

  // keep chats list fresh periodically
  useEffect(() => {
    if (!me) return
    const t = window.setInterval(() => {
      void useApp.getState().loadChats()
    }, 20000)
    return () => window.clearInterval(t)
  }, [me])

  /* ---------- FCM: register the SW, init messaging, and push the
   * device token to the backend so the user can receive pushes.
   * Everything is best-effort and must NEVER block the app load:
   *   - Service worker + token request are deferred 3s after login.
   *   - If Firebase isn't configured by an admin, the helpers no-op.
   *   - If the user denies notification permission, we silently move on.
   *
   * CALL native app (Capacitor — in.callapp.app): the web Push API does
   * NOT work inside Android/iOS WebViews, so we use the native
   * @capacitor/push-notifications plugin instead. The FCM token comes
   * from the NATIVE Firebase config (google-services.json /
   * GoogleService-Info.plist in the app repo) and is registered through
   * the same api.pushRegister — auth header travels with it because this
   * is plain site JS running inside the app's WebView.
   */
  useEffect(() => {
    if (!me) return
    let cancelled = false
    const run = async () => {
      try {
        // Native app bridge — WebView push (service worker) doesn't work.
        const Cap = (window as unknown as {
          Capacitor?: {
            isNativePlatform?: () => boolean
            getPlatform?: () => string
            Plugins?: {
              PushNotifications?: {
                register: () => Promise<void>
                addListener: (ev: string, cb: (data: unknown) => void) => void
              }
            }
          }
        }).Capacitor
        if (Cap?.isNativePlatform?.()) {
          const Push = Cap.Plugins?.PushNotifications
          if (!Push) return
          const platform = Cap.getPlatform?.() === 'ios' ? 'ios' : 'android'
          await new Promise<void>((resolve) => {
            let settled = false
            const done = () => {
              if (!settled) {
                settled = true
                resolve()
              }
            }
            Push.addListener('registration', (data) => {
              const token = (data as { value?: string })?.value || ''
              if (token && !cancelled) {
                api.pushRegister({ token, platform }).catch(() => {})
              }
              done()
            })
            Push.addListener('registrationError', () => done())
            setTimeout(done, 15000) // never block login flow
            Push.register().catch(done)
          })
          return
        }
        const cfg = await api.authConfig()
        if (cancelled || !cfg.firebaseEnabled || !cfg.firebase) return
        await initFirebaseMessaging(cfg.firebase)
        if (cancelled) return
        await registerServiceWorker()
        if (cancelled) return
        // Give the rest of the app a moment to settle before prompting.
        await new Promise((r) => setTimeout(r, 3000))
        if (cancelled) return
        const token = await requestNotificationPermission()
        if (cancelled || !token) return
        await api.pushRegister({ token, platform: 'web' })
      } catch {
        // Push is best-effort; never surface an error to the user.
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [me])

  const isStaff = !!me && (me.role === 'admin' || me.role === 'team')
  const inMain = phase === 'main' && !!me
  const inConsole = inMain && isStaff && staffView === 'console'

  /* ---------- staff console: admin/team land here straight after login ---------- */
  if (inConsole) {
    return (
      <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-white">
        <AdminPanel mode="console" />
        {call && <CallOverlay state={call} />}
        <Toaster position="top-center" richColors />
      </div>
    )
  }

  /* ---------- splash / boot: full-bleed, every device ----------
   * 'splash' shows the animated logo (when enabled); 'boot' is the neutral
   * white state used while the session is validated with the splash disabled —
   * never navy, never the get-started screens. */
  if (phase === 'splash' || phase === 'boot') {
    const visuals = phase === 'splash' && splashEnabled !== false
    return (
      <div
        className={`splash-shell relative h-[100dvh] w-full overflow-hidden ${visuals ? 'bg-dark-grad' : 'bg-white'}`}
      >
        {visuals ? (
          <SplashScreen />
        ) : (
          <div className="flex h-full w-full items-center justify-center" role="status" aria-label="Loading CALL">
            <Loader2 className="animate-spin text-cbrand" size={30} />
          </div>
        )}
        {call && <CallOverlay state={call} />}
        <Toaster position="top-center" richColors />
      </div>
    )
  }

  /* ---------- desktop / tablet: WhatsApp-Web style shell ---------- */
  if (isDesktop && inMain) {
    return (
      <div className="relative h-[100dvh] w-full overflow-hidden">
        <DesktopShell />
        <OverlayHost />
        <BattleInviteBridge />
        <ConferenceInviteUI />
        <ConferenceComposerSheet />
        {call && <CallOverlay state={call} />}
        <Toaster position="bottom-right" richColors />
      </div>
    )
  }

  /* ---------- desktop / tablet: onboarding & login, full-viewport split ---------- */
  if (isDesktop) {
    return (
      <div className="relative h-[100dvh] w-full overflow-hidden">
        <div className="grid h-full w-full grid-rows-[minmax(0,1fr)] grid-cols-1 bg-white md:grid-cols-[minmax(300px,44%)_1fr] lg:grid-cols-[minmax(0,1fr)_minmax(500px,640px)]">
          <AuthBranding />
          <div className="relative h-full min-h-0">
            {phase === 'auth' ? <AuthScreen /> : <OnboardingScreen />}
            {call && <CallOverlay state={call} />}
          </div>
        </div>
        <Toaster position="top-center" richColors />
      </div>
    )
  }

  /* ---------- mobile: original phone layout ---------- */
  return (
    <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-white">
      {inMain ? (
        <>
          <div className="flex-1 overflow-hidden">
            {tab === 'chats' && <ChatsTab />}
            {tab === 'calls' && <CallsTab />}
            {tab === 'rooms' && <RoomsTab />}
            {tab === 'live' && <LiveTab />}
            {tab === 'contacts' && <ContactsTab />}
            {tab === 'profile' && <ProfileTab />}
          </div>
          {openPeerId && <ChatScreen peerId={openPeerId} />}
          <TabBar />
        </>
      ) : phase === 'auth' ? (
        <AuthScreen />
      ) : (
        <OnboardingScreen />
      )}

      <OverlayHost />
      <BattleInviteBridge />
      <ConferenceInviteUI />
      <ConferenceComposerSheet />
      <DeepLinkHandler />
      {call && <CallOverlay state={call} />}
      <Toaster position="top-center" richColors />
    </div>
  )
}
