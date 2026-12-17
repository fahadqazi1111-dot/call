'use client'

/**
 * CALL offline engine — native app (Capacitor) only.
 *
 * WhatsApp-like offline behaviour for in.callapp.app:
 *  - Previously loaded chats, contacts, the signed-in profile and every
 *    opened conversation's messages are mirrored into IndexedDB so they
 *    survive app restarts and are readable with zero connectivity.
 *  - Messages composed while offline go to a persistent OUTBOX (with the
 *    media blob for voice/photo/video) and are flushed automatically when
 *    the connection returns — conflict-safe (dedupe against what the server
 *    already stored) and never pretending to be delivered (the UI keeps a
 *    clock icon on queued bubbles).
 *
 * On the WEBSITE this whole module is a no-op (isNativeApp() === false):
 * no offline UI, no caching behaviour, no outbox — the browser version
 * keeps its normal online-only behaviour.
 */

import type { ChatSummary, ContactItem, Me, Message } from './types'

const DB_NAME = 'call-offline'
const DB_VERSION = 1
const KV = 'kv'
const MSGS = 'messages'
const OUTBOX = 'outbox'

/** True when running inside the CALL Android/iOS app (Capacitor WebView).
 *  Checks the Capacitor bridge AND the app user agent — the UA stays
 *  reliable even in old app builds / while the site-served bridge
 *  fallback (/call-app-bridge.js) is still loading. */
export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false
  const Cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
  if (Cap?.isNativePlatform?.()) return true
  if (typeof navigator === 'undefined') return false
  return /CallApp\/\d/.test(navigator.userAgent)
}

/* ------------------------------------------------------------------ */
/* IndexedDB — tiny promise wrapper (no dependencies)                 */
/* ------------------------------------------------------------------ */

let dbPromise: Promise<IDBDatabase> | null = null

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV)
      if (!db.objectStoreNames.contains(MSGS)) db.createObjectStore(MSGS, { keyPath: 'peerId' })
      if (!db.objectStoreNames.contains(OUTBOX)) db.createObjectStore(OUTBOX, { keyPath: 'tempId' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDB()
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode)
    const req = fn(t.objectStore(store))
    req.onsuccess = () => resolve(req.result as T)
    req.onerror = () => reject(req.error)
  })
}

/* ------------------------------------------------------------------ */
/* Cached snapshot shapes                                             */
/* ------------------------------------------------------------------ */

export interface CachedConversation {
  peerId: string
  peer: Me
  messages: Message[]
  at: number
}

export interface OutboxItem {
  tempId: string
  peerId: string
  peerName: string
  type: 'text' | 'voice' | 'image' | 'video'
  /** text content (for text) — unused for media types */
  content: string
  /** media blob for voice/image/video — IndexedDB stores Blobs natively */
  blob?: Blob
  ext?: string
  durationSec?: number
  disappearing?: 'off' | '24h' | 'once'
  createdAt: number
  tries: number
}

/* ------------------------------------------------------------------ */
/* kv helpers (me)                                                     */
/* ------------------------------------------------------------------ */

export async function cacheMe(me: Me | null): Promise<void> {
  if (!isNativeApp() || !me) return
  try {
    await tx<void>(KV, 'readwrite', (s) => s.put(me, 'me'))
  } catch {}
}

export async function getCachedMe(): Promise<Me | null> {
  if (!isNativeApp()) return null
  try {
    return ((await tx<Me | undefined>(KV, 'readonly', (s) => s.get('me'))) as Me) ?? null
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* chats / contacts                                                    */
/* ------------------------------------------------------------------ */

export async function cacheChats(chats: ChatSummary[]): Promise<void> {
  if (!isNativeApp()) return
  try {
    await tx<void>(KV, 'readwrite', (s) => s.put(chats, 'chats'))
  } catch {}
}

export async function getCachedChats(): Promise<ChatSummary[]> {
  if (!isNativeApp()) return []
  try {
    return ((await tx<ChatSummary[]>(KV, 'readonly', (s) => s.get('chats'))) as ChatSummary[]) ?? []
  } catch {
    return []
  }
}

export async function cacheContacts(contacts: ContactItem[]): Promise<void> {
  if (!isNativeApp()) return
  try {
    await tx<void>(KV, 'readwrite', (s) => s.put(contacts, 'contacts'))
  } catch {}
}

export async function getCachedContacts(): Promise<ContactItem[]> {
  if (!isNativeApp()) return []
  try {
    return ((await tx<ContactItem[]>(KV, 'readonly', (s) => s.get('contacts'))) as ContactItem[]) ?? []
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ */
/* conversation messages                                              */
/* ------------------------------------------------------------------ */

export async function cacheConversation(peerId: string, peer: Me, messages: Message[]): Promise<void> {
  if (!isNativeApp()) return
  try {
    await tx<void>(MSGS, 'readwrite', (s) => s.put({ peerId, peer, messages, at: Date.now() } satisfies CachedConversation))
  } catch {}
}

export async function getCachedConversation(peerId: string): Promise<CachedConversation | null> {
  if (!isNativeApp()) return null
  try {
    return ((await tx<CachedConversation>(MSGS, 'readonly', (s) => s.get(peerId))) as CachedConversation) ?? null
  } catch {
    return null
  }
}

/** Best-effort cleanup when the user logs out (offline data must not leak). */
export async function wipeOfflineCache(): Promise<void> {
  if (!isNativeApp()) return
  try {
    await tx(KV, 'readwrite', (s) => s.clear())
    await tx(MSGS, 'readwrite', (s) => s.clear())
    await tx(OUTBOX, 'readwrite', (s) => s.clear())
  } catch {}
}

/* ------------------------------------------------------------------ */
/* outbox (messages composed offline)                                 */
/* ------------------------------------------------------------------ */

export async function getOutbox(): Promise<OutboxItem[]> {
  if (!isNativeApp()) return []
  try {
    const all = (await tx<OutboxItem[]>(OUTBOX, 'readonly', (s) => s.getAll())) as OutboxItem[]
    return (all ?? []).sort((a, b) => a.createdAt - b.createdAt)
  } catch {
    return []
  }
}

export async function enqueueOutbox(item: OutboxItem): Promise<void> {
  if (!isNativeApp()) return
  try {
    await tx<void>(OUTBOX, 'readwrite', (s) => s.put(item))
  } catch {}
}

export async function removeFromOutbox(tempId: string): Promise<void> {
  if (!isNativeApp()) return
  try {
    await tx<void>(OUTBOX, 'readwrite', (s) => s.delete(tempId))
  } catch {}
}

/** All queued messages for one peer (to render the pending bubbles at boot). */
export async function getOutboxForPeer(peerId: string): Promise<OutboxItem[]> {
  const all = await getOutbox()
  return all.filter((i) => i.peerId === peerId)
}
