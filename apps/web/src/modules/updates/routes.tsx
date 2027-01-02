import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { appRoute, requireRole } from "@/routes/app";
import { lazyPage } from "@/lib/lazy-page";

const UpdatesPage = lazyPage(() => import("./updates-page"), "UpdatesPage");

const updatesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/updates",
  beforeLoad: requireRole("superadmin"),
  component: UpdatesPage,
});

export const routes: AnyRoute[] = [updatesRoute];
