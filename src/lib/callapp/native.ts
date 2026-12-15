'use client'

/**
 * Native-app (Capacitor) integration helpers for the CALL WebView.
 *
 * Everything here is a no-op on the website — the features below are part
 * of the native app experience only:
 *  - offline detection (window online/offline + Capacitor Network plugin)
 *  - offline service-worker registration (app shell from cache)
 *  - push-notification tap deep links (NativeAppBridge plugin)
 */

import { isNativeApp } from './offline'

/* ------------------------------------------------------------------ */
/* Capacitor bridge types (subset — the site runs inside the WebView)  */
/* ------------------------------------------------------------------ */

interface CapacitorNetworkPlugin {
  getStatus: () => Promise<{ connected: boolean }>
  addListener: (ev: string, cb: (state: { connected: boolean }) => void) => { remove: () => void }
}

interface NativeAppBridgePlugin {
  getLaunchData?: () => Promise<Record<string, string> | null>
  addListener?: (ev: string, cb: (data: Record<string, string>) => void) => { remove: () => void }
}

function cap(): {
  isNativePlatform?: () => boolean
  getPlatform?: () => string
  Plugins?: {
    Network?: CapacitorNetworkPlugin
    NativeAppBridge?: NativeAppBridgePlugin
    App?: { addListener: (ev: string, cb: (data: unknown) => void) => { remove: () => void } }
  }
} | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { Capacitor?: never }).Capacitor
}

export { isNativeApp }

export function isIosApp(): boolean {
  return !!cap()?.isNativePlatform?.() && cap()?.getPlatform?.() === 'ios'
}

/* ------------------------------------------------------------------ */
/* Offline service worker (app shell from cache)                       */
/* ------------------------------------------------------------------ */

let swRegistered = false

/** Register the offline app-shell SW — native app only, once per session. */
export async function registerOfflineServiceWorker(): Promise<void> {
  if (!isNativeApp() || swRegistered) return
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  swRegistered = true
  try {
    await navigator.serviceWorker.register('/call-offline-sw.js', { scope: '/' })
  } catch {
    // Old WebView or storage issues — the native offline error page still
    // covers first-launch-offline cases.
    swRegistered = false
  }
}

/* ------------------------------------------------------------------ */
/* Connectivity monitoring                                             */
/* ------------------------------------------------------------------ */

export type NetListener = (online: boolean) => void

const netListeners = new Set<NetListener>()

function emitNet(online: boolean) {
  netListeners.forEach((l) => {
    try {
      l(online)
    } catch {}
  })
}

/**
 * Start monitoring connectivity (native app only):
 *  1. window online/offline events (fires in the Android/iOS WebView)
 *  2. Capacitor Network plugin (survives WebView event quirks)
 * The listener also fires once with the current state at attach time.
 */
export function attachNetListener(listener: NetListener): () => void {
  netListeners.add(listener)
  if (netListeners.size === 1) {
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    const Network = cap()?.Plugins?.Network
    if (Network?.addListener) {
      try {
        Network.addListener('networkStatusChange', (state) => emitNet(!!state.connected))
      } catch {}
    }
  }
  // current state
  const Network = cap()?.Plugins?.Network
  if (Network?.getStatus) {
    Network.getStatus()
      .then((s) => {
        if (netListeners.has(listener)) listener(!!s.connected)
      })
      .catch(() => {})
  } else {
    listener(navigator.onLine !== false)
  }
  return () => {
    netListeners.delete(listener)
    if (netListeners.size === 0) {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }
}

function onOnline() {
  emitNet(true)
}
function onOffline() {
  emitNet(false)
}

/* ------------------------------------------------------------------ */
/* Reachability probe (true "has internet", not just "has wifi")        */
/* ------------------------------------------------------------------ */

export async function probeReachable(timeoutMs = 5000): Promise<boolean> {
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), timeoutMs)
    const res = await fetch('/favicon.ico', { method: 'GET', cache: 'no-store', signal: ctrl.signal })
    clearTimeout(t)
    return res.ok || res.status === 304
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------ */
/* Push notification tap deep-link (NativeAppBridge plugin)             */
/* ------------------------------------------------------------------ */

export interface PushTapData {
  refType?: string
  peerId?: string
  refId?: string
  url?: string
  [k: string]: unknown
}

/** Payload from the notification tap that launched/resumed the app (or null). */
export async function getNativeLaunchData(): Promise<PushTapData | null> {
  if (!isNativeApp()) return null
  const bridge = cap()?.Plugins?.NativeAppBridge
  if (!bridge?.getLaunchData) return null
  try {
    const data = await bridge.getLaunchData()
    return (data as PushTapData) ?? null
  } catch {
    return null
  }
}

/** Live notification taps while the app is open/resumed. */
export function onNativePushTap(cb: (data: PushTapData) => void): () => void {
  if (!isNativeApp()) return () => {}
  const bridge = cap()?.Plugins?.NativeAppBridge
  if (!bridge?.addListener) return () => {}
  try {
    const h = bridge.addListener('pushTap', (data) => cb((data as PushTapData) ?? {}))
    return () => {
      try {
        h.remove()
      } catch {}
    }
  } catch {
    return () => {}
  }
}
