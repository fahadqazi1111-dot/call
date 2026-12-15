'use client'

import { X, WifiOff } from 'lucide-react'
import { useApp } from '@/lib/callapp/store'
import { isNativeApp } from '@/lib/callapp/native'

/**
 * WhatsApp-style offline strip — CALL native app only.
 *
 *  - Appears automatically when the internet connection is unavailable.
 *  - Small, clean, does not block the interface.
 *  - X button dismisses it for THIS outage (no repeated nagging).
 *  - Disappears automatically when connectivity is restored.
 */
export function OfflineBanner() {
  const offline = useApp((s) => s.offline)
  const dismissed = useApp((s) => s.offlineBannerDismissed)
  const dismiss = useApp((s) => s.dismissOfflineBanner)

  if (!isNativeApp() || !offline || dismissed) return null

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-0 top-0 z-[100] flex items-center justify-center gap-2 bg-[#47526B] px-3 py-[7px] text-white shadow-[0_2px_10px_rgba(8,15,35,0.35)] pt-[max(env(safe-area-inset-top),7px)]"
    >
      <WifiOff size={13} className="flex-none opacity-90" aria-hidden="true" />
      <p className="min-w-0 truncate text-[12.5px] font-semibold">Cannot connect to the internet</p>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss connection warning"
        className="ml-1 flex h-6 w-6 flex-none items-center justify-center rounded-full transition hover:bg-white/15"
      >
        <X size={13} />
      </button>
    </div>
  )
}
