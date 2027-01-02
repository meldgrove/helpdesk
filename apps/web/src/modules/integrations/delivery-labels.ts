import type { Delivery } from "@helpdesk/shared/api/integrations";
import { isNotificationKind } from "@helpdesk/shared/notifications";
import { useT } from "@/i18n";
import { messages } from "./messages";

/** Plain words for a delivery's kind, e.g. `ticket_assigned` → "Ticket assigned". Unknown kinds show as they are. */
export function useDeliveryKindLabel() {
  const t = useT(messages);
  return (kind: string) => (isNotificationKind(kind) ? t(`kind_${kind}`) : kind);
}

export function useDeliveryChannelLabel() {
  const t = useT(messages);
  return (channel: Delivery["channel"]) => t(`channel_${channel}`);
}

export function useDeliveryStatusLabel() {
  const t = useT(messages);
  return (status: Delivery["status"]) => t(`status_${status}`);
}
