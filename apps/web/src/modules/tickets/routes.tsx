import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { appRoute, requireRole } from "@/routes/app";
import { listSearchSchema, type ListSearch } from "./filters";
import { lazyPage, withPreload } from "@/lib/lazy-page";

const NewTicketPage = lazyPage(() => import("./new-ticket-page"), "NewTicketPage");
const TicketPage = lazyPage(() => import("./ticket-page"), "TicketPage");
const TicketsPage = lazyPage(() => import("./tickets-page"), "TicketsPage");

const listRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/tickets",
  beforeLoad: requireRole("operator"),
  validateSearch: listSearchSchema,
  component: withPreload(TicketsPage, function TicketsRoute() {
    const search = listRoute.useSearch();
    const navigate = listRoute.useNavigate();
    return (
      <TicketsPage
        search={search}
        onSearch={(patch) =>
          // Filters replace the history entry; turning pages adds one (back goes to the previous page).
          void navigate({
            search: (previous: ListSearch) => ({ ...previous, ...patch }),
            replace: patch.page === undefined,
          })
        }
      />
    );
  }),
});

const newRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/tickets/new",
  beforeLoad: requireRole("operator"),
  // Saving opens the ticket: with its code loaded, the saved form does not stay on screen.
  loader: () => void TicketPage.preload?.(),
  component: NewTicketPage,
});

const ticketRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/tickets/$number",
  beforeLoad: requireRole("operator"),
  component: withPreload(TicketPage, function TicketRoute() {
    const { number } = ticketRoute.useParams();
    return <TicketPage number={Number(number)} />;
  }),
});

export const routes: AnyRoute[] = [listRoute, newRoute, ticketRoute];
