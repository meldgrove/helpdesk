import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { appRoute, requireRole } from "@/routes/app";
import { TemplateLibrary } from "./library";

const route = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/templates",
  beforeLoad: requireRole("admin"),
  component: () => (
    <Page className="max-w-3xl">
      <PageHeader title="Templates" description="Manage the replies and checklists shared by all staff." />
      <TemplateLibrary kind="reply" />
      <TemplateLibrary kind="checklist" />
    </Page>
  ),
});
export const routes: AnyRoute[] = [route];
