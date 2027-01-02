import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { appRoute, requireRole } from "@/routes/app";
import { filterSearchSchema, type TicketFilters } from "@/modules/tickets/filters";
import { lazyPage, withPreload } from "@/lib/lazy-page";
import { boardQuery } from "./board-query";

const BoardPage = lazyPage(() => import("./board-page"), "BoardPage");

const boardRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/board",
  beforeLoad: requireRole("operator"),
  validateSearch: filterSearchSchema,
  loaderDeps: ({ search }) => search,
  // Loads the tickets while the page's code loads. Not for a link the pointer
  // only passes: a newer revision in the cache would hide a conflict from
  // someone who is editing (latestRevision).
  loader: ({ context, deps, preload }) => {
    if (!preload) void context.queryClient.prefetchQuery(boardQuery(deps));
  },
  component: withPreload(BoardPage, function BoardRoute() {
    const filters = boardRoute.useSearch();
    const navigate = boardRoute.useNavigate();
    return (
      <BoardPage
        filters={filters}
        onFilters={(patch) =>
          void navigate({ search: (previous: TicketFilters) => ({ ...previous, ...patch }), replace: true })
        }
      />
    );
  }),
});

export const routes: AnyRoute[] = [boardRoute];
