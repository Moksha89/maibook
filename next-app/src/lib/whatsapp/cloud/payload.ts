import type { MediaSource, OutboundContent } from "../types";

/** Media reference for the Graph API once bytes have been uploaded. */
type ResolvedMedia = { link: string } | { id: string };

export function resolvedMedia(source: MediaSource, uploadedId?: string): ResolvedMedia {
  if ("link" in source) return { link: source.link };
  if ("mediaId" in source) return { id: source.mediaId };
  if (!uploadedId) throw new Error("Media bytes must be uploaded before sending.");
  return { id: uploadedId };
}

/** Builds the POST /{phone-number-id}/messages body for one message. */
export function buildMessagePayload(waId: string, content: OutboundContent, uploadedMediaId?: string): Record<string, unknown> {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to: waId };
  switch (content.kind) {
    case "text": return { ...base, type: "text", text: { body: content.body.slice(0, 4096), preview_url: Boolean(content.previewUrl) } };
    case "image": return { ...base, type: "image", image: { ...resolvedMedia(content.media, uploadedMediaId), ...(content.caption ? { caption: content.caption.slice(0, 1024) } : {}) } };
    case "document": return { ...base, type: "document", document: { ...resolvedMedia(content.media, uploadedMediaId), filename: content.filename, ...(content.caption ? { caption: content.caption.slice(0, 1024) } : {}) } };
    case "template": {
      const components: Record<string, unknown>[] = [];
      if (content.headerDocument) components.push({ type: "header", parameters: [{ type: "document", document: { ...resolvedMedia(content.headerDocument, uploadedMediaId), ...(content.headerDocument.filename ? { filename: content.headerDocument.filename } : {}) } }] });
      if (content.bodyParams?.length) components.push({ type: "body", parameters: content.bodyParams.map((text) => ({ type: "text", text })) });
      return { ...base, type: "template", template: { name: content.name, language: { code: content.language || "en" }, ...(components.length ? { components } : {}) } };
    }
  }
}

/** Which bytes (if any) need uploading before this message can be sent. */
export function mediaToUpload(content: OutboundContent): Extract<MediaSource, { base64: string }> | null {
  const source = content.kind === "image" || content.kind === "document" ? content.media : content.kind === "template" ? content.headerDocument : undefined;
  return source && "base64" in source ? source : null;
}
