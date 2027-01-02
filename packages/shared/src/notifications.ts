/**
 * What a notification reports (`notifications.kind`), and for whom it is:
 * the requester, or staff (a person or the Slack channel). The worker sends a
 * staff notification only to someone who is still staff. A new kind starts here;
 * the types then ask for its name in the deliveries list.
 */
export const NOTIFICATION_KINDS = {
  ticket_received: "requester",
  ticket_created: "staff",
  ticket_assigned: "staff",
  note_mention: "staff",
  staff_reply: "requester",
  ticket_done: "requester",
  requester_reply: "staff",
} as const satisfies Record<string, "requester" | "staff">;

export type NotificationKind = keyof typeof NOTIFICATION_KINDS;
type KindFor<Audience> = {
  [Kind in NotificationKind]: (typeof NOTIFICATION_KINDS)[Kind] extends Audience ? Kind : never;
}[NotificationKind];
export type RequesterKind = KindFor<"requester">;
export type StaffKind = KindFor<"staff">;

/** False for a kind of another release. */
export const isNotificationKind = (kind: string): kind is NotificationKind =>
  Object.hasOwn(NOTIFICATION_KINDS, kind);

export const isForStaff = (kind: string) => isNotificationKind(kind) && NOTIFICATION_KINDS[kind] === "staff";
