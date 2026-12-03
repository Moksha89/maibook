export function mapBridgeMessageStatus(status: string): "SENT" | "DELIVERED" | "READ" | "FAILED" | null {
  if (status === "SERVER_ACK" || status === "SENT" || status === "PENDING") return "SENT";
  if (status === "DELIVERY_ACK" || status === "DELIVERED") return "DELIVERED";
  if (status === "READ") return "READ";
  if (status === "ERROR" || status === "FAILED") return "FAILED";
  return null;
}

export function deliveryStatusLabel(status: string) {
  if (status === "SENT") return "Sent";
  if (status === "DELIVERED") return "Delivered";
  if (status === "READ") return "Read";
  if (status === "FAILED") return "Failed";
  if (status === "QUEUED" || status === "SENDING") return "Queued";
  return status;
}

export function deliveryStatusTone(status: string): "success" | "danger" | "neutral" | "warning" {
  if (status === "DELIVERED" || status === "READ") return "success";
  if (status === "FAILED") return "danger";
  if (status === "SENT") return "neutral";
  return "warning";
}
