import { Page, PageHeader } from "@meldgrove/ui/page";
import { TemplateLibrary } from "./library";

export function TemplatesPage() {
  return (
    <Page className="max-w-3xl">
      <PageHeader title="Templates" description="Manage the replies and checklists shared by all staff." />
      <TemplateLibrary kind="reply" />
      <TemplateLibrary kind="checklist" />
    </Page>
  );
}
