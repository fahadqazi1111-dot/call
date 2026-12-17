'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { AnimatePresence, motion, type Variants } from 'framer-motion'
import { CallWordmark } from './CallLogo'
import { LegalFooter } from './LegalFooter'
import { PhoneField } from './PhoneField'
import { parseSmartPhone } from '@/lib/callapp/phone'
import {
  AuthBackdrop,
  ErrorBanner,
  MethodSwitch,
  ModeSwitch,
  OtpBoxes,
  PhoneChip,
  SandboxBanner,
} from './auth-ui'
import {
  CheckCircle2,
  ChevronLeft,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Lock,
  Mail,
  Phone,
  ShieldCheck,
  Smartphone,
  User,
  XCircle,
} from 'lucide-react'
import { api, setToken } from '@/lib/callapp/api'
import { useApp } from '@/lib/callapp/store'
import { ensureAppBridge, isCallAppUA } from '@/lib/callapp/native'

type Step = 'start' | 'otp' | 'forgot' | 'reset' | 'google' | 'google_phone' | 'google_otp'
type Mode = 'login' | 'signup'

interface GoogleInfo {
  name: string
  email: string
  avatarUrl?: string | null
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Depth of each step in the auth flow — used ONLY to pick the slide
 *  direction of the step transition (deeper = forward, shallower = back). */
const STEP_DEPTH: Record<Step, number> = {
  start: 0,
  otp: 1,
  forgot: 1,
  google: 1,
  google_phone: 2,
  reset: 2,
  google_otp: 3,
}

const stepVariants: Variants = {
  enter: (dir: number) => ({ opacity: 0, x: 28 * dir }),
  center: { opacity: 1, x: 0 },
  exit: (dir: number) => ({ opacity: 0, x: -20 * dir }),
}

/** Turn "Ayesha Siddiqui" into "ayeshasiddiqui" — a username suggestion. */
function suggestUsername(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 16)
}

function GoogleG({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  )
}

interface GsiWindow {
  google?: {
    accounts: {
      id: {
        initialize: (cfg: { client_id: string; callback: (r: { credential: string }) => void }) => void
        renderButton: (el: HTMLElement, opts: Record<string, unknown>) => void
      }
    }
  }
}

/* ================= shared bits ================= */

function FieldLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-2 block text-[13px] font-semibold text-[#42506B]">
      {children}
    </label>
  )
}

function VerifiedPill({ label }: { label: string }) {
  return (
    <span className="flex items-center gap-1 rounded-full border border-[#12B76A]/25 bg-[#EDFAF3] px-2 py-0.5 text-[11px] font-bold text-[#067647]">
      <CheckCircle2 size={12} /> {label}
    </span>
  )
}

/* ================= username field with live availability ================= */

