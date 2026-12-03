import { PAGE_SIZE } from "@/lib/paging";
import { cloudProvider, linkedDeviceProvider } from "@/lib/services/whatsapp-providers";
import { activeProvider, readEnv } from "@/lib/whatsapp/config";
import type { WhatsAppProvider } from "@/lib/whatsapp/types";

/**
 * One switch for everything the app SENDS on WhatsApp (the WhatsApp icon's image and the pop-up's PNG / PDF / CSV):
 * true = only the entries card's page 1 (newest PAGE_SIZE rows); false = every row. Downloads are never affected.
 */
export const WHATSAPP_SEND_FIRST_PAGE_ONLY = true;

/** Indexes (into the oldest-first export lines) of the entries card's page 1: the newest PAGE_SIZE rows, newest first. */
export function pageOneIndexes(total: number) {
  const out: number[] = [];
  for (let index = total - 1; index >= Math.max(0, total - PAGE_SIZE); index -= 1) out.push(index);
  return out;
}

/** Which lines (indexes into the oldest-first export lines, newest first) a WhatsApp send includes. */
export function sendRowIndexes(total: number, firstPageOnly: boolean = WHATSAPP_SEND_FIRST_PAGE_ONLY) {
  if (firstPageOnly) return pageOneIndexes(total);
  const out: number[] = [];
  for (let index = total - 1; index >= 0; index -= 1) out.push(index);
  return out;
}

/**
 * The provider reports go through. A CONNECTED linked (Web) device always wins, so a linked session is used even when
 * WHATSAPP_PROVIDER is unset or "cloud" (the default). Otherwise the module's active provider decides, and the state
 * says why nothing can send.
 */
export async function readyProvider(): Promise<{ provider: WhatsAppProvider | null; state: string }> {
  const linked = linkedDeviceProvider();
  const snapshot = await linked.connection().catch(() => null);
  if (snapshot?.status === "CONNECTED") return { provider: linked, state: "Connected" };
  if (activeProvider() === "cloud") {
    const cloud = cloudProvider();
    if (cloud) {
      if (!readEnv().WHATSAPP_CLOUD_ENABLED) return { provider: null, state: "WhatsApp delivery is off" };
      return { provider: cloud, state: "Connected" };
    }
    // No Cloud API configured: say what the linked device needs instead of a Cloud-API error.
    if (!snapshot) return { provider: null, state: "WhatsApp not connected. Link WhatsApp Web in the WhatsApp module." };
  }
  if (!snapshot) return { provider: null, state: "WhatsApp status unavailable" };
  const label: Record<string, string> = { DISABLED: "WhatsApp delivery is off", UNREACHABLE: "WhatsApp service offline", INITIALIZING: "WhatsApp is connecting", QR_READY: "WhatsApp not linked", DISCONNECTED: "WhatsApp not connected", FAILED: "WhatsApp connection failed", NOT_CONFIGURED: "WhatsApp not configured" };
  return { provider: null, state: label[snapshot.status] ?? "WhatsApp not connected" };
}

/** File name (without extension) for a report sent to an agent: the agent's name, spaces kept, unsafe characters removed. */
export function agentFileBaseName(name: string | null | undefined) {
  const cleaned = (name ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  return cleaned.slice(0, 100).trim() || "report";
}

/** "December 3rd, 2026": full month name, ordinal day, comma, 4-digit year, on the Asia/Kolkata calendar. */
export function longDateKolkata(date: Date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" }).formatToParts(date).map((part) => [part.type, part.value]));
  const day = Number(parts.day);
  const suffix = day % 100 >= 11 && day % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ?? "th";
  return `${parts.month} ${day}${suffix}, ${parts.year}`;
}

/** "Prasanna H December 3rd, 2026.pdf": agent name (unsafe characters removed, "report" if empty) + generation date + extension. */
export function agentReportFileName(name: string | null | undefined, extension: string, date: Date = new Date()) {
  return `${agentFileBaseName(name)} ${longDateKolkata(date)}.${extension}`;
}
