import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { appRoute, requireRole } from "@/routes/app";
import { lazyPage } from "@/lib/lazy-page";

const route = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/templates",
  beforeLoad: requireRole("admin"),
  component: lazyPage(() => import("./templates-page"), "TemplatesPage"),
});
export const routes: AnyRoute[] = [route];
