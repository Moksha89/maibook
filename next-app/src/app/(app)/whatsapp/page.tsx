import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { LiveRefresh } from "@/components/ui/live-refresh";
import { Tabs } from "@/components/ui/tabs";
import { SmartFilter } from "@/components/ui/smart-filter";
import { hasPermission, requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { pageRows } from "@/lib/paging";
import { connectionStateAction } from "./module/actions";
import { ConnectionControl } from "./module/connection-control";
import { ConnectionDetails } from "./connection-details";
import { DeliveryForm } from "./delivery-form";
import { stamp } from "@/lib/format";
import { conversationMessages, listConversations, refreshChatsFromBridge, type ConversationItem, type ConversationMessage } from "@/lib/services/whatsapp-chat";
import { WhatsAppChat } from "./whatsapp-chat";
import { DeliveryHistoryTable, type DeliveryHistoryItem } from "./delivery-history-preview";

export const metadata: Metadata = { title: "WhatsApp" };

type HistoryRow = DeliveryHistoryItem & { atDate: Date };

function fileKindOf(kind: string, filename?: string | null): DeliveryHistoryItem["fileKind"] {
  const name = (filename || "").toLowerCase();
  if (kind === "IMAGE" || name.endsWith(".png") || name.endsWith(".jpg") || name.endsWith(".jpeg") || name.endsWith(".webp")) return "image";
  if (name.endsWith(".pdf") || kind === "DOCUMENT" && name.endsWith(".pdf")) return "pdf";
  if (name.endsWith(".csv") || name.endsWith(".xlsx")) return "csv";
  if (kind === "DOCUMENT" || kind === "IMAGE") return filename ? "file" : "none";
  return "none";
}

function iso(value: Date | null | undefined) {
  return value ? value.toISOString() : null;
}

export default async function WhatsAppPage({ searchParams }: { searchParams: Promise<{ tab?: string; status?: string; page?: string; chat?: string }> }) {
  await requirePermission("whatsapp.read");
  const session = await requireSession();
  const query = await searchParams;
  const tab = query.tab === "chat" ? "chat" : "history";
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  const accessFilter = superAdmin ? {} : { userAccess: { some: { userId: session.userId } } };
  const [connection, canConnect, canDisconnect, canSend, reports, deliveries, messages] = await Promise.all([
    db.whatsAppConnection.findUnique({ where: { name: "Primary" } }),
    hasPermission("whatsapp.connect"),
    hasPermission("whatsapp.disconnect"),
    hasPermission("whatsapp.send"),
    db.generatedReport.findMany({ where: { company: accessFilter }, include: { company: { select: { name: true } } }, orderBy: { generatedAt: "desc" }, take: 50 }),
    db.reportDelivery.findMany({ where: { report: { company: accessFilter } }, include: { report: { include: { company: { select: { name: true } } } } }, orderBy: { createdAt: "desc" } }),
    db.whatsAppMessage.findMany({ orderBy: { createdAt: "desc" }, take: 2000 }),
  ]);
  let conversations: ConversationItem[] = [];
  let thread: { messages: ConversationMessage[]; more: boolean } = { messages: [], more: false };
  let activeKey: string | undefined;
  if (tab === "chat" && connection) {
    // Chats come only from the linked phone. (They used to be seeded from delivery history when empty, which brought old chats back after a logout.)
    await refreshChatsFromBridge(connection).catch(() => undefined);
    conversations = await listConversations(connection.id);
    const active = query.chat ? conversations.find((item) => item.key === query.chat || item.jids.includes(query.chat!)) : undefined;
    activeKey = active?.key;
    if (active) thread = await conversationMessages(connection.id, active.jids, { limit: 60 });
  }
  const linked = await connectionStateAction("baileys");
  const reportOptions = reports.map((report) => ({ id: report.id, label: `${report.company?.name || "Company"} · ${report.type.replaceAll("_", " ")} · ${report.format} · ${stamp(report.generatedAt)}` }));
  const enabled = process.env.WHATSAPP_DELIVERY_ENABLED === "true";
  const byDelivery = new Map(deliveries.map((row) => [row.id, row]));
  const used = new Set<string>();
  const history: HistoryRow[] = [];
  for (const message of messages) {
    const delivery = message.deliveryId ? byDelivery.get(message.deliveryId) : undefined;
    if (message.deliveryId) used.add(message.deliveryId);
    const report = delivery?.report;
    const at = message.sentAt ?? message.createdAt;
    history.push({
      id: message.id,
      at: at.toISOString(),
      atDate: at,
      recipient: message.recipient,
      mode: message.mode,
      status: message.status,
      attemptCount: message.attemptCount,
      lastError: message.lastError,
      preview: report ? `${report.type.replaceAll("_", " ")} · ${report.format}` : message.mode.replaceAll("_", " "),
      entity: report ? `${report.company?.name || "Company"} · ${report.type.replaceAll("_", " ")}` : "Outbound message",
      caption: "",
      hasFile: false,
      fileKind: "none",
      filename: null,
      sentAt: iso(message.sentAt),
      deliveredAt: iso(message.deliveredAt),
      readAt: null,
    });
  }
  for (const delivery of deliveries) {
    if (used.has(delivery.id)) continue;
    const at = delivery.sentAt ?? delivery.createdAt;
    history.push({
      id: delivery.id,
      at: at.toISOString(),
      atDate: at,
      recipient: delivery.recipient,
      mode: delivery.mode,
      status: delivery.status,
      attemptCount: delivery.attemptCount,
      lastError: delivery.lastError,
      preview: `${delivery.report.type.replaceAll("_", " ")} · ${delivery.report.format}`,
      entity: `${delivery.report.company?.name || "Company"} · ${delivery.report.type.replaceAll("_", " ")}`,
      caption: "",
      hasFile: false,
      fileKind: "none",
      filename: null,
      sentAt: iso(delivery.sentAt),
      deliveredAt: iso(delivery.deliveredAt),
      readAt: null,
    });
  }
  // Sends from the WhatsApp icon on a company's agent page are stored by the WhatsApp module (wa_messages), not as report deliveries;
  // include them here, limited to companies the user can access (the audit row written with each send carries the company).
  const moduleSends = await db.waMessage.findMany({ where: { direction: "OUTBOUND" }, include: { contact: true }, orderBy: { createdAt: "desc" }, take: 500 });
  if (moduleSends.length) {
    const audits = await db.auditLog.findMany({ where: { entityType: "WaMessage", entityId: { in: moduleSends.map((row) => row.id) }, action: { startsWith: "whatsapp.agent_report" }, ...(superAdmin ? {} : { company: accessFilter }) }, select: { entityId: true, company: { select: { name: true } } } });
    const auditByMessage = new Map(audits.map((row) => [row.entityId, row]));
    for (const message of moduleSends) {
      const audit = auditByMessage.get(message.id);
      if (!audit && !superAdmin) continue;
      const payload = message.payload as { storedFile?: { filePath?: string; filename?: string; mime?: string } } | null;
      const stored = payload?.storedFile;
      const at = message.sentAt ?? message.createdAt;
      const status = message.status === "SENDING" ? "QUEUED" : message.status;
      history.push({
        id: message.id,
        at: at.toISOString(),
        atDate: at,
        recipient: message.contact.e164,
        mode: message.kind,
        status,
        attemptCount: 1,
        lastError: message.errorMessage,
        preview: `Agent entries · ${message.kind === "IMAGE" ? (message.body ? "text + image" : "image") : message.kind.toLowerCase()}`,
        entity: audit ? `${audit.company?.name || "Company"} · agent entries` : "Outbound message",
        caption: message.body ?? "",
        hasFile: Boolean(stored?.filePath),
        fileKind: stored?.filePath ? fileKindOf(message.kind, stored.filename) : "none",
        filename: stored?.filename ?? null,
        sentAt: iso(message.sentAt),
        deliveredAt: iso(message.deliveredAt),
        readAt: iso(message.readAt),
      });
    }
  }
  history.sort((left, right) => right.atDate.getTime() - left.atDate.getTime());
  const status = query.status || "";
  const filtered = status ? history.filter((row) => row.status === status) : history;
  const paged = pageRows(filtered, query.page);
  return <>
    <LiveRefresh active={tab === "chat" || connection?.status === "INITIALIZING" || connection?.status === "QR_READY"} intervalMs={tab === "chat" ? 5000 : 3000} />
    <PageHeader title="WhatsApp" actions={<>
      <ConnectionControl provider="baileys" view={linked.view} canConnect={canConnect} canDisconnect={canDisconnect} iconTrigger />
      <ConnectionDetails status={linked.view.label} delivery={enabled} phone={connection?.phoneNumber ?? null} lastConnected={stamp(connection?.lastConnectedAt)} lastError={connection?.lastError ?? null} />
    </>} />
    {canSend && reportOptions.length ? <DeliveryForm reports={reportOptions} /> : null}
    <Tabs className="mt-3 mb-3" label="WhatsApp history" minTabWidth={160} active={tab} items={[{ key: "history", label: "Delivery history", href: "/whatsapp?tab=history" }, { key: "chat", label: "Web WhatsApp", href: "/whatsapp?tab=chat" }]} />
    {tab === "chat" ? (
      <WhatsAppChat conversations={conversations} activeKey={activeKey} messages={thread.messages} more={thread.more} connected={connection?.status === "CONNECTED"} />
    ) : (
      <section className="overflow-hidden rounded-lg border bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
          <h2 className="text-sm font-bold">Delivery history</h2>
          <SmartFilter keep={{ tab: "history" }} values={status ? { status } : {}} fields={[{ name: "status", label: "Delivery status", type: "select", options: [{ value: "QUEUED", label: "Queued" }, { value: "SENT", label: "Sent" }, { value: "DELIVERED", label: "Delivered" }, { value: "READ", label: "Read" }, { value: "FAILED", label: "Failed" }] }]} />
        </div>
        <DeliveryHistoryTable rows={paged.rows.map(({ atDate: _atDate, ...row }) => row)} />
        {!filtered.length ? <p className="px-3 py-8 text-center text-xs text-[#647386]">No delivery attempts have been recorded.</p> : null}
        <Pagination pathname="/whatsapp" params={{ tab: "history", status }} page={paged.current} pages={paged.pages} total={paged.total} />
      </section>
    )}
  </>;
}
