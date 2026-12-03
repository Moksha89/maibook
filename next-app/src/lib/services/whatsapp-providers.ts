import "server-only";

import { randomUUID } from "node:crypto";

import { db } from "@/lib/db";
import { initializeWhatsAppSession, logoutWhatsAppSession, sendWhatsAppReport, whatsAppSessionStatus } from "@/lib/services/whatsapp-bridge";
import { clearChatData } from "@/lib/services/whatsapp-chat";
import { BaileysProvider, type BaileysDeps } from "@/lib/whatsapp/baileys/provider";
import { cloudConfig, WhatsAppConfigError } from "@/lib/whatsapp/config";
import { CloudProvider } from "@/lib/whatsapp/cloud/provider";
import type { WhatsAppProvider } from "@/lib/whatsapp/types";

/** Real wiring for the providers. Tests build providers with mocks instead of importing this file. */

export const bridgeDeps: BaileysDeps = {
  primaryConnection: () => db.whatsAppConnection.upsert({ where: { name: "Primary" }, update: {}, create: { name: "Primary", sessionKey: randomUUID() } }),
  updateConnection: async (id, data) => { await db.whatsAppConnection.update({ where: { id }, data }); },
  initialize: initializeWhatsAppSession,
  logout: logoutWhatsAppSession,
  clearChats: clearChatData,
  liveStatus: whatsAppSessionStatus,
  send: sendWhatsAppReport,
};

export function linkedDeviceProvider() { return new BaileysProvider(bridgeDeps); }

/** Cloud provider, or null when the Cloud API is not configured. */
export function cloudProvider(): CloudProvider | null {
  try { return new CloudProvider(cloudConfig()); }
  catch (error) { if (error instanceof WhatsAppConfigError) return null; throw error; }
}

export function workerProviders(): Partial<Record<"CLOUD" | "BAILEYS", WhatsAppProvider>> {
  const cloud = cloudProvider();
  return { ...(cloud ? { CLOUD: cloud } : {}), BAILEYS: linkedDeviceProvider() };
}
