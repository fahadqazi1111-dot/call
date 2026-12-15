/**
 * WhatsApp-style smart phone number handling.
 *
 * Builds on libphonenumber-js (Google's metadata, battle-tested) and adds the
 * "forgiving input" layer users actually need:
 *
 *  - User types a LOCAL number with the trunk prefix   "0332 5601789"  +92 → +92 332 5601789
 *  - User types a local number WITHOUT the trunk       "3325601789"   +92 → +92 332 5601789
 *  - User types the FULL international number          "+92 332 5601789"     → +92 332 5601789
 *    (the country picker auto-switches to the detected country)
 *  - User types "00" international prefix              "0092..."             → +92 ...
 *  - User repeats the selected dial code manually      "92 332 5601789" +92 → +92 332 5601789
 *
 * It never duplicates country codes and never invents a different number.
 */

import {
  AsYouType,
  parsePhoneNumberFromString,
  isValidPhoneNumber,
  getCountryCallingCode,
  type CountryCode,
} from 'libphonenumber-js'
import { COUNTRIES } from './countries'

/** dial ("+92") → ISO ("PK") — longest dial wins so +1246 ≠ +1 */
const DIAL_TO_ISO: Map<string, CountryCode> = (() => {
  const m = new Map<string, CountryCode>()
  const sorted = [...COUNTRIES].sort((a, b) => b.dial.length - a.dial.length)
  for (const c of sorted) m.set(c.dial.replace('+', ''), c.code as CountryCode)
  return m
})()

/** ISO ("PK") → dial ("+92") */
export function dialForISO(iso: string): string {
  try {
    return `+${getCountryCallingCode(iso.toUpperCase() as CountryCode)}`
  } catch {
    return '+92'
  }
}

export function isoForDial(dial: string): CountryCode {
  const key = (dial || '').replace(/\D/g, '')
  return DIAL_TO_ISO.get(key) ?? 'PK'
}

export function countryByISO(iso: string) {
  return COUNTRIES.find((c) => c.code === iso.toUpperCase())
}

export interface SmartPhone {
  /** E.164 without the leading "+" — the exact format the backend stores ("923325601789"). */
  e164: string
  /** E.164 with "+" for display. */
  international: string
  /** National subscriber number, no trunk prefix ("3325601789"). */
  national: string
  /** The dial code that actually applies ("+92"). */
  dial: string
  /** ISO country that applies ("PK"). */
  iso: CountryCode
  /** True when the number is structurally valid for its country. */
  valid: boolean
  /** True when the user's raw input itself started with + / 00 (international mode). */
  typedInternational: boolean
}

/** Only digits and a leading + are kept — paste-safe. */
export function sanitizePhoneInput(raw: string): string {
  const v = (raw || '').replace(/[^\d+]/g, '')
  // allow only ONE leading +
  if (v.startsWith('+')) return '+' + v.slice(1).replace(/\+/g, '')
  return v.replace(/\+/g, '')
}

/**
 * Parse whatever the user typed against the selected country (dial, e.g. "+92").
 * Never throws — always returns a best-effort SmartPhone.
 */
export function parseSmartPhone(raw: string, selectedDial: string): SmartPhone {
  const input = sanitizePhoneInput(raw)
  const selectedIso = isoForDial(selectedDial)
  const digits = input.replace(/\D/g, '')

  // ---- 1) explicit international input: "+…" or "00…" ----
  let internationalMode = false
  let intlDigits = digits
  if (input.startsWith('+')) {
    internationalMode = true
  } else if (digits.startsWith('00') && digits.length > 4) {
    internationalMode = true
    intlDigits = digits.slice(2)
  }

  if (internationalMode) {
    const parsed = parsePhoneNumberFromString('+' + intlDigits)
    if (parsed) {
      // NOTE: country may be a shared/odd region (e.g. +44 → GG/JE/IM) that
      // isn't in our picker list — that's fine, the DIAL CODE is still exact.
      return {
        e164: parsed.number.slice(1),
        international: parsed.number,
        national: parsed.nationalNumber,
        dial: '+' + parsed.countryCallingCode,
        iso: parsed.country ?? selectedIso,
        valid: isValidPhoneNumber(parsed.number),
        typedInternational: true,
      }
    }
    // not enough info to resolve the country yet — keep it as typed
    return {
      e164: intlDigits,
      international: '+' + intlDigits,
      national: intlDigits,
      dial: '+' + (intlDigits || '0'),
      iso: selectedIso,
      valid: false,
      typedInternational: true,
    }
  }

  // ---- 2) user retyped the selected dial code manually: "92 332…" with +92 selected ----
  const dialDigits = selectedDial.replace(/\D/g, '')
  if (dialDigits && digits.startsWith(dialDigits)) {
    const rest = digits.slice(dialDigits.length)
    const candidate = parsePhoneNumberFromString('+' + dialDigits + rest)
    if (candidate && candidate.country === selectedIso) {
      return {
        e164: candidate.number.slice(1),
        international: candidate.number,
        national: candidate.nationalNumber,
        dial: '+' + dialDigits,
        iso: selectedIso,
        valid: isValidPhoneNumber(candidate.number),
        typedInternational: false,
      }
    }
  }

  // ---- 3) local number (with or without trunk "0") against the selected country ----
  const parsed = parsePhoneNumberFromString(digits, selectedIso) ?? parsePhoneNumberFromString('0' + digits, selectedIso)
  if (parsed) {
    return {
      e164: parsed.number.slice(1),
      international: parsed.number,
      national: parsed.nationalNumber,
      dial: '+' + parsed.countryCallingCode,
      iso: parsed.country ?? selectedIso,
      valid: isValidPhoneNumber(parsed.number),
      typedInternational: false,
    }
  }

  // fallback — unparseable partial input: selected dial + digits WITHOUT a
  // local trunk "0" (so +92 + "03325601…" never becomes +92 0 332…)
  const noTrunk = digits.replace(/^0+/, '')
  return {
    e164: dialDigits + noTrunk,
    international: '+' + dialDigits + noTrunk,
    national: noTrunk,
    dial: '+' + dialDigits,
    iso: selectedIso,
    valid: false,
    typedInternational: false,
  }
}

/**
 * As-you-type display formatting (WhatsApp behavior):
 *  - "+…" input stays international and formats as +92 332 5601789
 *  - local input formats per the selected country ("0332 5601789" for PK)
 */
export function formatPhoneInput(raw: string, selectedDial: string): string {
  const input = sanitizePhoneInput(raw)
  if (!input) return ''
  const iso = isoForDial(selectedDial)
  if (input.startsWith('+')) {
    const ayt = new AsYouType()
    return ayt.input(input)
  }
  const ayt = new AsYouType(iso)
  return ayt.input(input)
}

/** Digits only (no trunk logic) — used for "at least N digits" quick gates. */
export function phoneDigits(raw: string): string {
  return (raw || '').replace(/\D/g, '')
}
