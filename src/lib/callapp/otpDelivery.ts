import { getSetting } from '@/lib/callapp/server'
import { getSmtpSettings, sendCodeEmail } from '@/lib/callapp/mail'

/**
 * OTP delivery abstraction.
 *
 * Honest design: a free, production-grade SMS OTP service does NOT exist.
 *   - Twilio, Vonage, MessageBird are all paid.
 *   - Carrier email-to-SMS gateways are unreliable and blocked by most carriers.
 *
 * So we never fake an SMS. The chain is:
 *   1. If a real SMS provider is configured in admin → send real SMS.
 *      Twilio and Vonage are supported. Both have free trial credits but
 *      eventually cost money; the admin must enter their own credentials.
 *   2. Else, if WhatsApp Business Cloud API credentials are configured,
 *      send the code as a WhatsApp text message (free for first 1,000
 *      conversations/month; requires Meta Business verification).
 *   3. Else, fall back to SANDBOX mode: the code is returned to the caller
 *      so the UI can display it in a clearly marked yellow banner.
 *      This is honest — we surface the code on screen with a banner that
 *      says "configure an SMS provider for production".
 *
 * Email OTP reuses the existing SMTP abstraction in mail.ts (admin → SMTP).
 * When SMTP is not configured, email codes fall back to the same sandbox
 * behaviour.
 */

export type OtpChannel = 'sms' | 'whatsapp' | 'email' | 'sandbox'

export interface OtpDeliveryConfig {
  /** which SMS gateway to use, if any */
  smsProvider: 'none' | 'twilio' | 'vonage'
  /** Twilio credentials */
  twilioAccountSid?: string
  twilioAuthToken?: string
  twilioFromNumber?: string
  /** Vonage / Nexmo credentials */
  vonageApiKey?: string
  vonageApiSecret?: string
  vonageFromNumber?: string
  /** WhatsApp Cloud API (Meta) — access token + phone number ID */
  whatsappApiKey?: string
  whatsappPhoneNumberId?: string
  whatsappFromNumber?: string
}

export interface OtpSendResult {
  /** how the code was actually delivered */
  channel: OtpChannel
  /** true when we could not deliver through a real channel — code shown in UI */
  sandbox: boolean
  /** the code itself; only present when sandbox=true */
  code?: string
  /** provider error surfaced to admin logs (never to the user) */
  error?: string
}

const DEFAULT_CONFIG: OtpDeliveryConfig = { smsProvider: 'none' }

export async function getOtpConfig(): Promise<OtpDeliveryConfig> {
  return getSetting<OtpDeliveryConfig>('otp', DEFAULT_CONFIG)
}

/** Mask sensitive parts of the config so the admin GET endpoint never leaks them. */
export function maskOtpConfig(cfg: OtpDeliveryConfig): OtpDeliveryConfig {
  const mask = (v?: string) => (v ? (v.length > 6 ? `${v.slice(0, 3)}••••${v.slice(-2)}` : '••••') : '')
  return {
    ...cfg,
    twilioAuthToken: cfg.twilioAuthToken ? mask(cfg.twilioAuthToken) : undefined,
    vonageApiSecret: cfg.vonageApiSecret ? mask(cfg.vonageApiSecret) : undefined,
    whatsappApiKey: cfg.whatsappApiKey ? mask(cfg.whatsappApiKey) : undefined,
  }
}

/**
 * Merge incoming PUT body into existing config — but never overwrite a secret
 * with a masked placeholder. (Same pattern as mergeAiConfig for AI keys.)
 */
export function mergeOtpConfig(
  incoming: Partial<OtpDeliveryConfig>,
  existing: OtpDeliveryConfig
): OtpDeliveryConfig {
  const out: OtpDeliveryConfig = { ...existing }
  for (const k of Object.keys(incoming) as (keyof OtpDeliveryConfig)[]) {
    const v = incoming[k]
    if (v === undefined) continue
    if (typeof v === 'string' && v.includes('••')) continue // masked placeholder
    ;(out as Record<keyof OtpDeliveryConfig, unknown>)[k] = v
  }
  return out
}

const OTP_BODY = (code: string) =>
  `Your CALL verification code is ${code}. It expires in 5 minutes. Do not share this code with anyone.`

/** Normalize a phone number for the provider APIs (E.164 with leading +). */
function e164(phone: string): string {
  const d = phone.replace(/\D/g, '')
  return d.startsWith('00') ? `+${d.slice(2)}` : d.startsWith('+') ? phone : `+${d}`
}

/* ------------------------------------------------------------------ */
/*  Provider senders — shared by the user auth flow and the admin      */
/*  connection/delivery tests. Each returns an honest result and      */
/*  NEVER throws (so the auth flow can fall back to the next channel). */
/* ------------------------------------------------------------------ */

