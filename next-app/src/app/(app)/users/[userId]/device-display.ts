/** Short hex prefix of a device fingerprint, for compact table cells. */
export function shortFingerprint(fingerprint: string | null | undefined) {
  if (!fingerprint) return "-";
  return fingerprint.slice(0, 8);
}

/**
 * Location only when it can be derived without an external geo-IP lookup:
 * loopback, private (RFC 1918 / unique-local), or link-local. Public addresses show "-".
 */
export function locationFromIp(ip: string | null | undefined) {
  if (!ip) return "-";
  const value = ip.trim().toLowerCase();
  if (!value || value === "unknown") return "-";
  if (value.startsWith("::ffff:")) return locationFromIp(value.slice(7));
  if (value === "local" || value === "localhost" || value === "127.0.0.1" || value === "::1" || value === "0:0:0:0:0:0:0:1") return "Local";
  if (/^10(?:\.\d{1,3}){3}$/.test(value)) return "Private network";
  if (/^192\.168(?:\.\d{1,3}){2}$/.test(value)) return "Private network";
  if (/^172\.(1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}$/.test(value)) return "Private network";
  if (/^169\.254(?:\.\d{1,3}){2}$/.test(value)) return "Link-local";
  if (value.includes(":")) {
    const first = value.split(":", 1)[0].padEnd(4, "0");
    const n = Number.parseInt(first, 16);
    if (Number.isFinite(n) && (n & 0xfe00) === 0xfc00) return "Private network";
    if (Number.isFinite(n) && (n & 0xffc0) === 0xfe80) return "Link-local";
  }
  return "-";
}

/** Browser and OS from a user-agent string. No external parser library. */
export function browserOsFromUserAgent(userAgent: string | null | undefined) {
  if (!userAgent) return "-";
  const ua = userAgent;
  const os = osFromUserAgent(ua);
  const browser = browserFromUserAgent(ua);
  if (browser === "Unknown browser" && os === "Unknown OS") return ua.slice(0, 80) || "-";
  return `${browser} · ${os}`;
}

function versionOf(ua: string, pattern: RegExp) {
  const match = pattern.exec(ua);
  if (!match?.[1]) return "";
  const major = match[1].split(/[._]/, 1)[0];
  return major ? ` ${major}` : "";
}

function osFromUserAgent(ua: string) {
  if (/Android/i.test(ua)) return `Android${versionOf(ua, /Android (\d+[.\d]*)/)}`.trimEnd();
  if (/\b(iPhone|iPad|iPod)\b/i.test(ua)) return `iOS${versionOf(ua, /(?:iPhone )?OS (\d+[._\d]*)/)}`.trimEnd();
  if (/Mac OS X/i.test(ua)) return `macOS${versionOf(ua, /Mac OS X (\d+[._\d]*)/)}`.trimEnd();
  if (/Windows NT/i.test(ua)) return "Windows";
  if (/Linux/i.test(ua)) return "Linux";
  return "Unknown OS";
}

function browserFromUserAgent(ua: string) {
  if (/Edg(?:e|A|iOS)?\//i.test(ua)) return `Edge${versionOf(ua, /Edg(?:e|A|iOS)?\/(\d+[.\d]*)/)}`.trimEnd();
  if (/OPR\/|Opera\//i.test(ua)) return `Opera${versionOf(ua, /(?:OPR|Opera)\/(\d+[.\d]*)/)}`.trimEnd();
  if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) return `Chrome${versionOf(ua, /Chrome\/(\d+[.\d]*)/)}`.trimEnd();
  if (/Firefox\//i.test(ua)) return `Firefox${versionOf(ua, /Firefox\/(\d+[.\d]*)/)}`.trimEnd();
  if (/Safari\//i.test(ua) && /Version\//i.test(ua)) return `Safari${versionOf(ua, /Version\/(\d+[.\d]*)/)}`.trimEnd();
  if (/Safari\//i.test(ua)) return "Safari";
  return "Unknown browser";
}

/** Prefer a stored device label; fall back to a parsed user-agent if the name is itself a raw UA. */
export function deviceLabel(name: string | null | undefined, userAgent?: string | null) {
  const raw = (name || userAgent || "").trim();
  if (!raw) return "-";
  if (/Mozilla\/|Chrome\/|Safari\/|Firefox\/|AppleWebKit\//i.test(raw)) return browserOsFromUserAgent(raw);
  return raw;
}

export function sessionStatus(revokedAt: Date | null, expiresAt: Date, now = new Date()) {
  if (revokedAt) return "Revoked";
  if (expiresAt <= now) return "Expired";
  return "Active";
}

export function auditActionLabel(action: string) {
  switch (action) {
    case "auth.login":
      return "Signed in";
    case "user.device.revoke":
      return "Device revoked";
    case "user.sessions.revoke":
      return "All sessions revoked";
    case "user.suspend":
      return "Suspended";
    case "user.activate":
      return "Activated";
    case "user.create":
      return "Created";
    default:
      return action.replaceAll(".", " ");
  }
}
