"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionState } from "@/lib/actions/types";
import { requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";

const settingsSchema = z.object({
  reportFooter: z.string().trim().max(240).optional(),
  emailEnabled: z.boolean(),
  smsEnabled: z.boolean(),
  whatsappEnabled: z.boolean(),
  deviceLimitEnabled: z.boolean(),
});

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export async function updateSettingsAction(state: ActionState | FormData, formData?: FormData): Promise<ActionState> {
  await requirePermission("settings.update");
  const data = state instanceof FormData ? state : formData;
  if (!data) return { status: "error", message: "The form could not be read. Refresh the page and try again." };
  const parsed = settingsSchema.safeParse({
    reportFooter: String(data.get("reportFooter") ?? ""),
    emailEnabled: data.has("emailEnabled"),
    smsEnabled: data.has("smsEnabled"),
    whatsappEnabled: data.has("whatsappEnabled"),
    deviceLimitEnabled: data.has("deviceLimitEnabled"),
  });
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  const session = await requireSession();
  const values = [
    ["reports.branding", { footer: parsed.data.reportFooter || "" }],
    ["integrations.email", { enabled: parsed.data.emailEnabled, provider: "sendgrid" }],
    ["integrations.sms", { enabled: parsed.data.smsEnabled, provider: "twilio" }],
    ["integrations.whatsapp", { enabled: parsed.data.whatsappEnabled, provider: "private-bridge" }],
    ["security.deviceLimit", { enabled: parsed.data.deviceLimitEnabled }],
  ] as const;
  const existing = await db.applicationSetting.findMany({ where: { key: { in: values.map(([key]) => key) } } });
  const previous = new Map(existing.map((row) => [row.key, object(row.value)]));
  await db.$transaction([
    ...values.map(([key, value]) => {
      const merged = { ...previous.get(key), ...value };
      return db.applicationSetting.upsert({
        where: { key },
        update: { value: merged, updatedById: session.userId },
        create: { key, value: merged, updatedById: session.userId },
      });
    }),
    db.auditLog.create({ data: { actorId: session.userId, action: "settings.update", entityType: "ApplicationSetting", requestId: randomUUID(), newValues: { keys: values.map(([key]) => key) } } }),
  ]);
  revalidatePath("/settings");
  return { status: "success", message: "Settings saved." };
}
