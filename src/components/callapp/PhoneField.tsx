'use client'

import { useMemo } from 'react'
import { AlertCircle, CheckCircle2, Smartphone } from 'lucide-react'
import { CountryPicker } from './CountryPicker'
import { countryByISO, formatPhoneInput, parseSmartPhone, sanitizePhoneInput, phoneDigits } from '@/lib/callapp/phone'

/**
 * WhatsApp-style smart phone input:
 *  - Country picker + one field.
 *  - As-you-type formatting for the selected country ("0332 5601789").
 *  - Typing/pasting "+92…" or "0092…" auto-detects the country and switches
 *    the picker — the user never fights the field.
 *  - Local trunk "0" is understood and never duplicated into the number.
 *  - Gentle inline validation ("doesn't look complete") instead of hard errors.
 *
 * The parent owns the RAW value (digits / "+…" form) plus the selected dial
 * code, and computes the final E.164 through `parseSmartPhone(value, country)`.
 */
export function PhoneField({
  country,
  onCountryChange,
  value,
  onChange,
  placeholder = '3XX 1234567',
  autoFocus,
  disabled,
  onEnter,
  enterReady,
}: {
  /** selected dial code, e.g. "+92" */
  country: string
  onCountryChange: (dial: string) => void
  /** raw user input (sanitized digits, possibly with a leading +) */
  value: string
  onChange: (raw: string) => void
  placeholder?: string
  autoFocus?: boolean
  disabled?: boolean
  onEnter?: () => void
  /** gate the Enter key (optional) — return true to allow submit */
  enterReady?: () => boolean
}) {
  const parsed = useMemo(() => parseSmartPhone(value, country), [value, country])
  const digits = phoneDigits(value)

  const handleChange = (raw: string) => {
    const clean = sanitizePhoneInput(raw)
    onChange(clean)
    // The user typed/pasted a full international number ("+971…") — switch
    // the picker to the detected country so the dial code matches the input.
    if (clean.startsWith('+') || (clean.startsWith('00') && phoneDigits(clean).length > 8)) {
      const p = parseSmartPhone(clean, country)
      if (p.typedInternational && p.valid && p.dial !== country) onCountryChange(p.dial)
    }
  }

  const showInvalidHint = digits.length >= 8 && !parsed.valid
  const countryName = countryByISO(parsed.iso)?.name

  return (
    <div>
      <div className="flex gap-2.5">
        <CountryPicker value={country} onChange={onCountryChange} />
        <div className="relative min-w-0 flex-1">
          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-cmut">
            <Smartphone size={18} />
          </span>
          <input
            className="app-input w-full has-icon"
            inputMode="tel"
            autoComplete="tel"
            autoCapitalize="none"
            placeholder={placeholder}
            value={formatPhoneInput(value, country)}
            onChange={(e) => handleChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (!enterReady || enterReady()) && !disabled) onEnter?.()
            }}
            disabled={disabled}
            autoFocus={autoFocus}
            aria-label="Phone number"
          />
          {!showInvalidHint && parsed.valid && (
            <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[#067647]">
              <CheckCircle2 size={17} />
            </span>
          )}
        </div>
      </div>
      {showInvalidHint && (
        <p className="mt-1.5 flex items-center gap-1 text-[11.5px] leading-4 text-[#B42318]">
          <AlertCircle size={13} className="flex-none" />
          Check this number — it doesn&apos;t look complete{countryName ? ` for ${countryName}` : ''}.
        </p>
      )}
    </div>
  )
}
