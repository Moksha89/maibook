import type { ProviderId } from "./config";
import type { ConnectionSnapshot, ConnectionStatus } from "./types";

/**
 * Connection control state machine (pure, shared by server and client).
 *
 * Linked device (Baileys):
 *   DISABLED (delivery off or bridge not set) ─ no controls
 *   DISCONNECTED/FAILED ─Login─▶ INITIALIZING ─bridge QR─▶ QR_READY ─scan─▶ CONNECTED ─Logout(confirm)─▶ DISCONNECTED
 *   QR_READY ─QR rotates─▶ QR_READY (new image);  INITIALIZING/QR_READY ─error─▶ FAILED
 *   UNREACHABLE (bridge health failed) ─ no controls until it answers again
 * Cloud API: NOT_CONFIGURED ⇄ CONNECTED from config health only; no QR, no login/logout.
 */
export type ControlView =
  | { state: "not_configured"; label: "Not configured"; tone: "neutral"; login: false; logout: false; qr: false }
  | { state: "disabled"; label: "Delivery off"; tone: "neutral"; login: false; logout: false; qr: false }
  | { state: "disconnected"; label: "Disconnected"; tone: "warning"; login: true; logout: false; qr: false }
  | { state: "failed"; label: "Failed" | "WhatsApp outdated"; tone: "danger"; login: true; logout: false; qr: false }
  | { state: "initiating"; label: "Connecting"; tone: "warning"; login: true; logout: false; qr: false }
  | { state: "qr_ready"; label: "Scan QR"; tone: "warning"; login: true; logout: false; qr: true }
  | { state: "connected"; label: "Connected"; tone: "success"; login: false; logout: boolean; qr: false }
  | { state: "unreachable"; label: "Offline"; tone: "danger"; login: false; logout: false; qr: false };

export function controlView(snapshot: Pick<ConnectionSnapshot, "provider" | "status" | "qr" | "deliveryEnabled" | "configured"> & { lastError?: string | null }): ControlView {
  if (snapshot.provider === "cloud") {
    return snapshot.configured
      ? { state: "connected", label: "Connected", tone: "success", login: false, logout: false, qr: false }
      : { state: "not_configured", label: "Not configured", tone: "neutral", login: false, logout: false, qr: false };
  }
  if (!snapshot.configured || !snapshot.deliveryEnabled || snapshot.status === "DISABLED" || snapshot.status === "NOT_CONFIGURED") return { state: "disabled", label: "Delivery off", tone: "neutral", login: false, logout: false, qr: false };
  switch (snapshot.status) {
    case "CONNECTED": return { state: "connected", label: "Connected", tone: "success", login: false, logout: true, qr: false };
    case "INITIALIZING": return { state: "initiating", label: "Connecting", tone: "warning", login: true, logout: false, qr: false };
    case "QR_READY": return snapshot.qr
      ? { state: "qr_ready", label: "Scan QR", tone: "warning", login: true, logout: false, qr: true }
      : { state: "initiating", label: "Connecting", tone: "warning", login: true, logout: false, qr: false };
    case "FAILED": return { state: "failed", label: /outdated/i.test(snapshot.lastError || "") ? "WhatsApp outdated" : "Failed", tone: "danger", login: true, logout: false, qr: false };
    case "UNREACHABLE": return { state: "unreachable", label: "Offline", tone: "danger", login: false, logout: false, qr: false };
    default: return { state: "disconnected", label: "Disconnected", tone: "warning", login: true, logout: false, qr: false };
  }
}

/** The database row can be stale after a bridge restart; the live bridge answer wins when it disagrees. */
export function mergeLinkedStatus(stored: ConnectionStatus, live: string | null | undefined): ConnectionStatus {
  if (!live) return stored;
  if (live === "UNREACHABLE") return "UNREACHABLE";
  if (live === "CONNECTED") return "CONNECTED";
  if (stored === "CONNECTED") return live === "QR_READY" || live === "INITIALIZING" ? live : "DISCONNECTED";
  // A login the bridge no longer holds (bridge restarted, or the call never reached it) is not running: allow a new Login.
  if ((stored === "INITIALIZING" || stored === "QR_READY") && live === "DISCONNECTED") return "DISCONNECTED";
  return stored;
}

/** Should opening the Login pop-up ask the bridge to initiate? Not while a login is already running. */
export function shouldInitiate(view: ControlView) { return view.state === "disconnected" || view.state === "failed"; }

export function isProvider(value: string): value is ProviderId { return value === "cloud" || value === "baileys"; }
