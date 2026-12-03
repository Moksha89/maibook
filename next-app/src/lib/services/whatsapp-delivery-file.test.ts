import { describe, expect, it } from "vitest";

import { deliveryStatusLabel, mapBridgeMessageStatus, statStoredFile } from "./whatsapp-delivery-file";

describe("bridge receipt mapping", () => {
  it("maps server, delivery and read acks to Sent, Delivered and Read", () => {
    expect(mapBridgeMessageStatus("SERVER_ACK")).toBe("SENT");
    expect(mapBridgeMessageStatus("SENT")).toBe("SENT");
    expect(mapBridgeMessageStatus("DELIVERY_ACK")).toBe("DELIVERED");
    expect(mapBridgeMessageStatus("DELIVERED")).toBe("DELIVERED");
    expect(mapBridgeMessageStatus("READ")).toBe("READ");
    expect(mapBridgeMessageStatus("ERROR")).toBe("FAILED");
    expect(mapBridgeMessageStatus("unknown")).toBeNull();
  });

  it("labels the history stages separately", () => {
    expect(deliveryStatusLabel("SENT")).toBe("Sent");
    expect(deliveryStatusLabel("DELIVERED")).toBe("Delivered");
    expect(deliveryStatusLabel("READ")).toBe("Read");
    expect(deliveryStatusLabel("FAILED")).toBe("Failed");
  });
});

describe("stored outbound file path", () => {
  it("rejects paths outside the outbound storage root", async () => {
    expect(await statStoredFile("/tmp/secret.pdf")).toBeNull();
    expect(await statStoredFile("../etc/passwd")).toBeNull();
    expect(await statStoredFile(null)).toBeNull();
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";

describe("delivery file route auth", () => {
  it("requires whatsapp.read before serving a stored file", () => {
    const source = readFileSync(path.resolve(__dirname, "../../app/api/whatsapp/delivery-file/[messageId]/route.ts"), "utf8");
    const handler = source.slice(source.indexOf("export async function GET"));
    expect(handler).toContain('requirePermission("whatsapp.read")');
    expect(handler.indexOf('requirePermission("whatsapp.read")')).toBeLessThan(handler.indexOf("statStoredFile"));
  });
});
