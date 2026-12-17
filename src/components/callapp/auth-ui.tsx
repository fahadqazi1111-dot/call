'use client'

/**
 * Presentational building blocks for the premium auth screen (AuthScreen).
 * Pure visuals — every callback is owned by AuthScreen; NO business logic here.
 */

import { motion } from 'framer-motion'
import { AlertCircle, KeyRound, Mail, Pencil, Phone, Smartphone } from 'lucide-react'
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp'

const pillSpring = { type: 'spring', bounce: 0.22, duration: 0.5 } as const

/* ---------------- ambient backdrop (desktop panes only) ---------------- */

/** Soft brand-color radial glows + faint dot grid over the page gradient. */
export function AuthBackdrop() {
  return (
    <div className="pointer-events-none absolute inset-0 hidden overflow-hidden md:block" aria-hidden="true">
      <div className="absolute inset-0 bg-page-grad" />
      {/* brand glows */}
      <div className="absolute -top-40 left-1/2 h-[460px] w-[620px] max-w-[130%] -translate-x-1/2 rounded-full bg-[#2f5bea]/[0.12] blur-[100px]" />
      <div className="absolute -bottom-44 -right-28 h-[400px] w-[400px] rounded-full bg-[#3EC0FF]/[0.10] blur-[90px]" />
      <div className="absolute -left-32 top-1/3 h-[340px] w-[340px] rounded-full bg-[#12b76a]/[0.07] blur-[80px]" />
      {/* faint dot grid, fading towards the edges */}
      <div className="absolute inset-0 bg-[radial-gradient(#b9c6e4_1px,transparent_1.2px)] bg-[size:26px_26px] opacity-50 [mask-image:radial-gradient(ellipse_75%_65%_at_50%_38%,black,transparent)]" />
    </div>
  )
}

/* ---------------- segmented login / signup switch ---------------- */

export function ModeSwitch({
  mode,
  onChange,
}: {
  mode: 'login' | 'signup'
  onChange: (m: 'login' | 'signup') => void
}) {
  return (
    <div className="relative mt-6 grid grid-cols-2 rounded-full bg-cbg p-1.5" role="tablist" aria-label="Login or sign up">
      {(['login', 'signup'] as const).map((m) => {
        const active = mode === m
        return (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={active}
            className={`relative flex h-11 items-center justify-center rounded-full text-[14px] font-bold transition-colors duration-200 ${
              active ? 'text-cink' : 'text-cmut hover:text-cink'
            }`}
            onClick={() => onChange(m)}
          >
            {active && (
              <motion.span
                layoutId="auth-mode-pill"
                className="absolute inset-0 rounded-full bg-white shadow-[0_2px_10px_rgba(14,23,38,0.14)]"
                transition={pillSpring}
              />
            )}
            <span className="relative z-10">{m === 'login' ? 'Log in' : 'Sign up'}</span>
          </button>
        )
      })}
    </div>
  )
}

/* ---------------- login method switch (email / phone) ---------------- */

