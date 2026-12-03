import { mkdir, writeFile, stat } from "node:fs/promises";
import path from "node:path";

import type { OutboundContent } from "@/lib/whatsapp/types";

export function outboundStorageRoot() {
  return process.env.MAIBOOK_STORAGE_DIR
    ? path.join(process.env.MAIBOOK_STORAGE_DIR, "wa-outbound")
    : path.resolve(process.cwd(), "../storage/wa-outbound");
}

function mediaOf(content: OutboundContent) {
  if (content.kind === "image" || content.kind === "document") return { media: content.media, filename: content.kind === "document" ? content.filename : undefined, mime: undefined as string | undefined };
  if (content.kind === "template" && content.headerDocument) {
    const header = content.headerDocument as { filename?: string; mimetype?: string; base64?: string };
    return { media: content.headerDocument, filename: header.filename, mime: header.mimetype };
  }
  return null;
}

/** Save a copy of the outgoing file next to the message id. Returns the absolute path, or undefined when there is no file. */
export async function persistOutboundMedia(messageId: string, content: OutboundContent) {
  const found = mediaOf(content);
  if (!found || !("base64" in found.media) || !found.media.base64) return undefined;
  const rawName = found.filename || ("filename" in found.media ? found.media.filename : undefined) || (content.kind === "image" ? "image.jpg" : "file.bin");
  const filename = path.basename(String(rawName)).replace(/[^\w.\- ()]+/g, "_") || "file.bin";
  const dir = path.join(outboundStorageRoot(), messageId);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, filename);
  await writeFile(filePath, Buffer.from(found.media.base64, "base64"));
  return { filePath, filename, mime: found.mime || (content.kind === "image" ? "image/jpeg" : "application/octet-stream") };
}

export async function statStoredFile(filePath: string | null | undefined) {
  if (!filePath) return null;
  const root = path.resolve(outboundStorageRoot());
  const resolved = path.resolve(filePath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  const info = await stat(resolved).catch(() => null);
  return info?.isFile() ? resolved : null;
}

export { mapBridgeMessageStatus, deliveryStatusLabel, deliveryStatusTone } from "./whatsapp-delivery-status";