function UsernameField({
  value,
  onChange,
  autoFocus,
}: {
  value: string
  onChange: (v: string) => void
  autoFocus?: boolean
}) {
  const [status, setStatus] = useState<'idle' | 'checking' | 'ok' | 'bad'>('idle')
  const [msg, setMsg] = useState('')

  useEffect(() => {
    const v = value.trim().toLowerCase()
    const t = window.setTimeout(async () => {
      if (!v) {
        setStatus('idle')
        setMsg('')
        return
      }
      if (v.length < 3) {
        setStatus('bad')
        setMsg('At least 3 characters')
        return
      }
      setStatus('checking')
      try {
        const res = await api.usernameCheck(v)
        if (res.available) {
          setStatus('ok')
          setMsg(`@${v} is available`)
        } else {
          setStatus('bad')
          setMsg(res.reason || `@${v} is taken`)
        }
      } catch {
        setStatus('idle')
        setMsg('')
      }
    }, 400)
    return () => window.clearTimeout(t)
  }, [value])

  return (
    <div>
      <FieldLabel>
        Username <span className="font-normal text-cmut">(unique handle — optional)</span>
      </FieldLabel>
      <div className="relative">
        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[15px] font-bold text-cmut">@</span>
        <input
          className="app-input w-full has-icon has-trailing"
          placeholder="yourname"
          value={value}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={20}
          onChange={(e) => onChange(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
          onKeyDown={(e) => {
            if (e.key === ' ') e.preventDefault()
          }}
          autoFocus={autoFocus}
        />
        <span className="absolute right-4 top-1/2 -translate-y-1/2">
          {status === 'checking' && <Loader2 size={17} className="animate-spin text-cmut" />}
          {status === 'ok' && <CheckCircle2 size={17} className="text-[#067647]" />}
          {status === 'bad' && <XCircle size={17} className="text-cred" />}
        </span>
      </div>
      {msg && (
        <p className={`mt-1.5 text-xs ${status === 'bad' ? 'text-cred' : status === 'ok' ? 'text-[#067647]' : 'text-cmut'}`}>
          {msg}
        </p>
      )}
      <p className="mt-1 text-[11px] leading-4 text-[#9AA8C7]">
        3–20 characters · lowercase letters, numbers, underscore · leave empty and we&apos;ll generate one
      </p>
    </div>
  )
}

/* ================= main auth screen ================= */

export function AuthScreen() {
  const loginSuccess = useApp((s) => s.loginSuccess)

  const [mode, setMode] = useState<Mode>('login')
  const [step, setStep] = useState<Step>('start')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // shared
  const [country, setCountry] = useState('+92')
  const [otp, setOtp] = useState('')
  const [devCode, setDevCode] = useState('')
  const [resendIn, setResendIn] = useState(0)
  const [showPw, setShowPw] = useState(false)
  const [showPw2, setShowPw2] = useState(false)
  const resendTimer = useRef<number | null>(null)

  // login: explicit Email / Phone method toggle (default Phone) + identifier
  const [loginMethod, setLoginMethod] = useState<'phone' | 'email'>('phone')
  const [identifier, setIdentifier] = useState('')
  const idDigits = identifier.replace(/\D/g, '')
  const [password, setPassword] = useState('')

  // signup (unified — phone always required, email optional)
  const [phone, setPhone] = useState('')
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [usernameTouched, setUsernameTouched] = useState(false)
  const [signupEmail, setSignupEmail] = useState('')
  const [signupPassword, setSignupPassword] = useState('')

  // signup: phone OTP inline verification
  const [phoneCode, setPhoneCode] = useState('')
  const [phoneDevCode, setPhoneDevCode] = useState('')
  const [phoneSandbox, setPhoneSandbox] = useState(false)
  const [phoneSent, setPhoneSent] = useState(false)
  const [phoneVerified, setPhoneVerified] = useState(false)
  const [phoneResendIn, setPhoneResendIn] = useState(0)

  // signup: email OTP inline verification (only when email provided)
  const [emailCode, setEmailCode] = useState('')
  const [emailDevCode, setEmailDevCode] = useState('')
  const [emailSandbox, setEmailSandbox] = useState(false)
  const [emailSent, setEmailSent] = useState(false)
  const [emailVerified, setEmailVerified] = useState(false)
  const [emailResendIn, setEmailResendIn] = useState(0)

  // signup: terms
  const [termsAgreed, setTermsAgreed] = useState(false)

  // forgot / reset password
  const [resetEmail, setResetEmail] = useState('')
  const [resetCode, setResetCode] = useState('')
  const [resetDevCode, setResetDevCode] = useState('')
  const [resetPw, setResetPw] = useState('')
  const [resetDelivered, setResetDelivered] = useState(false)
  const [resetResendIn, setResetResendIn] = useState(0)

  // google signup (deferred): Google identity is verified, but a real phone
  // number + OTP must still be collected BEFORE the account is created.
  const [googlePendingToken, setGooglePendingToken] = useState('')
  const [googleInfo, setGoogleInfo] = useState<GoogleInfo | undefined>(undefined)
  /** link mode = an EXISTING account (admin-provisioned, placeholder phone)
   *  must add & verify a real phone before Google login completes. */
  const [googleLinkMode, setGoogleLinkMode] = useState(false)
  const [googlePhone, setGooglePhone] = useState('')
  const [googleCode, setGoogleCode] = useState('')
  const [googleDevCode, setGoogleDevCode] = useState('')
  const [googleSandbox, setGoogleSandbox] = useState(false)
  const [googleSent, setGoogleSent] = useState(false)
  const [googleResendIn, setGoogleResendIn] = useState(0)

  const googleHostRef = useRef<HTMLDivElement>(null)
  // CALL native app (Capacitor) — GIS ki jagah NATIVE account picker
  const [nativeGoogleClientId, setNativeGoogleClientId] = useState('')

  // shared countdown timer for login OTP
  useEffect(() => {
    if (resendIn <= 0) return
    resendTimer.current = window.setTimeout(() => setResendIn((s) => s - 1), 1000)
    return () => {
      if (resendTimer.current) window.clearTimeout(resendTimer.current)
    }
  }, [resendIn])

  // countdown for signup phone resend
  useEffect(() => {
    if (phoneResendIn <= 0) return
    const t = window.setTimeout(() => setPhoneResendIn((s) => s - 1), 1000)
    return () => window.clearTimeout(t)
  }, [phoneResendIn])

  // countdown for signup email resend
  useEffect(() => {
    if (emailResendIn <= 0) return
    const t = window.setTimeout(() => setEmailResendIn((s) => s - 1), 1000)
    return () => window.clearTimeout(t)
  }, [emailResendIn])

  // reset password resend countdown
  useEffect(() => {
    if (resetResendIn <= 0) return
    const t = window.setTimeout(() => setResetResendIn((s) => s - 1), 1000)
    return () => window.clearTimeout(t)
  }, [resetResendIn])

  // countdown for google signup phone resend
  useEffect(() => {
    if (googleResendIn <= 0) return
    const t = window.setTimeout(() => setGoogleResendIn((s) => s - 1), 1000)
    return () => window.clearTimeout(t)
  }, [googleResendIn])

  /**
   * WhatsApp-style smart phone resolution: the raw input (local "03325601…",
   * international "+92…"/"0092…", or a manually retyped dial code) is parsed
   * against the selected country and reduced to the exact E.164 digits the
   * backend stores — trunk "0" never duplicates, the country code never
   * doubles, and the picker auto-switches when a full international number
   * is typed. See lib/callapp/phone.ts.
   */
  const signupPhone = () => parseSmartPhone(phone, country).e164
  const loginPhone = () => parseSmartPhone(identifier, country).e164
  const activePhone = mode === 'signup' ? signupPhone() : loginPhone()
  const googleFullPhone = () => parseSmartPhone(googlePhone, country).e164

  const goStart = () => {
    setError('')
    setStep('start')
  }

  /* ---------- phone OTP (LOGIN only) ---------- */
  /* Login phone OTP uses /api/auth/verify which auto-creates a new account
     when the phone is unknown — preserved as a fast signup shortcut. */

  const requestOtp = async (fullPhone: string, resend = false) => {
    setBusy(true)
    setError('')
    try {
      const res = await api.requestOtp(fullPhone)
      setDevCode(res.devCode || '')
      setResendIn(30)
      if (!resend) setStep('otp')
      if (res.sandbox && res.code) {
        toast.info('Sandbox mode — code shown in the panel below.')
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const verifyOtp = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await api.verifyOtp(activePhone, otp)
      if (res.needName) {
        setStep('otp')
        setError('No account exists with this number. Use the Sign up tab to create one.')
        return
      }
      if (res.token && res.user) loginSuccess(res.token, res.user)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /* ---------- login submit (email or phone) ---------- */

  const submitLogin = () => {
    if (loginMethod === 'email') {
      if (!EMAIL_RE.test(identifier.trim()) || !password) return
      setBusy(true)
      setError('')
      api
        .passwordLogin(identifier.trim().toLowerCase(), password)
        .then((res) => loginSuccess(res.token, res.user))
        .catch((e) => setError((e as Error).message))
        .finally(() => setBusy(false))
    } else {
      if (idDigits.length < 7) return
      void requestOtp(loginPhone())
    }
  }

  /* ---------- signup: phone OTP inline verification ---------- */

  const sendPhoneCode = async (resend = false) => {
    const p = signupPhone()
    if (p.replace(/\D/g, '').length < 7) {
      toast.error('Enter a valid phone number first')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.requestOtp(p)
      setPhoneDevCode(res.devCode || '')
      setPhoneSandbox(Boolean(res.sandbox))
      setPhoneSent(true)
      setPhoneVerified(false)
      setPhoneCode('')
      setPhoneResendIn(60)
      if (res.sandbox) {
        toast.info('Sandbox mode — phone code is shown below.')
      } else {
        toast.success(`Code sent to ${p}`)
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const verifyPhoneCode = async () => {
    if (phoneCode.length !== 6) {
      toast.error('Enter the 6-digit code')
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.verifyPhoneOtp(signupPhone(), phoneCode)
      setPhoneVerified(true)
      setPhoneDevCode('')
      toast.success('Phone number verified')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /* ---------- signup: email OTP inline verification ---------- */

  const sendEmailCode = async (resend = false) => {
    const e = signupEmail.trim().toLowerCase()
    if (!EMAIL_RE.test(e)) {
      toast.error('Enter a valid email first')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.emailRequestCode(e, 'verify')
      setEmailDevCode(res.devCode || '')
      setEmailSandbox(Boolean(res.sandbox))
      setEmailSent(true)
      setEmailVerified(false)
      setEmailCode('')
      setEmailResendIn(60)
      if (res.sandbox) {
        toast.info('Sandbox mode — email code is shown below.')
      } else {
        toast.success(`Code emailed to ${e}`)
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const verifyEmailCode = async () => {
    if (emailCode.length !== 6) {
      toast.error('Enter the 6-digit code')
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.emailVerify(signupEmail.trim().toLowerCase(), emailCode)
      setEmailVerified(true)
      setEmailDevCode('')
      toast.success('Email verified')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /* ---------- signup: create account ---------- */

  const emailProvided = EMAIL_RE.test(signupEmail.trim())
  const phoneInputReady = name.trim().length >= 2 && phone.replace(/\D/g, '').length >= 7 && signupPassword.length >= 8
  const needEmailVerify = emailProvided
  const canCreateAccount =
    phoneInputReady &&
    phoneVerified &&
    (!needEmailVerify || emailVerified) &&
    termsAgreed &&
    !busy

  const submitSignup = async () => {
    if (!canCreateAccount) {
      if (!termsAgreed) toast.error('Please accept the Terms and Privacy Policy first')
      else if (!phoneVerified) toast.error('Verify your phone number first')
      else if (needEmailVerify && !emailVerified) toast.error('Verify your email first')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.passwordRegister({
        name: name.trim(),
        phone: signupPhone(),
        email: emailProvided ? signupEmail.trim().toLowerCase() : undefined,
        password: signupPassword,
        username: username.trim().toLowerCase() || undefined,
        phoneVerified: true,
        emailVerified: emailProvided ? true : undefined,
      })
      if (res.token) {
        if (res.user) {
          loginSuccess(res.token, res.user)
        } else {
          setToken(res.token)
          const me = await api.me()
          loginSuccess(res.token, me.user)
        }
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /* ---------- forgot / reset password ---------- */

  const submitForgot = async (resend = false) => {
    setBusy(true)
    setError('')
    try {
      const res = await api.passwordForgot(resetEmail.trim().toLowerCase())
      setResetDevCode(res.devCode ?? '')
      setResetDelivered(res.delivered)
      setResetResendIn(45)
      if (!resend) setStep('reset')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const submitReset = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await api.passwordReset(resetEmail.trim().toLowerCase(), resetCode, resetPw)
      if (res.token && res.user) loginSuccess(res.token, res.user)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /* ---------- google ---------- */

  const onGoogleCredential = useCallback(
    async (credential: string) => {
      setBusy(true)
      setError('')
      try {
        const res = await api.googleSignIn(credential)
        if (res.googlePending) {
          // New Google user — needs phone OTP before account creation.
          // (linkMode: existing account with a never-verified placeholder
          // phone — needs phone OTP before LOGIN completes.)
          // Stash the signed pending token + Google profile, route to phone step.
          setGooglePendingToken(res.googlePendingToken || '')
          setGoogleInfo(res.googleInfo)
          setGoogleLinkMode(Boolean(res.linkMode))
          setGooglePhone('')
          setGoogleCode('')
          setGoogleDevCode('')
          setGoogleSandbox(false)
          setGoogleSent(false)
          setGoogleResendIn(0)
          setStep('google_phone')
        } else if (res.token && res.user) {
          // Returning user — already has an account, log in immediately.
          loginSuccess(res.token, res.user)
        } else {
          setError('Google sign-in could not be completed. Please try again.')
          setStep('start')
        }
      } catch (e) {
        setError((e as Error).message)
        setStep('start')
      } finally {
        setBusy(false)
      }
    },
    [loginSuccess]
  )

  /* ---------- google signup: phone OTP ---------- */
  // The Google identity is verified, but the account is NOT created until
  // the user proves control of a real phone number. The signed
  // `googlePendingToken` is sent alongside the OTP code to
  // /api/auth/otp/verify, which creates the User row server-side.

  const sendGooglePhoneCode = async () => {
    const p = googleFullPhone()
    if (p.replace(/\D/g, '').length < 7) {
      toast.error('Enter a valid phone number first')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.requestOtp(p)
      setGoogleDevCode(res.devCode || '')
      setGoogleSandbox(Boolean(res.sandbox))
      setGoogleSent(true)
      setGoogleCode('')
      setGoogleResendIn(60)
      setStep('google_otp')
      if (res.sandbox) {
        toast.info('Sandbox mode — phone code is shown below.')
      } else {
        toast.success(`Code sent to ${p}`)
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const verifyGooglePhoneCode = async () => {
    if (googleCode.length !== 6) {
      toast.error('Enter the 6-digit code')
      return
    }
    if (!googlePendingToken) {
      toast.error('Your Google session expired. Please sign in with Google again.')
      setStep('google')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.verifyPhoneOtp(googleFullPhone(), googleCode, googlePendingToken)
      if ((res.created || res.linked) && res.token && res.user) {
        // created → brand-new account; linked → existing account that just
        // attached its first verified phone. Either way: session starts now.
        loginSuccess(res.token, res.user)
      } else if (res.verified) {
        // Verified but no account created — shouldn't happen here, but guard.
        toast.success('Phone verified')
      } else {
        setError('Could not complete signup. Please try again.')
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const cancelGoogleSignup = () => {
    setGooglePendingToken('')
    setGoogleInfo(undefined)
    setGoogleLinkMode(false)
    setGooglePhone('')
    setGoogleCode('')
    setGoogleDevCode('')
    setGoogleSandbox(false)
    setGoogleSent(false)
    setGoogleResendIn(0)
    setError('')
    setStep('start')
  }

  /* ---------- google (native app bridge) ----------
     CALL app (in.callapp.app — Capacitor) ke andar Google Identity
     Services ka account picker WebView mein theek nahi chalta. Native app
     mein window.Capacitor.Plugins.NativeGoogleSignIn (Java/Swift plugin)
     Google ka system account picker kholta hai aur wahi idToken deta hai
     jo /api/auth/google par { credential } ke saath jata hai — flow (phone
     OTP waghera) bilkul same rehta hai. Browser mein ye branch kabhi nahi
     chalti (isNativePlatform false). */
  const nativeGoogleSignIn = async () => {
    if (!nativeGoogleClientId) return
    try {
      const Cap = (
        window as unknown as {
          Capacitor?: {
            Plugins?: {
              NativeGoogleSignIn?: {
                signIn: (o: { serverClientId: string }) => Promise<{ idToken: string }>
              }
            }
          }
        }
      ).Capacitor
      const plugin = Cap?.Plugins?.NativeGoogleSignIn
      if (!plugin) throw new Error('Google sign-in is not available in this app version. Please update the CALL app to the latest version.')
      const res = await plugin.signIn({ serverClientId: nativeGoogleClientId })
      if (!res?.idToken) throw new Error('Google did not return a sign-in token.')
      await onGoogleCredential(res.idToken)
    } catch (e) {
      const msg = (e as Error).message || ''
      if (msg === 'cancel') return // user ne picker band kiya — koi error nahi
      setError(msg || 'Google sign-in could not be completed. Please try again.')
    }
  }

  useEffect(() => {
    if (step !== 'google') return
    let cancelled = false
    ;(async () => {
      try {
        const cfg = await api.authConfig()
        if (!cfg.googleEnabled) {
          if (!cancelled) {
            setError('Google sign-in is not configured yet. An admin can enable it in the Admin panel (auth.googleClientId).')
          }
          return
        }
        // CALL app (Capacitor WebView) — NEVER the web GIS flow inside the
        // app: the Google popup redirects to accounts.google.com which the
        // WebView opens in the SYSTEM BROWSER, leaving the app stuck on a
        // blank screen. Always the native account picker instead.
        // ensureAppBridge(): v1.6.0+ builds have the bridge injected
        // natively; older installs load the site-served runtime fallback.
        await ensureAppBridge()
        const Cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
        if (Cap?.isNativePlatform?.()) {
          if (!cancelled) setNativeGoogleClientId(String(cfg.googleClientId || ''))
          return
        }
        if (isCallAppUA()) {
          // In the app but the native bridge could not load (very old
          // build) — a clear update hint beats a broken browser redirect.
          if (!cancelled) {
            setError(
              'Google sign-in needs the latest version of the CALL app. Please update the app, or continue with your phone number.'
            )
          }
          return
        }
        // Website — Google Identity Services button
        await new Promise<void>((resolve, reject) => {
          if ((window as GsiWindow).google?.accounts?.id) return resolve()
          const s = document.createElement('script')
          s.src = 'https://accounts.google.com/gsi/client'
          s.async = true
          s.defer = true
          s.onload = () => resolve()
          s.onerror = () => reject(new Error('Could not load Google sign-in'))
          document.head.appendChild(s)
        })
        if (cancelled || !googleHostRef.current) return
        const g = (window as GsiWindow).google
        g?.accounts.id.initialize({
          client_id: cfg.googleClientId as string,
          callback: (r: { credential: string }) => void onGoogleCredential(r.credential),
        })
        if (googleHostRef.current) {
          googleHostRef.current.innerHTML = ''
          g?.accounts.id.renderButton(googleHostRef.current, {
            theme: 'outline',
            size: 'large',
            width: 320,
            text: 'continue_with',
            shape: 'pill',
          })
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [step, onGoogleCredential])

  /* ---------- derived form state ---------- */

  const loginSmartPhone = useMemo(() => parseSmartPhone(identifier, country), [identifier, country])
  const loginEmailReady = EMAIL_RE.test(identifier.trim()) && password.length > 0
  const loginPhoneReady = idDigits.length >= 7
  const loginReady = loginMethod === 'email' ? loginEmailReady : loginPhoneReady

  const resetReady = EMAIL_RE.test(resetEmail.trim())
  const submitResetReady = resetCode.length === 6 && resetPw.length >= 8

  /* ---------- header copy ---------- */

  const header = (() => {
    if (step === 'otp')
      return { t: 'Verify your number', s: `We sent a 6-digit code to ${loginSmartPhone.international}` }
    if (step === 'forgot')
      return { t: 'Reset your password', s: 'Enter your account email — we will send you a 6-digit code.' }
    if (step === 'reset')
      return {
        t: 'Check your email',
        s: `Enter the 6-digit code we sent to ${resetEmail} and pick a new password.`,
      }
    if (step === 'google')
      return { t: 'Continue with Google', s: 'A unique username is created from your Google name automatically.' }
    if (step === 'google_phone')
      return googleLinkMode
        ? {
            t: 'Verify your phone',
            s: 'Add a phone number to finish signing in with Google.',
          }
        : {
            t: 'Verify your phone',
            s: 'Finishing your Google sign-up — enter your phone to receive a code.',
          }
    if (step === 'google_otp')
      return {
        t: 'Enter the code',
        s: `We sent a code to ${parseSmartPhone(googlePhone, country).international}.`,
      }
    return mode === 'login'
      ? { t: 'Welcome back', s: 'Log in with your email or phone number.' }
      : { t: 'Create your account', s: 'Verify your phone (and email) with one-time codes, then pick a password.' }
  })()

  const switchMode = (m: Mode) => {
    setError('')
    setMode(m)
    setStep('start')
  }

  const switchLoginMethod = (m: 'phone' | 'email') => {
    setError('')
    setLoginMethod(m)
    setIdentifier('')
  }

  const openForgot = () => {
    setError('')
    setResetEmail(loginMethod === 'email' ? identifier.trim().toLowerCase() : '')
    setResetCode('')
    setResetDevCode('')
    setResetPw('')
    setStep('forgot')
  }

  const back = () => {
    setError('')
    if (step === 'reset') setStep('forgot')
    else if (step === 'google_otp') setStep('google_phone')
    else if (step === 'google_phone' || step === 'google') cancelGoogleSignup()
    else goStart()
  }

  const showBack = step !== 'start'
  const showTabs = step === 'start'

  // Slide direction for the step transition (presentational only). Computed
  // DURING render (React's adjust-state-on-change pattern) so AnimatePresence
  // receives the final direction in the same commit as the new step key —
  // the exiting step then animates out once and is unmounted cleanly.
  const [prevStep, setPrevStep] = useState<Step>(step)
  const [animDir, setAnimDir] = useState(1)
  if (step !== prevStep) {
    setPrevStep(step)
    setAnimDir(STEP_DEPTH[step] >= STEP_DEPTH[prevStep] ? 1 : -1)
  }

  return (
    <div className="app-scroll absolute inset-0 overflow-y-auto bg-white">
      <div className="relative min-h-full">
        {/* ambient background — desktop panes only (brand glows + faint dot grid) */}
        <AuthBackdrop />

        <div className="relative z-10 mx-auto flex min-h-full w-full max-w-[480px] flex-col px-5 pb-8 pt-14 sm:px-6 md:pb-10 md:pt-10">
          <motion.div
            className="md:my-auto"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: [0.25, 0.46, 0.45, 0.94] }}
          >
            <div className="relative md:rounded-[28px] md:border md:border-white/70 md:bg-white/[0.94] md:p-7 md:shadow-[0_40px_90px_-32px_rgba(14,23,38,0.38),0_4px_16px_-6px_rgba(14,23,38,0.10)] md:ring-1 md:ring-[#0e1726]/[0.04] md:backdrop-blur-xl lg:p-9">
              {/* ---------- header ---------- */}
              <div>
                {showBack && (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.9 }}
                    className="absolute -left-1.5 -top-1.5 z-20 flex h-11 w-11 items-center justify-center rounded-full bg-csoft text-cbrand shadow-[0_2px_8px_rgba(14,23,38,0.08)] transition hover:bg-[#e2e9fb]"
                    onClick={back}
                    aria-label="Back"
                  >
                    <ChevronLeft size={22} />
                  </motion.button>
                )}
                <div className="flex justify-center">
                  <CallWordmark size={40} />
                </div>
                <div className="mt-5">
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={`${mode}-${step}`}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      transition={{ duration: 0.22, ease: 'easeOut' }}
                    >
                      <h1 className="text-center text-[26px] font-extrabold leading-tight tracking-tight text-cink md:text-[28px]">
                        {header.t}
                      </h1>
                      <p className="mt-1.5 text-center text-[14.5px] leading-6 text-cmut">{header.s}</p>
                    </motion.div>
                  </AnimatePresence>
                </div>
              </div>

              {/* ---------- mode switch ---------- */}
              {showTabs && <ModeSwitch mode={mode} onChange={switchMode} />}

              {/* ---------- step content — direction-aware slide + fade ---------- */}
              <AnimatePresence mode="popLayout" custom={animDir} initial={false}>
                <motion.div
                  key={`${mode}-${step}`}
                  custom={animDir}
                  variants={stepVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{ duration: 0.26, ease: [0.25, 0.46, 0.45, 0.94] }}
                >

                  {/* ================= LOGIN ================= */}
                  {step === 'start' && mode === 'login' && (
                    <form className="mt-6" onSubmit={(e) => e.preventDefault()}>
                      {/* method toggle — email / phone */}
                      <MethodSwitch method={loginMethod} onChange={switchLoginMethod} />

                      {loginMethod === 'email' ? (
                        <div className="mt-5">
                          <FieldLabel htmlFor="login-email">Email</FieldLabel>
                          <div className="relative">
                            <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-cmut">
                              <Mail size={18} />
                            </span>
                            <input
                              id="login-email"
                              className="app-input w-full has-icon"
                              inputMode="email"
                              autoCapitalize="none"
                              autoComplete="email"
                              placeholder="you@example.com"
                              value={identifier}
                              onChange={(e) => setIdentifier(e.target.value)}
                              onKeyDown={(e) => e.key === 'Enter' && loginReady && !busy && submitLogin()}
                            />
                          </div>

                          <div className="mt-4">
                            <FieldLabel htmlFor="login-password">Password</FieldLabel>
                            <div className="relative">
                              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-cmut">
                                <Lock size={18} />
                              </span>
                              <input
                                id="login-password"
                                className="app-input w-full has-icon has-trailing"
                                type={showPw ? 'text' : 'password'}
                                autoComplete="current-password"
                                placeholder="Your password"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && loginReady && !busy && submitLogin()}
                              />
                              <button
                                type="button"
                                className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-cmut transition hover:bg-cbg hover:text-cink"
                                onClick={() => setShowPw((v) => !v)}
                                aria-label={showPw ? 'Hide password' : 'Show password'}
                              >
                                {showPw ? <EyeOff size={17} /> : <Eye size={17} />}
                              </button>
                            </div>
                            <div className="flex justify-end">
                              <button
                                type="button"
                                className="inline-flex min-h-11 items-center text-[13px] font-semibold text-cbrand transition hover:underline"
                                onClick={openForgot}
                              >
                                Forgot password?
                              </button>
                            </div>
                          </div>

                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.99 }}
                            className="btn-p mt-3 w-full disabled:opacity-50"
                            disabled={busy || !loginReady}
                            onClick={submitLogin}
                          >
                            {busy ? (
                              <>
                                <Loader2 size={18} className="animate-spin" /> Please wait…
                              </>
                            ) : (
                              'Log in'
                            )}
                          </motion.button>
                        </div>
                      ) : (
                        <div className="mt-5">
                          <FieldLabel>Phone number</FieldLabel>
                          <PhoneField
                            country={country}
                            onCountryChange={setCountry}
                            value={identifier}
                            onChange={setIdentifier}
                            onEnter={() => loginReady && !busy && submitLogin()}
                          />
                          <p className="mt-1.5 text-[11.5px] leading-4 text-[#9AA8C7]">
                            Local or international — e.g. <b>0332 5601789</b> is understood as{' '}
                            <b>+92 332 5601789</b> automatically. We will send you a one-time code to verify your
                            number.
                          </p>

                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.99 }}
                            className="btn-p mt-4 w-full disabled:opacity-50"
                            disabled={busy || !loginReady}
                            onClick={submitLogin}
                          >
                            {busy ? (
                              <>
                                <Loader2 size={18} className="animate-spin" /> Please wait…
                              </>
                            ) : (
                              <>
                                <Phone size={18} /> Send code
                              </>
                            )}
                          </motion.button>
                        </div>
                      )}

                      <div className="my-5 flex items-center gap-3 text-[12.5px] text-cmut">
                        <div className="h-px flex-1 bg-cline" /> or <div className="h-px flex-1 bg-cline" />
                      </div>

                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.98 }}
                        className="flex h-14 w-full items-center justify-center gap-2.5 rounded-2xl border-[1.5px] border-cline bg-white text-[15px] font-bold text-cink shadow-[0_1px_3px_rgba(14,23,38,0.08)] transition hover:border-[#c9d3ec] hover:shadow-[0_8px_20px_-8px_rgba(14,23,38,0.18)]"
                        onClick={() => {
                          setError('')
                          setStep('google')
                        }}
                      >
                        <GoogleG /> Continue with Google
                      </motion.button>

                      <p className="mt-5 text-center text-[11.5px] leading-4 text-[#9AA8C7]">
                        By continuing you agree to CALL&apos;s{' '}
                        <Link
                          href="/legal/terms"
                          className="underline-offset-2 hover:text-cbrand hover:underline"
                        >
                          Terms
                        </Link>{' '}
                        and{' '}
                        <Link
                          href="/legal/privacy"
                          className="underline-offset-2 hover:text-cbrand hover:underline"
                        >
                          Privacy Policy
                        </Link>
                        .
                      </p>
                    </form>
                  )}

                  {/* ================= SIGNUP (unified — phone always, email optional) ================= */}
                  {step === 'start' && mode === 'signup' && (
                    <form className="mt-6" onSubmit={(e) => e.preventDefault()}>
                      {/* Full name */}
                      <FieldLabel htmlFor="signup-name">Full name</FieldLabel>
                      <div className="relative">
                        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-cmut">
                          <User size={18} />
                        </span>
                        <input
                          id="signup-name"
                          className="app-input w-full has-icon"
                          placeholder="Your name"
                          autoComplete="name"
                          value={name}
                          onChange={(e) => {
                            setName(e.target.value)
                            if (!usernameTouched) setUsername(suggestUsername(e.target.value))
                          }}
                        />
                      </div>

                      <div className="mt-4">
                        <UsernameField
                          value={username}
                          onChange={(v) => {
                            setUsernameTouched(true)
                            setUsername(v)
                          }}
                        />
                      </div>

                      {/* Phone (always required) */}
                      <div className="mt-4">
                        <FieldLabel>
                          Phone number <span className="font-normal text-cmut">(required — we verify it)</span>
                        </FieldLabel>
                        <PhoneField
                          country={country}
                          onCountryChange={setCountry}
                          value={phone}
                          onChange={(v) => {
                            setPhone(v)
                            setPhoneVerified(false)
                            setPhoneSent(false)
                          }}
                          placeholder="3XX 1234567"
                        />
                      </div>

                      {/* Email (optional, but if entered, must be verified) */}
                      <div className="mt-3">
                        <FieldLabel htmlFor="signup-email">
                          Email <span className="font-normal text-cmut">(optional — recommended for recovery)</span>
                        </FieldLabel>
                        <div className="relative">
                          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-cmut">
                            <Mail size={18} />
                          </span>
                          <input
                            id="signup-email"
                            className="app-input w-full has-icon"
                            type="email"
                            inputMode="email"
                            autoCapitalize="none"
                            autoComplete="email"
                            placeholder="you@example.com"
                            value={signupEmail}
                            onChange={(e) => {
                              setSignupEmail(e.target.value)
                              setEmailVerified(false)
                              setEmailSent(false)
                            }}
                          />
                        </div>
                      </div>

                      {/* Password */}
                      <div className="mt-3">
                        <FieldLabel htmlFor="signup-password">Password</FieldLabel>
                        <div className="relative">
                          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-cmut">
                            <Lock size={18} />
                          </span>
                          <input
                            id="signup-password"
                            className="app-input w-full has-icon has-trailing"
                            type={showPw ? 'text' : 'password'}
                            autoComplete="new-password"
                            placeholder="At least 8 characters"
                            value={signupPassword}
                            onChange={(e) => setSignupPassword(e.target.value)}
                          />
                          <button
                            type="button"
                            className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-cmut transition hover:bg-cbg hover:text-cink"
                            onClick={() => setShowPw((v) => !v)}
                            aria-label={showPw ? 'Hide password' : 'Show password'}
                          >
                            {showPw ? <EyeOff size={17} /> : <Eye size={17} />}
                          </button>
                        </div>
                      </div>

                      {/* ============ Phone OTP verification (inline) ============ */}
                      <div className="mt-5 rounded-[20px] border border-cline bg-[#F7F9FE] p-4 shadow-[0_1px_2px_rgba(14,23,38,0.04)]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="flex items-center gap-2 text-[13px] font-bold text-cink">
                            <span className="flex h-7 w-7 items-center justify-center rounded-[10px] bg-white text-cbrand shadow-[0_1px_3px_rgba(14,23,38,0.08)]">
                              <Smartphone size={14} />
                            </span>
                            Phone verification
                            {phoneVerified && <VerifiedPill label="Verified" />}
                          </p>
                          {!phoneVerified && (
                            <button
                              type="button"
                              className="inline-flex min-h-11 items-center rounded-full bg-csoft px-4 text-[11.5px] font-bold text-cbrand transition hover:bg-[#e2e9fb] disabled:opacity-50"
                              disabled={busy || phone.replace(/\D/g, '').length < 7 || phoneResendIn > 0}
                              onClick={() => void sendPhoneCode()}
                            >
                              {phoneResendIn > 0
                                ? `Resend in ${phoneResendIn}s`
                                : phoneSent
                                  ? 'Resend code'
                                  : 'Send code'}
                            </button>
                          )}
                        </div>

                        {!phoneVerified && phoneSent && (
                          <div className="mt-3">
                            {phoneSandbox && phoneDevCode && (
                              <SandboxBanner
                                code={phoneDevCode}
                                channel="phone"
                                onFill={() => setPhoneCode(phoneDevCode)}
                              />
                            )}
                            <OtpBoxes value={phoneCode} onChange={setPhoneCode} />
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.99 }}
                              className="btn-p mt-3 w-full disabled:opacity-50"
                              disabled={busy || phoneCode.length < 6}
                              onClick={() => void verifyPhoneCode()}
                            >
                              <ShieldCheck size={16} /> {busy ? 'Verifying…' : 'Verify phone'}
                            </motion.button>
                          </div>
                        )}

                        {!phoneSent && !phoneVerified && (
                          <p className="mt-1 text-[11.5px] leading-4 text-cmut">
                            Tap <b>Send code</b> to receive a 6-digit verification code by SMS (or shown here in
                            sandbox mode when no SMS provider is configured).
                          </p>
                        )}
                      </div>

                      {/* ============ Email OTP verification (inline, only if email provided) ============ */}
                      {emailProvided && (
                        <div className="mt-3 rounded-[20px] border border-cline bg-[#F7F9FE] p-4 shadow-[0_1px_2px_rgba(14,23,38,0.04)]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="flex items-center gap-2 text-[13px] font-bold text-cink">
                              <span className="flex h-7 w-7 items-center justify-center rounded-[10px] bg-white text-cbrand shadow-[0_1px_3px_rgba(14,23,38,0.08)]">
                                <Mail size={14} />
                              </span>
                              Email verification
                              {emailVerified && <VerifiedPill label="Verified" />}
                            </p>
                            {!emailVerified && (
                              <button
                                type="button"
                                className="inline-flex min-h-11 items-center rounded-full bg-csoft px-4 text-[11.5px] font-bold text-cbrand transition hover:bg-[#e2e9fb] disabled:opacity-50"
                                disabled={busy || emailResendIn > 0}
                                onClick={() => void sendEmailCode()}
                              >
                                {emailResendIn > 0
                                  ? `Resend in ${emailResendIn}s`
                                  : emailSent
                                    ? 'Resend code'
                                    : 'Send code'}
                              </button>
                            )}
                          </div>

                          {!emailVerified && emailSent && (
                            <div className="mt-3">
                              {emailSandbox && emailDevCode && (
                                <SandboxBanner
                                  code={emailDevCode}
                                  channel="email"
                                  onFill={() => setEmailCode(emailDevCode)}
                                />
                              )}
                              <OtpBoxes value={emailCode} onChange={setEmailCode} />
                              <motion.button
                                type="button"
                                whileTap={{ scale: 0.99 }}
                                className="btn-p mt-3 w-full disabled:opacity-50"
                                disabled={busy || emailCode.length < 6}
                                onClick={() => void verifyEmailCode()}
                              >
                                <ShieldCheck size={16} /> {busy ? 'Verifying…' : 'Verify email'}
                              </motion.button>
                            </div>
                          )}

                          {!emailSent && !emailVerified && (
                            <p className="mt-1 text-[11.5px] leading-4 text-cmut">
                              Tap <b>Send code</b> to receive a 6-digit code by email (or shown here in sandbox mode
                              when SMTP is not configured).
                            </p>
                          )}
                        </div>
                      )}

                      {/* Terms agreement */}
                      <label className="mt-5 flex items-start gap-2.5 rounded-2xl border border-cline/60 bg-cbg p-3.5 text-[12.5px] leading-5 text-cmut">
                        <input
                          type="checkbox"
                          className="mt-0.5 h-[18px] w-[18px] flex-none accent-cbrand"
                          checked={termsAgreed}
                          onChange={(e) => setTermsAgreed(e.target.checked)}
                        />
                        <span>
                          I agree to CALL&apos;s{' '}
                          <Link href="/legal/terms" className="text-cbrand underline-offset-2 hover:underline">
                            Terms of Service
                          </Link>{' '}
                          and{' '}
                          <Link href="/legal/privacy" className="text-cbrand underline-offset-2 hover:underline">
                            Privacy Policy
                          </Link>
                          .
                        </span>
                      </label>

                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.99 }}
                        className="btn-p mt-5 w-full disabled:opacity-50"
                        disabled={!canCreateAccount}
                        onClick={() => void submitSignup()}
                      >
                        {busy ? (
                          <>
                            <Loader2 size={18} className="animate-spin" /> Creating account…
                          </>
                        ) : (
                          <>
                            <ShieldCheck size={18} /> Create my account
                          </>
                        )}
                      </motion.button>

                      <div className="my-5 flex items-center gap-3 text-[12.5px] text-cmut">
                        <div className="h-px flex-1 bg-cline" /> or <div className="h-px flex-1 bg-cline" />
                      </div>

                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.98 }}
                        className="flex h-14 w-full items-center justify-center gap-2.5 rounded-2xl border-[1.5px] border-cline bg-white text-[15px] font-bold text-cink shadow-[0_1px_3px_rgba(14,23,38,0.08)] transition hover:border-[#c9d3ec] hover:shadow-[0_8px_20px_-8px_rgba(14,23,38,0.18)]"
                        onClick={() => {
                          setError('')
                          setStep('google')
                        }}
                      >
                        <GoogleG /> Continue with Google
                      </motion.button>

                      {/* Honest sandbox notice */}
                      <div className="mt-5 flex items-start gap-2.5 rounded-2xl border border-cline/60 bg-cbg p-3.5 text-[11.5px] leading-5 text-cmut">
                        <Info size={15} className="mt-0.5 flex-none text-cbrand" />
                        <span>
                          CALL never fakes SMS — when no SMS provider is configured, codes are shown in a yellow{' '}
                          <b>Sandbox mode</b> banner above. For production, an admin adds Twilio / Vonage / WhatsApp
                          credentials under Admin → Authentication.
                        </span>
                      </div>
                    </form>
                  )}

                  {/* ================= phone OTP (LOGIN) ================= */}
                  {step === 'otp' && (
                    <form className="mt-6" onSubmit={(e) => e.preventDefault()}>
                      {/* masked number + edit affordance (back = change number) */}
                      <PhoneChip phone={loginSmartPhone.international} onEdit={back} />

                      <div className="mt-4">
                        {devCode && <SandboxBanner code={devCode} channel="phone" onFill={() => setOtp(devCode)} />}
                        <OtpBoxes value={otp} onChange={setOtp} />
                      </div>

                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.99 }}
                        className="btn-p mt-6 w-full disabled:opacity-50"
                        disabled={busy || otp.length < 6}
                        onClick={() => void verifyOtp()}
                      >
                        <ShieldCheck size={18} /> {busy ? 'Verifying…' : 'Verify & continue'}
                      </motion.button>

                      <div className="mt-2 flex min-h-11 items-center justify-center text-sm text-cmut">
                        {resendIn > 0 ? (
                          <span>
                            Resend code in <b className="text-cbrand">{resendIn}s</b>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="inline-flex min-h-11 items-center font-semibold text-cbrand transition hover:underline"
                            onClick={() => void requestOtp(activePhone, true)}
                          >
                            Resend code
                          </button>
                        )}
                      </div>
                    </form>
                  )}

                  {/* ================= forgot password ================= */}
                  {step === 'forgot' && (
                    <form className="mt-6" onSubmit={(e) => e.preventDefault()}>
                      <FieldLabel htmlFor="forgot-email">Account email</FieldLabel>
                      <div className="relative">
                        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-cmut">
                          <Mail size={18} />
                        </span>
                        <input
                          id="forgot-email"
                          className="app-input w-full has-icon"
                          type="email"
                          inputMode="email"
                          autoCapitalize="none"
                          placeholder="you@example.com"
                          value={resetEmail}
                          onChange={(e) => setResetEmail(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && resetReady && !busy) void submitForgot()
                          }}
                          autoFocus
                        />
                      </div>
                      <p className="mt-2 text-[12px] leading-5 text-cmut">
                        We email a 6-digit code to this address. Set a new password with it — takes less than a minute.
                      </p>
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.99 }}
                        className="btn-p mt-5 w-full disabled:opacity-50"
                        disabled={busy || !resetReady}
                        onClick={() => void submitForgot()}
                      >
                        <Mail size={18} /> {busy ? 'Sending…' : 'Email me a code'}
                      </motion.button>
                    </form>
                  )}

                  {/* ================= reset password ================= */}
                  {step === 'reset' && (
                    <form className="mt-6" onSubmit={(e) => e.preventDefault()}>
                      {resetDevCode ? (
                        <SandboxBanner code={resetDevCode} channel="email" onFill={() => setResetCode(resetDevCode)} />
                      ) : (
                        resetDelivered && (
                          <div className="mb-4 flex items-center gap-3 rounded-2xl border border-[#12B76A]/25 bg-[#EDFAF3] p-4">
                            <span className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-[#12B76A]/15 text-[#067647]">
                              <CheckCircle2 size={18} />
                            </span>
                            <div className="text-[13px] leading-5 text-[#0B5B38]">
                              Code emailed to <b>{resetEmail}</b>. Check your inbox (and spam folder).
                            </div>
                          </div>
                        )
                      )}
                      <OtpBoxes value={resetCode} onChange={setResetCode} />
                      <div className="mt-5">
                        <FieldLabel htmlFor="reset-password">New password</FieldLabel>
                        <div className="relative">
                          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-cmut">
                            <Lock size={18} />
                          </span>
                          <input
                            id="reset-password"
                            className="app-input w-full has-icon has-trailing"
                            type={showPw2 ? 'text' : 'password'}
                            autoComplete="new-password"
                            placeholder="At least 8 characters"
                            value={resetPw}
                            onChange={(e) => setResetPw(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && submitResetReady && !busy) void submitReset()
                            }}
                          />
                          <button
                            type="button"
                            className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-cmut transition hover:bg-cbg hover:text-cink"
                            onClick={() => setShowPw2((v) => !v)}
                            aria-label={showPw2 ? 'Hide password' : 'Show password'}
                          >
                            {showPw2 ? <EyeOff size={17} /> : <Eye size={17} />}
                          </button>
                        </div>
                      </div>
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.99 }}
                        className="btn-p mt-5 w-full disabled:opacity-50"
                        disabled={busy || !submitResetReady}
                        onClick={() => void submitReset()}
                      >
                        <ShieldCheck size={18} /> {busy ? 'Saving…' : 'Set new password'}
                      </motion.button>
                      <div className="mt-2 flex min-h-11 items-center justify-center text-sm text-cmut">
                        {resetResendIn > 0 ? (
                          <span>
                            Resend email in <b className="text-cbrand">{resetResendIn}s</b>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="inline-flex min-h-11 items-center font-semibold text-cbrand transition hover:underline"
                            onClick={() => void submitForgot(true)}
                          >
                            Resend email
                          </button>
                        )}
                      </div>
                    </form>
                  )}

                  {/* ================= google ================= */}
                  {step === 'google' && (
                    <div className="mt-6">
                      <div className="flex min-h-[150px] flex-col items-center justify-center gap-4 rounded-[24px] border border-cline bg-gradient-to-b from-[#F5F8FE] to-[#FBFCFE] p-6">
                        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white shadow-[0_6px_20px_-6px_rgba(14,23,38,0.18)]">
                          <GoogleG size={26} />
                        </span>
                        <p className="max-w-[300px] text-center text-[13px] leading-5 text-cmut">
                          A unique username is generated from your Google name automatically. You can change it later
                          from your profile.
                        </p>
                        {nativeGoogleClientId ? (
                          /* Native app (CALL — Capacitor): system account picker */
                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.98 }}
                            disabled={busy}
                            onClick={() => void nativeGoogleSignIn()}
                            className="flex h-12 min-w-[230px] items-center justify-center gap-3 rounded-2xl border-[1.5px] border-cline bg-white px-6 text-[14px] font-bold text-[#3c4043] shadow-[0_1px_3px_rgba(14,23,38,0.08)] transition hover:border-[#c9d3ec] hover:shadow-md disabled:opacity-50"
                          >
                            <GoogleG size={18} /> Continue with Google
                          </motion.button>
                        ) : (
                          <div ref={googleHostRef} className="flex min-h-[44px] items-center justify-center" />
                        )}
                        {busy && (
                          <div className="flex items-center gap-2 text-sm text-cmut">
                            <Loader2 size={16} className="animate-spin" /> Signing you in…
                          </div>
                        )}
                      </div>
                      <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-cline/60 bg-cbg p-4 text-[12px] leading-5 text-cmut">
                        <Info size={15} className="mt-0.5 flex-none text-cbrand" />
                        <span>
                          Google sign-in needs a Google Client ID configured by the admin (Admin panel → Settings →
                          Auth). Until then, use phone or email.
                        </span>
                      </div>
                    </div>
                  )}

                  {/* ================= google_phone (deferred signup) ================= */}
                  {step === 'google_phone' && (
                    <form className="mt-6" onSubmit={(e) => e.preventDefault()}>
                      {/* Google identity summary */}
                      {googleInfo && (
                        <div className="mb-4 flex items-center gap-3 rounded-[20px] border border-cline bg-[#F7F9FE] p-3.5 shadow-[0_1px_2px_rgba(14,23,38,0.04)]">
                          {googleInfo.avatarUrl ? (
                            <img
                              src={googleInfo.avatarUrl}
                              alt=""
                              className="h-11 w-11 flex-none rounded-full object-cover ring-2 ring-white"
                            />
                          ) : (
                            <span className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-white shadow-sm">
                              <GoogleG size={20} />
                            </span>
                          )}
                          <div className="min-w-0">
                            <p className="truncate text-[13.5px] font-bold text-cink">{googleInfo.name}</p>
                            <p className="truncate text-[12px] text-cmut">{googleInfo.email}</p>
                          </div>
                          <span className="ml-auto flex-none">
                            <VerifiedPill label="Google verified" />
                          </span>
                        </div>
                      )}

                      <FieldLabel>
                        Phone number{' '}
                        <span className="font-normal text-cmut">
                          (required to finish {googleLinkMode ? 'signing in' : 'sign-up'})
                        </span>
                      </FieldLabel>
                      <PhoneField
                        country={country}
                        onCountryChange={setCountry}
                        value={googlePhone}
                        onChange={setGooglePhone}
                        autoFocus
                        onEnter={() => {
                          if (!busy && googlePhone.replace(/\D/g, '').length >= 7) void sendGooglePhoneCode()
                        }}
                      />
                      <p className="mt-1.5 text-[11.5px] leading-4 text-[#9AA8C7]">
                        {googleLinkMode
                          ? 'Your account needs a verified phone number. We send a code to confirm the number is yours.'
                          : "We never create an account from Google alone — your phone proves you're real and lets contacts find you."}
                      </p>

                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.99 }}
                        className="btn-p mt-4 w-full disabled:opacity-50"
                        disabled={busy || googlePhone.replace(/\D/g, '').length < 7}
                        onClick={() => void sendGooglePhoneCode()}
                      >
                        {busy ? (
                          <>
                            <Loader2 size={18} className="animate-spin" /> Sending…
                          </>
                        ) : (
                          <>
                            <Phone size={18} /> Send code
                          </>
                        )}
                      </motion.button>

                      <button
                        type="button"
                        className="mt-1 inline-flex min-h-11 w-full items-center justify-center text-[12.5px] font-semibold text-cmut transition hover:text-cink"
                        onClick={cancelGoogleSignup}
                      >
                        Use a different account
                      </button>
                    </form>
                  )}

                  {/* ================= google_otp (deferred signup) ================= */}
                  {step === 'google_otp' && (
                    <form className="mt-6" onSubmit={(e) => e.preventDefault()}>
                      {/* masked number + edit affordance (back = change number) */}
                      <PhoneChip phone={parseSmartPhone(googlePhone, country).international} onEdit={back} />

                      <div className="mt-4">
                        {googleSandbox && googleDevCode && (
                          <SandboxBanner
                            code={googleDevCode}
                            channel="phone"
                            onFill={() => setGoogleCode(googleDevCode)}
                          />
                        )}
                        <OtpBoxes value={googleCode} onChange={setGoogleCode} />
                      </div>

                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.99 }}
                        className="btn-p mt-6 w-full disabled:opacity-50"
                        disabled={busy || googleCode.length < 6}
                        onClick={() => void verifyGooglePhoneCode()}
                      >
                        <ShieldCheck size={18} />{' '}
                        {busy
                          ? googleLinkMode
                            ? 'Verifying…'
                            : 'Creating account…'
                          : googleLinkMode
                            ? 'Verify & continue'
                            : 'Verify & create account'}
                      </motion.button>

                      <div className="mt-2 flex min-h-11 items-center justify-center text-sm text-cmut">
                        {googleResendIn > 0 ? (
                          <span>
                            Resend code in <b className="text-cbrand">{googleResendIn}s</b>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="inline-flex min-h-11 items-center font-semibold text-cbrand transition hover:underline disabled:opacity-50"
                            disabled={busy}
                            onClick={() => void sendGooglePhoneCode()}
                          >
                            Resend code
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        className="mt-1 inline-flex min-h-11 w-full items-center justify-center text-[12.5px] font-semibold text-cmut transition hover:text-cink"
                        onClick={cancelGoogleSignup}
                      >
                        Use a different account
                      </button>
                    </form>
                  )}
                </motion.div>
              </AnimatePresence>

              {/* ---------- error ---------- */}
              {error && <ErrorBanner message={error} />}
            </div>
          </motion.div>
        </div>

        <p className="mt-auto pt-8 text-center text-[12.5px] text-cmut md:pt-6">
          Secure peer-to-peer calls · Free &amp; unlimited
        </p>
        <LegalFooter />
      </div>
    </div>
  )
}
