# WhatsApp module

Maibook's WhatsApp module sends and receives WhatsApp messages through the **official WhatsApp Cloud API (Meta Graph API)**.
The existing linked-device (Baileys) bridge is kept as a second provider behind the same interface; it is not changed.

## Layout

| Path | Purpose |
| --- | --- |
| `src/lib/whatsapp/config.ts` | zod-validated env, Graph API version pin, config health (set / missing, never values) |
| `src/lib/whatsapp/types.ts` | `WhatsAppProvider` interface, message content types, connection snapshot |
| `src/lib/whatsapp/errors.ts` | `WhatsAppError` with kinds `rate_limit`, `transient`, `window`, `auth`, `permanent`, `config`; backoff |
| `src/lib/whatsapp/phone.ts` | E.164 normalisation, wa_id, masking |
| `src/lib/whatsapp/window.ts` | 24-hour customer-service window rules |
| `src/lib/whatsapp/templates.ts` | Template registry and parameter checks |
| `src/lib/whatsapp/rate-limit.ts` | Token bucket used by the outbox |
| `src/lib/whatsapp/connection.ts` | Connection-control state machine (Login / QR / Connected / Logout) |
| `src/lib/whatsapp/cloud/*` | Graph API client, payload builder, Cloud provider |
| `src/lib/whatsapp/baileys/provider.ts` | Adapter over the existing bridge (initiate, logout, QR, send) |
| `src/lib/whatsapp/webhook/*` | Signature check, GET handshake, payload parser, status ordering |
| `src/lib/services/whatsapp-inbox.ts` | Store webhook events (deduped), worker processing into contacts/messages/statuses |
| `src/lib/services/whatsapp-outbox.ts` | Enqueue, drain with window check, rate limit, retries, dead-letter |
| `src/lib/services/whatsapp-providers.ts` | Real wiring (db + bridge) for the providers |
| `src/app/api/whatsapp/webhook/route.ts` | Meta callback URL: GET verify, POST signed events |
| `src/worker/whatsapp.ts` | Worker step: process webhooks, drain the outbox |
| `src/app/(app)/whatsapp/module/*` | Admin tab: connection control, config health, messages, send test |
| `prisma/migrations/20261130230000_whatsapp_module` | New tables only: `wa_contacts`, `wa_messages`, `wa_outbox`, `wa_webhook_events`, `wa_status_events` |

## Setup on Meta

Company for verification: **PJ DIGI INDIA (OPC) PVT LTD**. Sending number: a **CallKaro cloud (Vobiz) number**, not the company contact number.

1. **Business portfolio** – business.facebook.com → create or open the portfolio for PJ DIGI INDIA (OPC) PVT LTD → Security Centre → start **Business verification** (certificate of incorporation / GST, matching address and website maibook.co).
2. **Meta app** – developers.facebook.com → My Apps → Create app → type **Business** → attach to that portfolio → add the **WhatsApp** product. Add a privacy-policy URL and switch the app to **Live**.
3. **WhatsApp Business Account (WABA)** – created by the WhatsApp product setup, or in WhatsApp Manager. Note the **WABA ID** (`WHATSAPP_BUSINESS_ACCOUNT_ID`).
4. **Phone number** – WhatsApp Manager → Phone numbers → Add → enter the CallKaro/Vobiz number. The number must not be active on the WhatsApp or WhatsApp Business app. Choose **Voice call** for the code (a cloud number usually cannot receive SMS) and answer it on CallKaro. Set the display name (approval needed) and a 6-digit two-step PIN. Note the **Phone number ID** (`WHATSAPP_PHONE_NUMBER_ID`).
5. **System user token** – Business settings → Users → System users → Add (Admin) → Assign assets: the app and the WABA (full control) → Generate token for the app with `whatsapp_business_messaging` and `whatsapp_business_management`, expiry **Never**. This is `WHATSAPP_ACCESS_TOKEN`.
6. **App secret** – App settings → Basic → App secret → `WHATSAPP_APP_SECRET`.
7. **Webhook** – App dashboard → WhatsApp → Configuration → Callback URL `https://maibook.co/api/whatsapp/webhook`, Verify token = `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (random, 16+ characters) → Verify and save → **Webhook fields: subscribe `messages`**. Make sure the app is subscribed to the WABA (WhatsApp Manager does this; otherwise `POST /{WABA_ID}/subscribed_apps`).
8. **Payment method** – WhatsApp Manager → Payment settings, so template (business-initiated) messages can be billed.
9. **Templates** – WhatsApp Manager → Message templates → create these (category Utility, language English `en`); names must match exactly:

| Name | Header | Body (example) |
| --- | --- | --- |
| `maibook_test` | none | `Maibook WhatsApp test message.` |
| `maibook_session_open` | none | `Hello {{1}}, reply to this message to receive your Maibook updates.` |
| `maibook_report_ready` | Document | `{{1}} {{2}} for {{3}} is attached.` |
| `maibook_statement` | Document | `Statement for {{1}} at {{2}}. Closing balance {{3}}.` |

## Environment

Set on the server only (systemd env file for `maibook-app` and `maibook-worker`), never in git. `.env.example` lists the names.

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `WHATSAPP_PROVIDER` | no | `cloud` | `cloud` or `baileys`: which provider the send-test form and new sends use |
| `WHATSAPP_CLOUD_ENABLED` | yes | `false` | Worker sends from the outbox only when `true` |
| `WHATSAPP_GRAPH_API_VERSION` | no | `v23.0` | Pinned; bump deliberately after reading Meta's changelog |
| `WHATSAPP_GRAPH_BASE_URL` | no | `https://graph.facebook.com` | Tests point this at a mock |
| `WHATSAPP_PHONE_NUMBER_ID` | yes | | From WhatsApp Manager |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | no | | WABA ID, for reference and template tooling |
| `WHATSAPP_ACCESS_TOKEN` | yes | | System user token (secret) |
| `WHATSAPP_APP_SECRET` | yes | | Verifies `X-Hub-Signature-256` (secret) |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | yes | | Webhook GET handshake (secret, 16+ chars) |
| `WHATSAPP_DEFAULT_COUNTRY_CODE` | no | `91` | For numbers typed without a country code |
| `WHATSAPP_RATE_PER_SECOND` | no | `20` | Outbox send rate per worker (Cloud API allows 80/s by default) |
| `WHATSAPP_MAX_ATTEMPTS` | no | `6` | Attempts before a message is dead-lettered |
| `WHATSAPP_TEST_RECIPIENTS` | no | | Comma-separated own numbers allowed in the send-test form |
| `WHATSAPP_DELIVERY_ENABLED`, `WHATSAPP_BRIDGE_URL`, `WHATSAPP_BRIDGE_TOKEN` | linked device | | Existing bridge settings, unchanged |

