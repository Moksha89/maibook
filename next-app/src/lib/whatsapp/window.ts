/** WhatsApp 24-hour customer-service window: free-form messages only within 24h of the contact's last inbound message. */
export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isWithinServiceWindow(lastInboundAt: Date | null | undefined, now: Date = new Date(), marginMs = 60_000) {
  if (!lastInboundAt) return false;
  const age = now.getTime() - lastInboundAt.getTime();
  return age >= -marginMs && age < SERVICE_WINDOW_MS - marginMs;
}

/** Templates may be sent at any time. Everything else needs an open window. */
export function requiresTemplate(kind: string, lastInboundAt: Date | null | undefined, now: Date = new Date()) {
  return kind !== "template" && !isWithinServiceWindow(lastInboundAt, now);
}

export function windowClosesAt(lastInboundAt: Date | null | undefined) {
  return lastInboundAt ? new Date(lastInboundAt.getTime() + SERVICE_WINDOW_MS) : null;
}
