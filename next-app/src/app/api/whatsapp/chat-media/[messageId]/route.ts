import { z } from "zod";

import { requirePermission } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { downloadWhatsAppMedia } from "@/lib/services/whatsapp-bridge";

export async function GET(_: Request, { params }: { params: Promise<{ messageId: string }> }) {
  await requirePermission("whatsapp.read");
  const { messageId } = await params;
  if (!z.string().uuid().safeParse(messageId).success) return new Response("Not found", { status: 404 });
  const message = await db.whatsAppChatMessage.findUnique({ where: { id: messageId }, include: { connection: { select: { sessionKey: true, status: true } } } });
  if (!message || message.mediaType === "TEXT" || message.mediaType === "UNKNOWN" || message.mediaType === "LOCATION" || message.mediaType === "CONTACT") {
    return new Response("Not found", { status: 404 });
  }
  const file = await downloadWhatsAppMedia(message.connection.sessionKey, message.providerMessageId).catch(() => null);
  if (!file) return new Response("Media is not available.", { status: 404 });
  const filename = file.filename || message.mediaFilename || "media";
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": file.contentType,
      "content-disposition": `inline; filename="${filename.replace(/["\\\r\n]/g, "")}"`,
      "cache-control": "private, max-age=3600",
    },
  });
}
