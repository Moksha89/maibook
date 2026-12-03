import { readFile } from "node:fs/promises";
import path from "node:path";

import { requirePermission } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { statStoredFile } from "@/lib/services/whatsapp-delivery-file";

export async function GET(_request: Request, { params }: { params: Promise<{ messageId: string }> }) {
  await requirePermission("whatsapp.read");
  const { messageId } = await params;
  const message = await db.waMessage.findUnique({ where: { id: messageId }, select: { payload: true } });
  const stored = (message?.payload as { storedFile?: { filePath?: string; filename?: string; mime?: string } } | null)?.storedFile;
  const filePath = await statStoredFile(stored?.filePath);
  if (!filePath) return new Response("File not stored", { status: 404 });
  const bytes = await readFile(filePath);
  const filename = stored?.filename || path.basename(filePath);
  const mime = stored?.mime || "application/octet-stream";
  return new Response(bytes, {
    headers: {
      "Content-Type": mime,
      "Content-Disposition": `inline; filename="${filename.replace(/"/g, "")}"`,
      "Cache-Control": "private, max-age=300",
    },
  });
}
