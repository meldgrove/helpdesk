import type { Board } from "@helpdesk/shared/api/tickets";
import { api } from "@/lib/api";
import { REFRESH_MS, ticketKeys } from "@/modules/tickets/api";
import { localToday } from "@/modules/tickets/display";
import type { TicketFilters } from "@/modules/tickets/filters";

// Apart from api.ts: the route needs it before the page, and must not load the drag and drop code.
export const boardQuery = (filters: TicketFilters) => ({
  queryKey: [...ticketKeys.boards, filters] as const,
  queryFn: () => api.get<Board>("/board", { ...filters, today: filters.view ? localToday() : undefined }),
  refetchInterval: REFRESH_MS,
  refetchOnWindowFocus: true,
});
