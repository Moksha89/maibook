"use client";

import Link from "next/link";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, FileText, Image as ImageIcon, LoaderCircle, MapPin, Mic, Search, Sticker, User, Users, Video } from "lucide-react";

import { chatClock, chatDayLabel, chatListTime } from "@/lib/format";
import type { ConversationItem, ConversationMessage } from "@/lib/services/whatsapp-chat";
import { loadEarlierMessagesAction, loadOlderMessagesAction, openChatAction } from "./actions";

const AVATAR = ["#53bdeb", "#00a884", "#7f66ff", "#ff8a00", "#02a698", "#dc6c00", "#d3396d", "#5f66cd"];
const SENDER = ["#06cf9c", "#7f66ff", "#e26ab6", "#ff8a00", "#53bdeb", "#d3396d", "#25a244"];

function hashOf(key: string) { let hash = 0; for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0; return hash; }
function initials(name: string) {
  const clean = name.replace(/^[~+]\s*/, "");
  if (/^[\d\s]+$/.test(clean)) return "#";
  const parts = clean.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "?";
}
/** Server actions get FormData: the server's firewall rejects text/plain posts. */
function form(fields: Record<string, string>) { const data = new FormData(); for (const [key, value] of Object.entries(fields)) data.set(key, value); return data; }

function Avatar({ item, size = 40 }: { item: Pick<ConversationItem, "key" | "name" | "isGroup">; size?: number }) {
  return (
    <span className="grid shrink-0 place-items-center rounded-full font-bold text-white" style={{ width: size, height: size, fontSize: size * 0.34, background: AVATAR[hashOf(item.key) % AVATAR.length] }}>
      {item.isGroup ? <Users className="size-[45%]" aria-hidden /> : initials(item.name)}
    </span>
  );
}

function Ticks({ ack }: { ack: ConversationMessage["ack"] | null }) {
  if (ack === "FAILED") return <span className="font-bold text-[#e54d42]" title="Failed">!</span>;
  if (ack === "PENDING") return <span title="Pending">🕓</span>;
  const double = ack === "DELIVERED" || ack === "READ";
  return <span className={ack === "READ" ? "text-[#53bdeb]" : "text-[#8696a0]"} title={ack === "READ" ? "Read" : double ? "Delivered" : "Sent"}>{double ? "✓✓" : "✓"}</span>;
}

const MEDIA: Record<string, { icon: typeof ImageIcon; label: string }> = {
  IMAGE: { icon: ImageIcon, label: "Photo" },
  VIDEO: { icon: Video, label: "Video" },
  AUDIO: { icon: Mic, label: "Voice message" },
  DOCUMENT: { icon: FileText, label: "Document" },
  STICKER: { icon: Sticker, label: "Sticker" },
  LOCATION: { icon: MapPin, label: "Location" },
  CONTACT: { icon: User, label: "Contact" },
};

