import { WhatsAppError } from "./errors";
import type { OutboundContent } from "./types";

/**
 * Templates Maibook expects to exist in WhatsApp Manager (names must match exactly, approved, language en).
 * Body placeholders are {{1}}, {{2}}... in order.
 */
export interface TemplateDefinition { name: string; language: string; category: "UTILITY" | "AUTHENTICATION" | "MARKETING"; bodyParams: string[]; headerDocument?: boolean; sample: string }

export const TEMPLATE_REGISTRY = {
  maibook_test: { name: "maibook_test", language: "en", category: "UTILITY", bodyParams: [], sample: "Maibook WhatsApp test message." },
  maibook_report_ready: { name: "maibook_report_ready", language: "en", category: "UTILITY", bodyParams: ["company", "report", "period"], headerDocument: true, sample: "{{1}} {{2}} for {{3}} is attached." },
  maibook_statement: { name: "maibook_statement", language: "en", category: "UTILITY", bodyParams: ["name", "company", "balance"], headerDocument: true, sample: "Statement for {{1}} at {{2}}. Closing balance {{3}}." },
  maibook_session_open: { name: "maibook_session_open", language: "en", category: "UTILITY", bodyParams: ["name"], sample: "Hello {{1}}, reply to this message to receive your Maibook updates." },
} as const satisfies Record<string, TemplateDefinition>;

export type TemplateName = keyof typeof TEMPLATE_REGISTRY;

export function isTemplateName(name: string): name is TemplateName { return Object.hasOwn(TEMPLATE_REGISTRY, name); }

/** Builds a template message after checking the name and the parameter count. */
export function templateMessage(name: string, params: string[] = [], headerDocument?: Extract<OutboundContent, { kind: "template" }>["headerDocument"]): Extract<OutboundContent, { kind: "template" }> {
  if (!isTemplateName(name)) throw new WhatsAppError(`Unknown WhatsApp template ${name}.`, "permanent");
  const definition: TemplateDefinition = TEMPLATE_REGISTRY[name];
  if (params.length !== definition.bodyParams.length) throw new WhatsAppError(`Template ${name} needs ${definition.bodyParams.length} parameters, got ${params.length}.`, "permanent");
  if (params.some((value) => !value.trim() || value.length > 1024 || /[\n\t]| {5,}/.test(value))) throw new WhatsAppError(`Template ${name} parameters must be single-line and non-empty.`, "permanent");
  if (definition.headerDocument && !headerDocument) throw new WhatsAppError(`Template ${name} needs a document header.`, "permanent");
  return { kind: "template", name, language: definition.language, bodyParams: params, ...(headerDocument ? { headerDocument } : {}) };
}