export function MethodSwitch({
  method,
  onChange,
}: {
  method: 'phone' | 'email'
  onChange: (m: 'phone' | 'email') => void
}) {
  return (
    <div className="relative grid grid-cols-2 rounded-full bg-csoft/80 p-1">
      {(['email', 'phone'] as const).map((m) => {
        const active = method === m
        return (
          <button
            key={m}
            type="button"
            className={`relative flex h-11 items-center justify-center rounded-full text-[13.5px] font-bold transition-colors duration-200 ${
              active ? 'text-white' : 'text-cmut hover:text-cink'
            }`}
            onClick={() => onChange(m)}
            aria-pressed={active}
          >
            {active && (
              <motion.span
                layoutId="auth-method-pill"
                className="absolute inset-0 rounded-full bg-brand-grad shadow-[0_6px_16px_rgba(47,91,234,0.32)]"
                transition={pillSpring}
              />
            )}
            <span className="relative z-10 flex items-center gap-2">
              {m === 'email' ? <Mail size={15} /> : <Phone size={15} />}
              {m === 'email' ? 'Email' : 'Phone'}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/* ---------------- segmented 6-box OTP input (auto-advance + paste) ---------------- */

const OTP_SLOT_CLS =
  'h-[52px] w-[42px] rounded-2xl border-[1.5px] border-[#D9E1F0] bg-white text-[19px] font-bold text-cink shadow-none transition-all duration-150 first:rounded-l-2xl last:rounded-r-2xl data-[active=true]:border-cbrand data-[active=true]:ring-4 data-[active=true]:ring-cbrand/15 md:w-[46px]'

export function OtpBoxes({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex justify-center">
      <InputOTP maxLength={6} value={value} onChange={onChange}>
        <InputOTPGroup className="gap-1.5">
          {[0, 1, 2].map((i) => (
            <InputOTPSlot key={i} index={i} className={OTP_SLOT_CLS} />
          ))}
        </InputOTPGroup>
        <span aria-hidden="true" className="mx-2 h-[2px] w-3.5 self-center rounded-full bg-[#C7D2EA]" />
        <InputOTPGroup className="gap-1.5">
          {[3, 4, 5].map((i) => (
            <InputOTPSlot key={i} index={i} className={OTP_SLOT_CLS} />
          ))}
        </InputOTPGroup>
      </InputOTP>
    </div>
  )
}

/* ---------------- masked phone chip with edit (pencil) affordance ---------------- */

export function PhoneChip({ phone, onEdit }: { phone: string; onEdit: () => void }) {
  return (
    <div className="flex justify-center">
      <div className="flex items-center gap-1 rounded-full border border-cline bg-cbg py-0.5 pl-4 pr-1.5 shadow-[0_1px_2px_rgba(14,23,38,0.04)]">
        <Smartphone size={14} className="flex-none text-cbrand" />
        <span className="px-1 text-[13.5px] font-bold tracking-[0.02em] text-cink">{phone}</span>
        <button
          type="button"
          onClick={onEdit}
          aria-label="Change phone number"
          title="Change phone number"
          className="flex h-10 w-10 items-center justify-center rounded-full text-cmut transition hover:bg-csoft hover:text-cbrand"
        >
          <Pencil size={13} />
        </button>
      </div>
    </div>
  )
}

/* ---------------- banners ---------------- */

/**
 * Honest sandbox banner — shown only when the backend returned `sandbox: true`
 * (no SMS/SMTP provider configured). It clearly states that the code is being
 * surfaced in-app for development/preview and that production requires an
 * SMS/SMTP provider to be configured in the admin panel.
 */
export function SandboxBanner({
  code,
  onFill,
  channel,
}: {
  code: string
  onFill: () => void
  channel?: 'phone' | 'email'
}) {
  return (
    <div className="mb-3 flex items-start gap-3 rounded-2xl border border-[#F5A524]/30 bg-[#FFF8EB] p-3.5 shadow-[0_1px_2px_rgba(180,83,9,0.06)]">
      <span className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-[#FEC84B]/35 text-[#B45309]">
        <KeyRound size={15} />
      </span>
      <div className="min-w-0 text-[12.5px] leading-5 text-[#7A5B16]">
        <b>Sandbox mode.</b>{' '}
        {channel === 'email'
          ? 'No SMTP server is configured — your email code is shown here so you can complete the flow.'
          : 'No SMS provider is configured — your code is shown here so you can complete the flow.'}{' '}
        <button
          type="button"
          className="mx-0.5 inline-flex items-center rounded-md bg-white/80 px-1.5 py-0.5 font-mono text-[13px] font-bold tracking-[0.14em] text-[#B45309] shadow-sm transition hover:bg-white"
          onClick={onFill}
        >
          {code}
        </button>
        <div className="mt-1 text-[11px] text-[#9A7716]">
          Configure an {channel === 'email' ? 'SMTP server' : 'SMS provider'} in Admin → Authentication to send real{' '}
          {channel === 'email' ? 'emails' : 'messages'}.
        </div>
      </div>
    </div>
  )
}

/** Inline error banner — shakes once whenever it (re)mounts with a message. */
export function ErrorBanner({ message }: { message: string }) {
  return (
    <motion.div
      initial={{ opacity: 0, x: 0 }}
      animate={{ opacity: 1, x: [0, -8, 8, -5, 5, 0] }}
      transition={{ duration: 0.4, ease: 'easeOut' }}
      className="mt-4 flex items-start gap-2.5 rounded-2xl border border-[#f04438]/20 bg-[#FEF0EF] p-3.5"
      role="status"
      aria-live="polite"
    >
      <span className="mt-0.5 flex h-6 w-6 flex-none items-center justify-center rounded-full bg-[#f04438]/10">
        <AlertCircle size={14} className="text-cred" />
      </span>
      <p className="text-[13px] font-medium leading-5 text-[#B42318]">{message}</p>
    </motion.div>
  )
}
