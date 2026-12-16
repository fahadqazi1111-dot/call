import { NextResponse } from 'next/server'
import { getSetting } from '@/lib/callapp/server'

/**
 * GET /api/config — public, unauthenticated app configuration.
 *  - splashEnabled: the admin can toggle the native-style splash screen.
 *  - iceServers: admin-configured TURN/STUN servers (Admin panel → APIs &
 *    connections → Calling). TURN credentials are inherently client-visible
 *    in any WebRTC app, so exposing them here is by design. An empty list
 *    means "use the build-time defaults".
 */
export async function GET() {
  const app = await getSetting<{ splashEnabled: boolean }>('app', { splashEnabled: true })
  const calls = await getSetting<{
    maxConferenceParticipants?: number
    iceServers?: Array<{ urls?: string | string[]; username?: string; credential?: string }>
  }>('calls', {})
  const iceServers = Array.isArray(calls.iceServers)
    ? calls.iceServers.filter(
        (s) => s && (Array.isArray(s.urls) ? s.urls.length > 0 : typeof s.urls === 'string' && !!s.urls)
      )
    : []
  return NextResponse.json({
    splashEnabled: app.splashEnabled !== false,
    iceServers: iceServers.length ? iceServers : null,
  })
}
