import { NextResponse } from 'next/server'
import { rateLimit } from '@/lib/callapp/server'

/**
 * POST /api/push/report
 *
 * Diagnostics endpoint for the CALL native apps (Android/iOS Capacitor
 * wrapper — PushRegistrar.java / PushRegistrar.swift):
 *   { seen: 1 }              — app alive presence ping (every ~5 min)
 *   { error: "native: ..." } — push pipeline failure report (throttled client-side)
 *
 * Design notes:
 *  - No auth: reports can happen pre-login (e.g. notification permission
 *    denied on first launch). Server-side rate limit keeps abuse in check.
 *  - Log-only: no DB rows — pure observability in server logs.
 *  - 404-safe by contract: the native layer treats any failure silently
 *    (throttled), so this endpoint can never break the app.
 */
export async function POST(req: Request) {
  if (!rateLimit('push:report', 240, 60_000)) {
    return NextResponse.json({ ok: false }, { status: 429 })
  }
  try {
    const body = (await req.json().catch(() => ({}))) as {
      seen?: number | boolean
      error?: string
    }
    if (body.error) {
      const err = String(body.error).slice(0, 300)
      console.warn(`[push/report] ${err}`)
    } else if (body.seen) {
      console.log('[push/report] native app seen')
    }
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ ok: true })
  }
}
