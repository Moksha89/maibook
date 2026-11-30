import { z } from "zod";

/**
 * WhatsApp module configuration. Values come only from the environment (never the repo);
 * see next-app/.env.example for the names and docs/whatsapp.md for where each comes from.
 */

/** Graph API version is pinned here so a Meta release never changes behaviour silently. Override with WHATSAPP_GRAPH_API_VERSION. */
export const DEFAULT_GRAPH_API_VERSION = "v23.0";

const bool = z.preprocess((value) => (typeof value === "string" ? value.trim().toLowerCase() : value), z.enum(["true", "false", "1", "0", ""]).optional())
  .transform((value) => value === "true" || value === "1");
const optionalText = z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : typeof value === "string" ? value.trim() : value), z.string().optional());
const positiveInt = (fallback: number, max: number) => z.preprocess((value) => (value === undefined || value === "" ? fallback : Number(value)), z.number().int().min(1).max(max));

export const providerIds = ["cloud", "baileys"] as const;
export type ProviderId = (typeof providerIds)[number];

export const envSchema = z.object({
  WHATSAPP_PROVIDER: z.preprocess((value) => (typeof value === "string" && value.trim() ? value.trim().toLowerCase() : "cloud"), z.enum(providerIds)),
  WHATSAPP_CLOUD_ENABLED: bool,
  WHATSAPP_GRAPH_API_VERSION: z.preprocess((value) => (typeof value === "string" && value.trim() ? value.trim() : DEFAULT_GRAPH_API_VERSION), z.string().regex(/^v\d+\.\d+$/, "Graph API version looks like v23.0")),
  WHATSAPP_GRAPH_BASE_URL: z.preprocess((value) => (typeof value === "string" && value.trim() ? value.trim().replace(/\/$/, "") : "https://graph.facebook.com"), z.url()),
  WHATSAPP_PHONE_NUMBER_ID: optionalText.pipe(z.string().regex(/^\d{5,25}$/, "Phone number ID is numeric").optional()),
  WHATSAPP_BUSINESS_ACCOUNT_ID: optionalText.pipe(z.string().regex(/^\d{5,25}$/, "WABA ID is numeric").optional()),
  WHATSAPP_ACCESS_TOKEN: optionalText,
  WHATSAPP_APP_SECRET: optionalText,
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: optionalText.pipe(z.string().min(16, "Verify token needs at least 16 characters").optional()),
  WHATSAPP_DEFAULT_COUNTRY_CODE: z.preprocess((value) => (typeof value === "string" && value.trim() ? value.trim().replace(/^\+/, "") : "91"), z.string().regex(/^\d{1,3}$/)),
  WHATSAPP_RATE_PER_SECOND: positiveInt(20, 80),
  WHATSAPP_MAX_ATTEMPTS: positiveInt(6, 20),
  /** Comma separated own numbers that the admin "send test" form may target. */
  WHATSAPP_TEST_RECIPIENTS: optionalText,
  // Existing linked-device (Baileys) bridge settings, read here only for health display.
  WHATSAPP_DELIVERY_ENABLED: bool,
  WHATSAPP_BRIDGE_URL: optionalText,
  WHATSAPP_BRIDGE_TOKEN: optionalText,
});

export type WhatsAppEnv = z.infer<typeof envSchema>;

export class WhatsAppConfigError extends Error {
  constructor(message: string, readonly missing: string[] = []) { super(message); this.name = "WhatsAppConfigError"; }
}

export function readEnv(env: Record<string, string | undefined> = process.env): WhatsAppEnv {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) throw new WhatsAppConfigError(`WhatsApp config is invalid: ${parsed.error.issues.map((issue) => `${String(issue.path[0])} ${issue.message}`).join("; ")}`);
  return parsed.data;
}

export interface CloudConfig {
  enabled: boolean;
  graphBaseUrl: string;
  graphApiVersion: string;
  phoneNumberId: string;
  businessAccountId?: string;
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  defaultCountryCode: string;
  ratePerSecond: number;
  maxAttempts: number;
  testRecipients: string[];
}

