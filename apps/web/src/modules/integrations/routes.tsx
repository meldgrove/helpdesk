import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { appRoute, requireRole } from "@/routes/app";
import { lazyPage } from "@/lib/lazy-page";

const IntegrationsPage = lazyPage(() => import("./integrations-page"), "IntegrationsPage");

const integrationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/integrations",
  beforeLoad: requireRole("superadmin"),
  component: IntegrationsPage,
});

export const routes: AnyRoute[] = [integrationsRoute];
