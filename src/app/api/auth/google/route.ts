import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import {
  signToken,
  getSetting,
  ensureWallet,
  publicUser,
  rateLimit,
  signGooglePendingToken,
  isPlaceholderPhone,
} from '@/lib/callapp/server'
import { sendWelcomeToUser } from '@/lib/callapp/official'

interface GoogleTokenInfo {
  aud?: string
  sub?: string
  email?: string
  email_verified?: string | boolean
  name?: string
  picture?: string
  error_description?: string
}

/**
 * POST { credential } — Google Identity Services ID token.
 *
 * Two outcomes:
 *  1) Returning user with an OTP-verified phone (matched by googleId or
 *     verified email): logs in immediately, returns a login token.
 *  1b) Returning user WITHOUT a verified phone (admin-provisioned
 *     placeholder number): NO session — returns a link-mode `googlePendingToken`
 *     carrying linkUserId; the user must add & verify a real phone number
 *     before /api/auth/otp/verify attaches it and returns a session.
 *  2) New Google identity: we do NOT create the account here. Instead we
 *     mint a short-lived, HMAC-signed `googlePendingToken` carrying the
 *     verified Google identity (googleId, email, name, emailVerified,
 *     avatarUrl) and return `{ googlePending: true, googlePendingToken,
 *     googleInfo }`. The client then routes the user to the phone-OTP step;
 *     /api/auth/otp/verify consumes the OTP + pending token and creates the
 *     User row with the real verified phone number — no fake phones, no
 *     account-creation bypass.
 */
export async function POST(req: Request) {
  try {
    const body = await req.json()
    const credential = String(body.credential || '')
    if (!credential) return NextResponse.json({ error: 'credential required' }, { status: 400 })
    if (!rateLimit('google:global', 60, 60_000)) {
      return NextResponse.json({ error: 'Too many attempts, try again shortly' }, { status: 429 })
    }

    const authCfg = await getSetting<{ googleClientId?: string }>('auth', {})
    if (!authCfg.googleClientId) {
      return NextResponse.json(
        { error: 'Google sign-in is not configured yet. An admin must set the Google Client ID.' },
        { status: 400 }
      )
    }

    const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`)
    if (!res.ok) return NextResponse.json({ error: 'Google token rejected' }, { status: 401 })
    const info = (await res.json()) as GoogleTokenInfo
    if (info.error_description) return NextResponse.json({ error: 'Google token rejected' }, { status: 401 })
    if (info.aud !== authCfg.googleClientId) {
      return NextResponse.json({ error: 'Google token audience mismatch' }, { status: 401 })
    }
    if (!info.sub) return NextResponse.json({ error: 'Google token missing subject' }, { status: 401 })

    const email = info.email?.toLowerCase() ?? null
    const emailVerified = email ? info.email_verified === 'true' || info.email_verified === true : false

    // 1) match by googleId, 2) by verified email — both are returning users.
    let user = await db.user.findUnique({ where: { googleId: info.sub } })
    if (!user && email) user = await db.user.findUnique({ where: { email } })
    if (user) {
      if (user.blocked) return NextResponse.json({ error: 'This account is blocked' }, { status: 403 })

      // MANDATORY PHONE VERIFICATION — link mode.
      // An account whose phone was never OTP-verified (admin-provisioned
      // accounts carry placeholder numbers like "0000000002") does NOT get
      // a session from Google alone. The user must add AND verify a real
      // phone number first — exactly like a fresh Google signup. The signed
      // pending token carries linkUserId so /api/auth/otp/verify updates
      // THIS user's phone instead of creating a second account.
      if (isPlaceholderPhone(user.phone)) {
        const linkEmail = user.email || email || ''
        const googlePendingToken = signGooglePendingToken({
          googleId: info.sub,
          email: linkEmail,
          name: user.name,
          emailVerified: user.emailVerified || emailVerified,
          avatarUrl: user.avatarUrl,
          linkUserId: user.id,
        })
        return NextResponse.json({
          ok: true,
          googlePending: true,
          linkMode: true,
          googlePendingToken,
          googleInfo: {
            name: user.name,
            email: linkEmail,
            avatarUrl: user.avatarUrl,
          },
        })
      }

      // Existing user with a verified phone — log them in directly.
      // Link their googleId if missing.
      if (!user.googleId) {
        user = await db.user.update({ where: { id: user.id }, data: { googleId: info.sub } })
      }
      await db.user.update({ where: { id: user.id }, data: { lastSeen: new Date() } })
      await ensureWallet(user.id)
      return NextResponse.json({ ok: true, token: signToken(user.id), user: publicUser(user) })
    }

    // 3) New Google identity — DO NOT create the account yet.
    //    Mint a 10-minute pending token; the client must complete phone OTP
    //    before /api/auth/otp/verify creates the User row.
    const name = (info.name || (email ? email.split('@')[0] : 'CALL user')).slice(0, 40)
    const avatarUrl = info.picture || null
    const googlePendingToken = signGooglePendingToken({
      googleId: info.sub,
      email: email || '',
      name,
      emailVerified,
      avatarUrl,
    })
    return NextResponse.json({
      ok: true,
      googlePending: true,
      googlePendingToken,
      googleInfo: { name, email: email || '', avatarUrl },
    })
  } catch {
    return NextResponse.json({ error: 'Google sign-in failed' }, { status: 500 })
  }
}
