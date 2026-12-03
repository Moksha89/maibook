"use client";

import { useEffect, useMemo, useState } from "react";

import { StatusBadge } from "@/components/ui/status-badge";
import { stamp } from "@/lib/format";
import { deliveryStatusLabel, deliveryStatusTone } from "@/lib/services/whatsapp-delivery-status";

export type DeliveryHistoryItem = {
  id: string;
  at: string;
  recipient: string;
  mode: string;
  status: string;
  attemptCount: number;
  lastError: string | null;
  preview: string;
  entity: string;
  caption: string;
  hasFile: boolean;
  fileKind: "image" | "pdf" | "csv" | "file" | "none";
  filename: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
};

function Caption({ text }: { text: string }) {
  const parts = useMemo(() => text.split(/(\*[^*\n]+\*)/g), [text]);
  return (
    <p className="whitespace-pre-wrap break-words text-sm text-[#111b21]">
      {parts.map((part, index) =>
        part.startsWith("*") && part.endsWith("*") && part.length > 2
          ? <strong key={index}>{part.slice(1, -1)}</strong>
          : <span key={index}>{part}</span>,
      )}
    </p>
  );
}

function FilePreview({ row }: { row: DeliveryHistoryItem }) {
  const src = `/api/whatsapp/delivery-file/${row.id}`;
  if (!row.hasFile) return <p className="rounded-md bg-[#fff8e8] px-3 py-2 text-xs text-[#59400f]">File not stored. Captions from older sends are shown below; new sends keep a copy of the file.</p>;
  if (row.fileKind === "image") return <img src={src} alt={row.filename || "Sent image"} className="max-h-80 max-w-full rounded-md border bg-[#f0f2f5] object-contain" />;
  if (row.fileKind === "pdf") {
    return (
      <div className="space-y-2">
        <iframe title={row.filename || "Sent PDF"} src={src} className="h-80 w-full rounded-md border bg-white" />
        <a href={src} target="_blank" rel="noreferrer" className="text-xs font-semibold text-[#0b5cab] hover:underline">Open PDF</a>
      </div>
    );
  }
  if (row.fileKind === "csv") {
    return (
      <div className="space-y-2">
        <CsvPreview src={src} />
        <a href={src} download={row.filename || "file.csv"} className="text-xs font-semibold text-[#0b5cab] hover:underline">Download CSV</a>
      </div>
    );
  }
  return <a href={src} target="_blank" rel="noreferrer" className="text-sm font-semibold text-[#0b5cab] hover:underline">{row.filename || "Open file"}</a>;
}

function CsvPreview({ src }: { src: string }) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch(src).then((res) => {
      if (!res.ok) throw new Error("missing");
      return res.text();
    }).then((text) => {
      if (cancelled) return;
      const parsed = text.split(/\r?\n/).filter((line) => line.length).slice(0, 40).map((line) => line.split(","));
      setRows(parsed);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [src]);
  if (error) return <p className="text-xs text-[#647386]">The CSV could not be previewed.</p>;
  if (!rows) return <p className="text-xs text-[#647386]">Loading preview…</p>;
  return (
    <div className="max-h-64 overflow-auto rounded-md border">
      <table className="w-full text-left text-[11px]">
        <tbody>{rows.map((row, index) => <tr key={index} className={index === 0 ? "bg-[#fff4d7] font-semibold" : "border-t"}>{row.map((cell, cellIndex) => <td key={cellIndex} className="px-2 py-1">{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function DeliveryHistoryTable({ rows }: { rows: DeliveryHistoryItem[] }) {
  const [open, setOpen] = useState<DeliveryHistoryItem | null>(null);
  return (
    <>
      <div className="overflow-x-auto"><table data-nofilter className="w-full min-w-[900px] text-left text-xs">
        <thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">Sent</th><th className="px-3 py-2">Recipient</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Linked</th><th className="px-3 py-2">Status</th><th className="px-3 py-2 text-right">Retries</th><th className="px-3 py-2">Failure</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id} className="cursor-pointer border-t hover:bg-[#fffaf0]" onClick={() => setOpen(row)}>
          <td className="whitespace-nowrap px-3 py-2">{stamp(row.at)}</td>
          <td className="px-3 py-2 font-mono">{row.recipient}</td>
          <td className="px-3 py-2">{row.preview}</td>
          <td className="px-3 py-2">{row.entity}</td>
          <td className="px-3 py-2">
            <StatusBadge tone={deliveryStatusTone(row.status)}>{deliveryStatusLabel(row.status)}</StatusBadge>
            <div className="mt-0.5 text-[10px] leading-4 text-[#647386]">
              {row.sentAt ? <>Sent {stamp(row.sentAt)}</> : null}
              {row.deliveredAt ? <><br />Delivered {stamp(row.deliveredAt)}</> : null}
              {row.readAt ? <><br />Read {stamp(row.readAt)}</> : null}
            </div>
          </td>
          <td className="px-3 py-2 text-right font-mono">{Math.max(0, row.attemptCount - 1)}</td>
          <td className="max-w-[260px] truncate px-3 py-2" title={row.lastError || undefined}>{row.lastError || "-"}</td>
        </tr>)}</tbody>
      </table></div>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Sent message" onClick={() => setOpen(null)}>
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg bg-white p-4 shadow-xl" onClick={(event) => event.stopPropagation()}>
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#111b21]">What was sent</h3>
                <p className="text-[11px] text-[#647386]">{open.entity} · {stamp(open.at)}</p>
              </div>
              <button type="button" className="rounded px-2 py-1 text-xs font-semibold text-[#54656f] hover:bg-[#f0f2f5]" onClick={() => setOpen(null)}>Close</button>
            </div>
            <div className="space-y-3">
              <FilePreview row={open} />
              {open.caption ? <Caption text={open.caption} /> : <p className="text-xs text-[#647386]">No caption was sent with this message.</p>}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
