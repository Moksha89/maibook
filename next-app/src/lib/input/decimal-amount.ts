import type { ClipboardEvent, KeyboardEvent } from "react";

const controlKeys = new Set([
  "Backspace",
  "Delete",
  "Tab",
  "Escape",
  "Enter",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
]);

/** Keep digits, a single decimal point, and an optional leading minus. */
export function sanitizeDecimalAmount(raw: string, allowNegative = true): string {
  let out = "";
  let seenDot = false;
  let index = 0;
  if (allowNegative && raw.startsWith("-")) {
    out = "-";
    index = 1;
  }
  for (; index < raw.length; index += 1) {
    const char = raw[index];
    if (char >= "0" && char <= "9") out += char;
    else if (char === "." && !seenDot) {
      out += ".";
      seenDot = true;
    }
  }
  return out;
}

export function isDecimalAmountKey(event: Pick<KeyboardEvent<HTMLInputElement>, "key" | "ctrlKey" | "metaKey" | "altKey">, allowNegative = true): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return true;
  if (controlKeys.has(event.key) || event.key.length !== 1) return true;
  if (event.key >= "0" && event.key <= "9") return true;
  if (event.key === ".") return true;
  if (event.key === "-" && allowNegative) return true;
  return false;
}

export function decimalAmountProps(value: string, onChange: (value: string) => void, allowNegative = true) {
  return {
    type: "text" as const,
    inputMode: "decimal" as const,
    autoComplete: "off" as const,
    value,
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (!isDecimalAmountKey(event, allowNegative)) event.preventDefault();
    },
    onPaste: (event: ClipboardEvent<HTMLInputElement>) => {
      event.preventDefault();
      const input = event.currentTarget;
      const pasted = event.clipboardData.getData("text");
      const start = input.selectionStart ?? value.length;
      const end = input.selectionEnd ?? value.length;
      onChange(sanitizeDecimalAmount(`${value.slice(0, start)}${pasted}${value.slice(end)}`, allowNegative));
    },
    onChange: (event: { target: { value: string } }) => {
      onChange(sanitizeDecimalAmount(event.target.value, allowNegative));
    },
  };
}