function ChatMedia({ message, kind }: { message: ConversationMessage; kind: "image" | "video" | "audio" | "file" }) {
  const src = `/api/whatsapp/chat-media/${message.id}`;
  const [failed, setFailed] = useState(false);
  if (failed) {
    const media = MEDIA[message.mediaType] || MEDIA.DOCUMENT;
    const Icon = media.icon;
    return <div className="flex h-20 items-center gap-2 rounded-md bg-black/[0.04] px-2.5 text-[12.5px] text-[#667781]"><Icon className="size-5 shrink-0" aria-hidden />{media.label} unavailable</div>;
  }
  if (kind === "image") return <img src={src} alt={message.body || "Photo"} onError={() => setFailed(true)} className="max-h-64 max-w-full rounded-md bg-black/[0.04] object-contain" />;
  if (kind === "video") return <video src={src} controls onError={() => setFailed(true)} className="max-h-64 max-w-full rounded-md bg-black/[0.04]" />;
  if (kind === "audio") return <audio src={src} controls onError={() => setFailed(true)} className="w-full max-w-[240px]" />;
  return <a href={src} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-md bg-black/[0.04] px-2.5 py-2 text-[12.5px] text-[#3b4a54] hover:bg-black/[0.07]"><FileText className="size-5 shrink-0 text-[#54656f]" aria-hidden /><span className="truncate">{message.mediaFilename || "Document"}</span></a>;
}

function MessageBody({ message }: { message: ConversationMessage }) {
  const text = (message.body || "").trim();
  if (message.mediaType === "TEXT") return <p className="whitespace-pre-wrap break-words">{text}</p>;
  if (message.mediaType === "UNKNOWN") return <p className="italic text-[#667781]">{text || "Unsupported message"}</p>;
  if (message.mediaType === "IMAGE" || message.mediaType === "STICKER") return <div className="min-w-[180px]"><ChatMedia message={message} kind="image" />{text ? <p className="mt-1 whitespace-pre-wrap break-words">{text}</p> : null}</div>;
  if (message.mediaType === "VIDEO") return <div className="min-w-[180px]"><ChatMedia message={message} kind="video" />{text ? <p className="mt-1 whitespace-pre-wrap break-words">{text}</p> : null}</div>;
  if (message.mediaType === "AUDIO") return <ChatMedia message={message} kind="audio" />;
  const media = MEDIA[message.mediaType] || MEDIA.DOCUMENT;
  const Icon = media.icon;
  const label = message.mediaType === "DOCUMENT" ? message.mediaFilename || text || media.label : message.mediaType === "CONTACT" || message.mediaType === "LOCATION" ? text || media.label : media.label;
  const caption = message.mediaType === "DOCUMENT" || message.mediaType === "CONTACT" || message.mediaType === "LOCATION" ? "" : text;
  return (
    <div className="min-w-[180px]">
      {message.mediaType === "DOCUMENT" ? <ChatMedia message={message} kind="file" /> : (
        <div className="flex items-center gap-2 rounded-md bg-black/[0.04] px-2.5 py-2">
          <Icon className="size-5 shrink-0 text-[#54656f]" aria-hidden />
          <span className="truncate text-[12.5px] text-[#3b4a54]">{label}</span>
        </div>
      )}
      {caption ? <p className="mt-1 whitespace-pre-wrap break-words">{caption}</p> : null}
    </div>
  );
}

function ConversationList({ conversations, activeKey }: { conversations: ConversationItem[]; activeKey?: string }) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return conversations;
    const digits = term.replace(/\D/g, "");
    return conversations.filter((item) => item.name.toLowerCase().includes(term) || (item.lastPreview || "").toLowerCase().includes(term) || (digits.length >= 3 && (item.phone || "").replace(/\D/g, "").includes(digits)));
  }, [conversations, query]);
  return (
    <aside className={`${activeKey ? "hidden md:flex" : "flex"} min-h-0 w-full flex-col border-[#e9edef] bg-white md:w-[340px] md:shrink-0 md:border-r`}>
      <div className="flex h-14 items-center justify-between bg-[#f0f2f5] px-4">
        <h2 className="text-[15px] font-bold text-[#111b21]">Chats</h2>
        <span className="text-[11px] text-[#667781]">{conversations.length}</span>
      </div>
      <div className="border-b border-[#e9edef] px-3 py-2">
        <label className="flex items-center gap-2 rounded-lg bg-[#f0f2f5] px-3 py-1.5">
          <Search className="size-4 text-[#54656f]" aria-hidden />
          <input type="search" autoComplete="off" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search" aria-label="Search chats" className="w-full bg-transparent text-[13px] text-[#111b21] outline-none placeholder:text-[#667781]" />
        </label>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {shown.map((item) => (
          <li key={item.key}>
            <Link
              prefetch={false}
              scroll={false}
              href={`/whatsapp?tab=chat&chat=${encodeURIComponent(item.key)}`}
              onClick={() => { if (item.unreadCount) void openChatAction(form({ jid: item.key })); }}
              className={`flex items-center gap-3 px-3 ${item.key === activeKey ? "bg-[#f0f2f5]" : "hover:bg-[#f5f6f6]"}`}
            >
              <Avatar item={item} size={46} />
              <span className="flex min-w-0 flex-1 flex-col border-b border-[#e9edef] py-2.5">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[15px] text-[#111b21]">{item.name}</span>
                  <span className={`shrink-0 text-[11px] ${item.unreadCount ? "font-semibold text-[#00a884]" : "text-[#667781]"}`}>{item.lastMessageAt ? chatListTime(item.lastMessageAt) : ""}</span>
                </span>
                <span className="mt-0.5 flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1 text-[13px] text-[#667781]">
                    {item.lastDirection === "OUT" ? <Ticks ack={item.lastAck} /> : null}
                    <span className="truncate">{item.lastPreview || ""}</span>
                  </span>
                  {item.unreadCount ? <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-[#25d366] px-1.5 text-[11px] font-bold text-white">{item.unreadCount > 99 ? "99+" : item.unreadCount}</span> : null}
                </span>
              </span>
            </Link>
          </li>
        ))}
        {!shown.length ? <li className="px-3 py-10 text-center text-xs text-[#667781]">{conversations.length ? "No chats match." : "No chats yet."}</li> : null}
      </ul>
    </aside>
  );
}

type Row = { type: "day"; key: string; label: string } | { type: "message"; key: string; message: ConversationMessage; first: boolean };

function rowsOf(messages: ConversationMessage[]) {
  const rows: Row[] = [];
  let day = "";
  let previous: ConversationMessage | null = null;
  for (const message of messages) {
    const label = chatDayLabel(message.timestamp);
    if (label !== day) { rows.push({ type: "day", key: `d-${label}-${message.id}`, label }); day = label; previous = null; }
    const first = !previous || previous.fromMe !== message.fromMe || previous.sender !== message.sender;
    rows.push({ type: "message", key: message.id, message, first });
    previous = message;
  }
  return rows;
}

function mergeMessages(older: ConversationMessage[], latest: ConversationMessage[]) {
  const map = new Map<string, ConversationMessage>();
  for (const message of [...older, ...latest]) map.set(message.id, message);
  return [...map.values()].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
}

function Thread({ conversation, latest, more: initialMore }: { conversation: ConversationItem; latest: ConversationMessage[]; more: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [older, setOlder] = useState<ConversationMessage[]>([]);
  const [pagedMore, setMore] = useState<boolean | null>(null);
  const more = pagedMore ?? initialMore;
  const [loading, setLoading] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [phoneAsked, setPhoneAsked] = useState(false);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const messages = useMemo(() => mergeMessages(older, latest), [older, latest]);
  const rows = useMemo(() => rowsOf(messages), [messages]);
  const newestId = messages[messages.length - 1]?.id;

  // Open at the newest message; follow new ones only while already at the bottom.
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (anchor.current) { el.scrollTop = el.scrollHeight - anchor.current.height + anchor.current.top; anchor.current = null; return; }
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [rows.length, newestId]);

  const loadOlder = useCallback(async () => {
    const el = scroller.current;
    const oldest = messages[0];
    if (!el || !oldest || loading || !more) return;
    setLoading(true);
    try {
      const page = await loadOlderMessagesAction(form({ key: conversation.key, before: String(new Date(oldest.timestamp).getTime()) }));
      anchor.current = { height: el.scrollHeight, top: el.scrollTop };
      setOlder((current) => mergeMessages(page.messages, current));
      setMore(page.more);
    } catch { /* try again on the next scroll */ }
    finally { setLoading(false); }
  }, [messages, loading, more, conversation.key]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = bottom;
    setAtBottom(bottom);
    if (el.scrollTop < 120) void loadOlder();
  };

  const subtitle = conversation.isGroup ? "Group" : conversation.phone && conversation.phone !== conversation.name ? conversation.phone : conversation.key.endsWith("@lid") ? "Private number" : "";
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-3 border-l border-[#d1d7db] bg-[#f0f2f5] px-3 md:border-l-0">
        <Link href="/whatsapp?tab=chat" scroll={false} aria-label="Back to chats" className="grid size-8 place-items-center rounded-full text-[#54656f] hover:bg-black/5 md:hidden"><ArrowLeft className="size-5" /></Link>
        <Avatar item={conversation} size={40} />
        <div className="min-w-0">
          <h2 className="truncate text-[15px] font-semibold text-[#111b21]">{conversation.name}</h2>
          {subtitle ? <p className="truncate text-[12px] text-[#667781]">{subtitle}</p> : null}
        </div>
      </header>
      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto bg-[#efeae2] px-3 py-2 sm:px-[6%]" style={{ backgroundImage: "radial-gradient(rgba(0,0,0,0.035) 1px, transparent 1px)", backgroundSize: "18px 18px" }}>
        <div className="flex justify-center py-1.5">
          {loading ? <LoaderCircle className="size-5 animate-spin text-[#00a884]" aria-label="Loading older messages" />
            : !more ? (phoneAsked
              ? <span className="rounded-md bg-[#fffef5] px-3 py-1 text-[11px] text-[#54656f] shadow-sm">Asked the phone for older messages</span>
              : <form action={loadEarlierMessagesAction} onSubmit={() => setPhoneAsked(true)}><input type="hidden" name="jid" value={conversation.key} /><button type="submit" className="rounded-full bg-white/95 px-3 py-1 text-[11px] font-semibold text-[#008069] shadow-sm hover:bg-white">Load older from phone</button></form>)
            : null}
        </div>
        {rows.map((row) => row.type === "day" ? (
          <div key={row.key} className="my-2 flex justify-center">
            <span className="rounded-lg bg-white px-3 py-1 text-[11.5px] font-medium uppercase text-[#54656f] shadow-sm">{row.label}</span>
          </div>
        ) : (
          <div key={row.key} className={`flex ${row.message.fromMe ? "justify-end" : "justify-start"} ${row.first ? "mt-2" : "mt-0.5"}`}>
            <div className={`relative max-w-[85%] rounded-lg px-2 pb-1 pt-1.5 text-[14px] leading-[19px] text-[#111b21] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] sm:max-w-[65%] ${row.message.fromMe ? "bg-[#d9fdd3]" : "bg-white"} ${row.first ? (row.message.fromMe ? "rounded-tr-none" : "rounded-tl-none") : ""}`}>
              {conversation.isGroup && !row.message.fromMe && row.first && row.message.sender ? <p className="mb-0.5 text-[12.5px] font-semibold" style={{ color: SENDER[hashOf(row.message.sender) % SENDER.length] }}>{row.message.sender}</p> : null}
              <MessageBody message={row.message} />
              <p className="-mt-0.5 flex items-center justify-end gap-1 pl-10 text-[11px] leading-4 text-[#667781]">
                <span>{chatClock(row.message.timestamp)}</span>
                {row.message.fromMe ? <Ticks ack={row.message.ack} /> : null}
              </p>
            </div>
          </div>
        ))}
        {!rows.length ? <p className="py-16 text-center text-xs text-[#667781]">No messages stored for this chat.</p> : null}
      </div>
      {!atBottom ? (
        <button type="button" aria-label="Scroll to newest" onClick={() => { const el = scroller.current; if (el) { stick.current = true; el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); } }} className="absolute bottom-4 right-4 grid size-10 place-items-center rounded-full bg-white text-[#54656f] shadow-md hover:bg-[#f5f6f6]">
          <ChevronDown className="size-5" />
        </button>
      ) : null}
    </div>
  );
}

export function WhatsAppChat({ conversations, activeKey, messages, more, connected }: { conversations: ConversationItem[]; activeKey?: string; messages: ConversationMessage[]; more: boolean; connected: boolean }) {
  const current = conversations.find((item) => item.key === activeKey);
  return (
    <section className="flex h-[calc(100dvh-220px)] min-h-[460px] overflow-hidden rounded-lg border border-[#d1d7db] bg-white shadow-sm">
      <ConversationList conversations={conversations} activeKey={current?.key} />
      <div className={`${current ? "flex" : "hidden md:flex"} min-h-0 min-w-0 flex-1 flex-col bg-[#efeae2]`}>
        {current ? <Thread key={current.key} conversation={current} latest={messages} more={more} /> : (
          <div className="grid flex-1 place-items-center border-b-[6px] border-[#25d366] bg-[#f0f2f5] text-center">
            <div>
              <p className="text-[22px] font-light text-[#41525d]">Web WhatsApp</p>
              <p className="mt-2 text-[13px] text-[#667781]">{connected ? "Select a chat." : "WhatsApp is not connected."}</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