export const CLOUD_REQUIRED = ["WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_APP_SECRET", "WHATSAPP_WEBHOOK_VERIFY_TOKEN"] as const;

/** Cloud API config, or a WhatsAppConfigError naming every missing variable (names only). */
export function cloudConfig(env: Record<string, string | undefined> = process.env): CloudConfig {
  const parsed = readEnv(env);
  const missing = CLOUD_REQUIRED.filter((key) => !parsed[key]);
  if (missing.length) throw new WhatsAppConfigError(`WhatsApp Cloud API is not configured (missing ${missing.join(", ")}).`, missing);
  return {
    enabled: parsed.WHATSAPP_CLOUD_ENABLED,
    graphBaseUrl: parsed.WHATSAPP_GRAPH_BASE_URL,
    graphApiVersion: parsed.WHATSAPP_GRAPH_API_VERSION,
    phoneNumberId: parsed.WHATSAPP_PHONE_NUMBER_ID!,
    businessAccountId: parsed.WHATSAPP_BUSINESS_ACCOUNT_ID,
    accessToken: parsed.WHATSAPP_ACCESS_TOKEN!,
    appSecret: parsed.WHATSAPP_APP_SECRET!,
    verifyToken: parsed.WHATSAPP_WEBHOOK_VERIFY_TOKEN!,
    defaultCountryCode: parsed.WHATSAPP_DEFAULT_COUNTRY_CODE,
    ratePerSecond: parsed.WHATSAPP_RATE_PER_SECOND,
    maxAttempts: parsed.WHATSAPP_MAX_ATTEMPTS,
    testRecipients: (parsed.WHATSAPP_TEST_RECIPIENTS ?? "").split(/[\s,;]+/).filter(Boolean),
  };
}

export interface HealthItem { name: string; set: boolean; required: boolean; group: "cloud" | "linked"; invalid?: boolean }

/** Which variables are set. Reports presence only; values are never returned. */
export function configHealth(env: Record<string, string | undefined> = process.env): HealthItem[] {
  const keys: { name: keyof WhatsAppEnv; required: boolean; group: "cloud" | "linked" }[] = [
    { name: "WHATSAPP_PROVIDER", required: false, group: "cloud" },
    { name: "WHATSAPP_CLOUD_ENABLED", required: true, group: "cloud" },
    { name: "WHATSAPP_GRAPH_API_VERSION", required: false, group: "cloud" },
    { name: "WHATSAPP_PHONE_NUMBER_ID", required: true, group: "cloud" },
    { name: "WHATSAPP_BUSINESS_ACCOUNT_ID", required: false, group: "cloud" },
    { name: "WHATSAPP_ACCESS_TOKEN", required: true, group: "cloud" },
    { name: "WHATSAPP_APP_SECRET", required: true, group: "cloud" },
    { name: "WHATSAPP_WEBHOOK_VERIFY_TOKEN", required: true, group: "cloud" },
    { name: "WHATSAPP_TEST_RECIPIENTS", required: false, group: "cloud" },
    { name: "WHATSAPP_DELIVERY_ENABLED", required: true, group: "linked" },
    { name: "WHATSAPP_BRIDGE_URL", required: true, group: "linked" },
    { name: "WHATSAPP_BRIDGE_TOKEN", required: true, group: "linked" },
  ];
  return keys.map(({ name, required, group }) => {
    const raw = env[name];
    const set = typeof raw === "string" && raw.trim() !== "" && !(name.endsWith("_ENABLED") && !/^(true|1)$/i.test(raw.trim()));
    const field = envSchema.shape[name];
    const invalid = set ? !field.safeParse(raw).success : false;
    return { name, set, required, group, invalid };
  });
}

export function cloudHealthy(env: Record<string, string | undefined> = process.env) {
  return configHealth(env).filter((item) => item.group === "cloud" && item.required).every((item) => item.set && !item.invalid);
}

export function activeProvider(env: Record<string, string | undefined> = process.env): ProviderId {
  const value = (env.WHATSAPP_PROVIDER ?? "").trim().toLowerCase();
  return value === "baileys" ? "baileys" : "cloud";
}