type ProviderResult = { ok: true } | { ok: false; error: string }

async function sendViaTwilio(
  cfg: OtpDeliveryConfig,
  to: string,
  body: string
): Promise<ProviderResult> {
  try {
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${cfg.twilioAccountSid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization:
            'Basic ' +
            Buffer.from(`${cfg.twilioAccountSid}:${cfg.twilioAuthToken}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          From: cfg.twilioFromNumber as string,
          To: to,
          Body: body,
        }),
      }
    )
    if (!res.ok) {
      const txt = await res.text().catch(() => '')
      return { ok: false, error: `Twilio ${res.status}: ${txt.slice(0, 200)}` }
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: `Twilio: ${(e as Error).message}` }
  }
}

async function sendViaVonage(
  cfg: OtpDeliveryConfig,
  to: string,
  body: string
): Promise<ProviderResult> {
  try {
    const res = await fetch('https://rest.nexmo.com/sms/json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: cfg.vonageApiKey,
        api_secret: cfg.vonageApiSecret,
        from: cfg.vonageFromNumber,
        to: to.replace('+', ''),
        text: body,
      }),
    })
    if (!res.ok) return { ok: false, error: `Vonage HTTP ${res.status}` }
    const json = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ status?: string; 'error-text'?: string }>
    }
    const status = json.messages?.[0]?.status
    if (status !== '0') {
      return {
        ok: false,
        error: `Vonage: ${json.messages?.[0]?.['error-text'] || 'unknown error'}`,
      }
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: `Vonage: ${(e as Error).message}` }
  }
}

async function sendViaWhatsapp(
  cfg: OtpDeliveryConfig,
  to: string,
  body: string
): Promise<ProviderResult> {
  try {
    const res = await fetch(
      `https://graph.facebook.com/v20.0/${cfg.whatsappPhoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.whatsappApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: to.replace('+', ''),
          type: 'text',
          text: { body },
        }),
      }
    )
    if (!res.ok) {
      const txt = await res.text().catch(() => '')
      return { ok: false, error: `WhatsApp ${res.status}: ${txt.slice(0, 200)}` }
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: `WhatsApp: ${(e as Error).message}` }
  }
}

/* ------------------------------------------------------------------ */
/*  Admin test helpers (used by /api/admin/otp/test)                    */
/* ------------------------------------------------------------------ */

export interface OtpConnectResult {
  twilio?: { ok: boolean; error?: string }
  vonage?: { ok: boolean; error?: string }
  whatsapp?: { ok: boolean; error?: string }
}

/**
 * Validate provider credentials WITHOUT sending a message (admin "Test
 * connection" button). Only providers whose fields are present are checked.
 *  - Twilio: GET /Accounts/{sid}.json with basic auth (401 = bad credentials)
 *  - Vonage: GET account balance with key/secret
 *  - WhatsApp: GET the phone-number node with the access token
 */
export async function testOtpConnection(cfg: OtpDeliveryConfig): Promise<OtpConnectResult> {
  const out: OtpConnectResult = {}
  const withTimeout = (p: Promise<Response>, ms = 10_000) => {
    return Promise.race([
      p,
      new Promise<Response>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)),
    ])
  }

  if (cfg.twilioAccountSid && cfg.twilioAuthToken) {
    try {
      const res = await withTimeout(
        fetch(`https://api.twilio.com/2010-04-01/Accounts/${cfg.twilioAccountSid}.json`, {
          headers: {
            Authorization:
              'Basic ' +
              Buffer.from(`${cfg.twilioAccountSid}:${cfg.twilioAuthToken}`).toString('base64'),
          },
        })
      )
      out.twilio = res.ok
        ? { ok: true }
        : { ok: false, error: `HTTP ${res.status} (check SID / auth token)` }
    } catch (e) {
      out.twilio = { ok: false, error: (e as Error).message }
    }
  }

  if (cfg.vonageApiKey && cfg.vonageApiSecret) {
    try {
      const res = await withTimeout(
        fetch(
          `https://rest.nexmo.com/account/get-balance?api_key=${encodeURIComponent(
            cfg.vonageApiKey
          )}&api_secret=${encodeURIComponent(cfg.vonageApiSecret)}`
        )
      )
      out.vonage = res.ok
        ? { ok: true }
        : { ok: false, error: `HTTP ${res.status} (check API key / secret)` }
    } catch (e) {
      out.vonage = { ok: false, error: (e as Error).message }
    }
  }

  if (cfg.whatsappApiKey && cfg.whatsappPhoneNumberId) {
    try {
      const res = await withTimeout(
        fetch(`https://graph.facebook.com/v20.0/${cfg.whatsappPhoneNumberId}`, {
          headers: { Authorization: `Bearer ${cfg.whatsappApiKey}` },
        })
      )
      if (res.ok) {
        out.whatsapp = { ok: true }
      } else {
        const txt = await res.text().catch(() => '')
        out.whatsapp = { ok: false, error: `HTTP ${res.status}: ${txt.slice(0, 160)}` }
      }
    } catch (e) {
      out.whatsapp = { ok: false, error: (e as Error).message }
    }
  }

  return out
}

