/** Phone helpers. WhatsApp Cloud API takes the wa_id form: E.164 digits without "+". */

export class PhoneError extends Error { constructor(message: string) { super(message); this.name = "PhoneError"; } }

/**
 * Normalise a typed number to E.164 ("+919876543210").
 * Accepts +CC..., 00CC..., or a national number (leading 0 trimmed) that gets the default country code.
 */
export function toE164(input: string, defaultCountryCode = "91"): string {
  const trimmed = String(input ?? "").trim();
  if (!trimmed) throw new PhoneError("Phone number is empty.");
  if (!/^\(?\+?[\d\s\-().]+$/.test(trimmed)) throw new PhoneError("Phone number has invalid characters.");
  let digits = trimmed.replace(/\D/g, "");
  if (/^\(?\+/.test(trimmed)) { /* already international */ }
  else if (digits.startsWith("00")) digits = digits.slice(2);
  else {
    const national = digits.replace(/^0+/, "");
    // A bare number already carrying the country code (e.g. 919876543210) is kept as is.
    digits = defaultCountryCode === "91" && national.length === 12 && national.startsWith("91") ? national : `${defaultCountryCode}${national}`;
  }
  if (digits.length < 8 || digits.length > 15) throw new PhoneError("Phone number must have 8 to 15 digits including the country code.");
  if (digits.startsWith("0")) throw new PhoneError("Country code cannot start with 0.");
  if (digits.startsWith("91") && !/^91[6-9]\d{9}$/.test(digits)) throw new PhoneError("Indian WhatsApp numbers are 10-digit mobiles starting 6-9.");
  return `+${digits}`;
}

export function toWaId(input: string, defaultCountryCode = "91") { return toE164(input, defaultCountryCode).slice(1); }

/** Masks all but the last 4 digits, for logs and the admin page. */
export function maskPhone(e164: string) { const digits = e164.replace(/\D/g, ""); return digits.length <= 4 ? e164 : `+${"•".repeat(digits.length - 4)}${digits.slice(-4)}`; }
