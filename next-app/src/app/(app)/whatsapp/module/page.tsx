import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tabs } from "@/components/ui/tabs";
import { hasPermission, requirePermission } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { stamp } from "@/lib/format";
import { activeProvider, configHealth, readEnv } from "@/lib/whatsapp/config";
import { maskPhone } from "@/lib/whatsapp/phone";
import { TEMPLATE_REGISTRY } from "@/lib/whatsapp/templates";
import { connectionStateAction } from "./actions";
import { ConnectionControl } from "./connection-control";
import { TestSendForm } from "./test-send-form";

export const metadata: Metadata = { title: "WhatsApp module" };
export const dynamic = "force-dynamic";

const tone = (status: string) => status === "READ" || status === "DELIVERED" || status === "RECEIVED" ? "success" as const : status === "FAILED" ? "danger" as const : status === "SENT" ? "neutral" as const : "warning" as const;
const th = "px-3 py-2";

export default async function WhatsAppModulePage() {
  await requirePermission("whatsapp.read");
  const [canConnect, canDisconnect, canSend, cloud, linked, messages, events] = await Promise.all([
    hasPermission("whatsapp.connect"), hasPermission("whatsapp.disconnect"), hasPermission("whatsapp.send"),
    connectionStateAction("cloud"), connectionStateAction("baileys"),
    db.waMessage.findMany({ include: { contact: true }, orderBy: { createdAt: "desc" }, take: 50 }),
    db.waWebhookEvent.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const primary = activeProvider();
  let env: ReturnType<typeof readEnv> | null = null;
  try { env = readEnv(); } catch { env = null; }
  const health = configHealth();
  const recipients = (env?.WHATSAPP_TEST_RECIPIENTS ?? "").split(/[\s,;]+/).filter(Boolean).map((value) => ({ value, label: maskPhone(value.startsWith("+") ? value : `+${value}`) }));
  const templates = Object.values(TEMPLATE_REGISTRY).map((item) => ({ name: item.name, params: item.bodyParams.length }));
  const rows = [
    { key: "cloud" as const, label: "Cloud API", state: cloud },
    { key: "baileys" as const, label: "Linked device", state: linked },
  ];
  return <>
    <PageHeader title="WhatsApp" actions={canSend && recipients.length ? <TestSendForm recipients={recipients} templates={templates} /> : null} />
    <Tabs className="mb-3" label="WhatsApp" minTabWidth={140} active="module" items={[{ key: "history", label: "Delivery history", href: "/whatsapp?tab=history" }, { key: "chat", label: "Web WhatsApp", href: "/whatsapp?tab=chat" }, { key: "module", label: "Module", href: "/whatsapp/module" }]} />
    <div className="mb-3 grid gap-3 lg:grid-cols-2">
      <section className="rounded-lg border bg-white">
        <h2 className="border-b px-3 py-2 text-sm font-bold">Connection</h2>
        <table className="w-full text-left text-xs"><tbody>{rows.map((row) => <tr key={row.key} className="border-t first:border-t-0">
          <td className="px-3 py-2 font-semibold">{row.label}{row.key === primary ? <span className="ml-1.5"><StatusBadge>Primary</StatusBadge></span> : null}</td>
          <td className="px-3 py-2 font-mono">{row.state.phone ? maskPhone(row.state.phone.startsWith("+") ? row.state.phone : `+${row.state.phone}`) : ""}</td>
          <td className="px-3 py-2"><div className="flex justify-end"><ConnectionControl provider={row.key} view={row.state.view} canConnect={canConnect} canDisconnect={canDisconnect} /></div></td>
        </tr>)}</tbody></table>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 border-t px-3 py-2 text-xs">
          <dt className="text-[#647386]">Graph API</dt><dd className="font-mono">{env?.WHATSAPP_GRAPH_API_VERSION ?? "-"}</dd>
          <dt className="text-[#647386]">Cloud sending</dt><dd>{env?.WHATSAPP_CLOUD_ENABLED ? "On" : "Off"}</dd>
          <dt className="text-[#647386]">Linked delivery</dt><dd>{env?.WHATSAPP_DELIVERY_ENABLED ? "On" : "Off"}</dd>
          <dt className="text-[#647386]">Webhook events</dt><dd>{events.length ? events.map((row) => `${row.status.toLowerCase()} ${row._count._all}`).join(" · ") : "0"}</dd>
        </dl>
      </section>
      <section className="rounded-lg border bg-white">
        <h2 className="border-b px-3 py-2 text-sm font-bold">Config</h2>
        <table data-nofilter className="w-full text-left text-xs"><tbody>{health.map((item) => <tr key={item.name} className="border-t first:border-t-0">
          <td className="px-3 py-1.5 font-mono">{item.name}</td>
          <td className="px-3 py-1.5 text-[#647386]">{item.group === "cloud" ? "Cloud" : "Linked"}</td>
          <td className="px-3 py-1.5 text-right">{item.invalid ? <StatusBadge tone="danger">Invalid</StatusBadge> : item.set ? <StatusBadge tone="success">Set</StatusBadge> : <StatusBadge tone={item.required ? "warning" : "neutral"}>Missing</StatusBadge>}</td>
        </tr>)}</tbody></table>
      </section>
    </div>
    <section className="overflow-hidden rounded-lg border bg-white">
      <h2 className="border-b px-3 py-2 text-sm font-bold">Messages</h2>
      <div className="overflow-x-auto"><table data-nofilter className="w-full min-w-[820px] text-left text-xs">
        <thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className={th}>Time</th><th className={th}>Dir</th><th className={th}>Number</th><th className={th}>Type</th><th className={th}>Text</th><th className={th}>Status</th><th className={th}>Error</th></tr></thead>
        <tbody>{messages.map((row) => <tr key={row.id} className="border-t">
          <td className="whitespace-nowrap px-3 py-2">{stamp(row.receivedAt ?? row.createdAt)}</td>
          <td className="px-3 py-2">{row.direction === "INBOUND" ? "In" : "Out"}</td>
          <td className="px-3 py-2 font-mono">{maskPhone(row.contact.e164)}</td>
          <td className="px-3 py-2">{row.templateName ?? row.kind.toLowerCase()}</td>
          <td className="max-w-[260px] truncate px-3 py-2" title={row.body ?? undefined}>{row.body ?? "-"}</td>
          <td className="px-3 py-2"><StatusBadge tone={tone(row.status)}>{row.status.toLowerCase()}</StatusBadge></td>
          <td className="max-w-[240px] truncate px-3 py-2" title={row.errorMessage ?? undefined}>{row.errorMessage ?? "-"}</td>
        </tr>)}</tbody>
      </table></div>
      {!messages.length ? <p className="px-3 py-8 text-center text-xs text-[#647386]">No messages.</p> : null}
    </section>
  </>;
}
