import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { z } from "zod";
import { appRoute, requireRole } from "@/routes/app";
import { lazyPage, withPreload } from "@/lib/lazy-page";

const AuditPage = lazyPage(() => import("./audit-page"), "AuditPage");

const auditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/audit",
  beforeLoad: requireRole("superadmin"),
  validateSearch: z.object({
    page: z.coerce.number().int().min(1).max(100_000).optional().catch(undefined),
  }),
  component: withPreload(AuditPage, function AuditRoute() {
    const { page } = auditRoute.useSearch();
    const navigate = auditRoute.useNavigate();
    return (
      <AuditPage
        page={page ?? 1}
        onPage={(next) => void navigate({ search: { page: next > 1 ? next : undefined } })}
      />
    );
  }),
});

export const routes: AnyRoute[] = [auditRoute];
