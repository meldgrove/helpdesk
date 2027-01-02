import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { appRoute, requireRole } from "@/routes/app";
import { lazyPage } from "@/lib/lazy-page";

const SettingsPage = lazyPage(() => import("./settings-page"), "SettingsPage");

const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
  beforeLoad: requireRole("requester"),
  component: SettingsPage,
});

export const routes: AnyRoute[] = [settingsRoute];
