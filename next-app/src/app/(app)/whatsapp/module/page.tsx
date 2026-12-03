import { redirect } from "next/navigation";

/** The Module tab was removed from the WhatsApp section; keep this route as a redirect. */
export default function WhatsAppModulePage() {
  redirect("/whatsapp");
}
