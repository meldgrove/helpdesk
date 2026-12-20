import type { TicketSummary } from "@helpdesk/shared/api/tickets";

export const placeholders = ["requester", "number", "title", "category", "assignee"] as const;
export type ReplyContext = Pick<TicketSummary, "title" | "number" | "category" | "assignee"> & {
  requesterName: string | null;
};

export function expandReply(text: string, ticket: ReplyContext) {
  const values = {
    requester: ticket.requesterName ?? "there",
    number: String(ticket.number),
    title: ticket.title,
    category: ticket.category?.name ?? "Uncategorized",
    assignee: ticket.assignee?.name ?? "Unassigned",
  };
  return text.replace(/\{\{(\w+)\}\}/g, (token: string, key: string) =>
    Object.hasOwn(values, key) ? values[key as keyof typeof values] : token,
  );
}