## Flows

**Inbound / statuses.** Meta → `POST /api/whatsapp/webhook` → HMAC-SHA256 of the raw body with the app secret must match `X-Hub-Signature-256` (else 401) → one insert into `wa_webhook_events` keyed by the body's SHA-256 (Meta retries are ignored) → 200. The worker claims events with `SKIP LOCKED`, parses them, upserts the contact (`last_inbound_at` opens the 24h window), inserts the message once per `wamid`, and records each status once per `wamid + status`. Statuses only move forward (sent → delivered → read); `failed` never overrides delivered/read. A status that arrives before the send result is stored and replayed when the `wamid` is known.

**Outbound.** `enqueueMessage` writes `wa_messages` (QUEUED) + `wa_outbox` (PENDING) in one transaction, with an optional idempotency key. The worker drain takes a rate-limit token, claims one due row, and:
- outside the 24h window, a free-form message is swapped for its fallback template; with no fallback it fails as `window`;
- media bytes are uploaded to `/{phone-number-id}/media` first and removed from the stored payload after sending;
- `rate_limit` / `transient` errors retry with exponential backoff and jitter (Retry-After honoured); `auth` / `permanent` / `window` / `config` errors are dead-lettered at once; after `max_attempts` the row is `DEAD` and the message `FAILED`.

## Connection control (admin tab)

- **Linked device:** no connection → **Login** button → pop-up initiates the bridge (same as the existing Initialize), shows a spinner until a QR exists, and polls every 2 s so a rotated QR replaces the old one. On connect the pop-up closes and the row shows **Connected** with a **Logout** icon (asks for confirmation). Delivery off or bridge not set → **Delivery off**, no buttons. Bridge not answering → **Offline**.
- **Cloud API:** **Connected** or **Not configured** from config health only. No QR, no logout.

## Go-live checklist

- [ ] Business verification approved for PJ DIGI INDIA (OPC) PVT LTD
- [ ] CallKaro/Vobiz number added, verified by voice call, display name approved, two-step PIN set
- [ ] System user token generated (never expires) with both WhatsApp permissions
- [ ] Four templates approved with the exact names above
- [ ] Payment method added to the WABA
- [ ] Env vars set on the server for `maibook-app` and `maibook-worker`; `WHATSAPP_CLOUD_ENABLED=false` at first
- [ ] Deploy (runs the additive migration), then Module tab shows every required item **Set** and Cloud API **Connected**
- [ ] Webhook callback verified in the Meta dashboard and `messages` subscribed
- [ ] Message the business number from an own phone → appears under Messages (opens the 24h window)
- [ ] Set `WHATSAPP_CLOUD_ENABLED=true`, restart the worker, send a test to an own number, watch sent → delivered → read
- [ ] Decide when to switch report delivery from the linked device to the Cloud API and retire Baileys