/**
 * Deliver one real test OTP through the requested channel with NO sandbox
 * fallback — the admin gets an honest success/failure plus the provider's
 * own error text. Used only by the admin "Send test OTP" tool.
 */
export async function deliverTestOtp(
  cfg: OtpDeliveryConfig,
  phone: string,
  code: string,
  channel: 'auto' | 'sms' | 'whatsapp' = 'auto'
): Promise<{ ok: boolean; channel: 'sms' | 'whatsapp'; error?: string }> {
  const to = e164(phone)
  const body = `CALL test: your verification code is ${code}. (Admin test message)`

  if (channel === 'sms' || (channel === 'auto' && cfg.smsProvider !== 'none')) {
    if (cfg.smsProvider === 'twilio') {
      const r = await sendViaTwilio(cfg, to, body)
      if (r.ok) return { ok: true, channel: 'sms' }
      if (channel === 'sms') return { ok: false, channel: 'sms', error: r.error }
    } else if (cfg.smsProvider === 'vonage') {
      const r = await sendViaVonage(cfg, to, body)
      if (r.ok) return { ok: true, channel: 'sms' }
      if (channel === 'sms') return { ok: false, channel: 'sms', error: r.error }
    }
    if (channel === 'sms') {
      return { ok: false, channel: 'sms', error: 'SMS provider is not fully configured.' }
    }
  }

  if (channel === 'whatsapp' || channel === 'auto') {
    const r = await sendViaWhatsapp(cfg, to, body)
    if (r.ok) return { ok: true, channel: 'whatsapp' }
    return { ok: false, channel: 'whatsapp', error: r.error }
  }

  return { ok: false, channel: 'sms', error: 'No delivery channel is configured.' }
}

/**
 * Send a phone OTP via the best available channel.
 * Never throws — falls back to sandbox on any error so the auth flow never dead-ends.
 */
export async function sendOtp(phone: string, code: string): Promise<OtpSendResult> {
  const cfg = await getOtpConfig()
  const to = e164(phone)

  // 1. Twilio
  if (cfg.smsProvider === 'twilio' && cfg.twilioAccountSid && cfg.twilioAuthToken && cfg.twilioFromNumber) {
    const r = await sendViaTwilio(cfg, to, OTP_BODY(code))
    if (r.ok) return { channel: 'sms', sandbox: false }
    console.error('[otp] Twilio send failed, falling back:', r.error)
  }

  // 2. Vonage / Nexmo
  if (
    cfg.smsProvider === 'vonage' &&
    cfg.vonageApiKey &&
    cfg.vonageApiSecret &&
    cfg.vonageFromNumber
  ) {
    const r = await sendViaVonage(cfg, to, OTP_BODY(code))
    if (r.ok) return { channel: 'sms', sandbox: false }
    console.error('[otp] Vonage send failed, falling back:', r.error)
  }

  // 3. WhatsApp Cloud API (Meta)
  if (cfg.whatsappApiKey && cfg.whatsappPhoneNumberId) {
    const r = await sendViaWhatsapp(cfg, to, OTP_BODY(code))
    if (r.ok) return { channel: 'whatsapp', sandbox: false }
    console.error('[otp] WhatsApp send failed, falling back:', r.error)
  }

  // 4. Sandbox — code shown in UI with a clear banner
  return { channel: 'sandbox', sandbox: true, code }
}

/**
 * Send an email OTP. Reuses the existing SMTP settings (admin → SMTP).
 * Falls back to sandbox when SMTP is not configured or sending fails.
 */
export async function sendEmailOtp(
  email: string,
  code: string,
  purpose: 'verify' | 'reset'
): Promise<OtpSendResult> {
  const smtp = await getSmtpSettings()
  if (smtp) {
    try {
      await sendCodeEmail(smtp, email, purpose, code)
      return { channel: 'email', sandbox: false }
    } catch (e) {
      console.error('[otp] Email send failed, falling back:', (e as Error).message)
    }
  }
  return { channel: 'sandbox', sandbox: true, code }
}
