import type { ReactNode } from "react";
import { UpdatesProvider, fetchTransport, type UpdatesTransport } from "@meldgrove/ui/updates";
import { useHasRole } from "@/hooks/use-me";
import { ApiError, apiUrl, sessionEnded } from "@/lib/api";

// Only a real loss of access should stop update polling. A verification
// prompt leaves the pending choice intact for the user to retry.
const transport: UpdatesTransport = {
  async request(input) {
    const answer = await fetchTransport({ url: apiUrl("/updates") }).request(input);
    const error = (answer.data as { error?: { code?: string; message?: string } } | null)?.error;
    if (answer.status === 403 && error?.code === "reauth_required")
      throw new ApiError(answer.status, error.code, error.message ?? "");
    return answer;
  },
};

/** Section "Automatic updates" of the deployment guide, for superadmins without an update service. */
const DEPLOYMENT_GUIDE =
  "https://github.com/meldgrove/helpdesk/blob/main/docs/deployment.md#automatic-updates";

/**
 * Superadmins: the update status that the header button and the Updates page
 * share (polling, installing, following the restart). Everyone else gets 403
 * from the routes, so nothing asks for them.
 */
export function SuperadminUpdates({ appName, children }: { appName: string; children: ReactNode }) {
  if (!useHasRole("superadmin")) return children;
  return (
    <UpdatesProvider
      appName={appName}
      // The systemd unit of a server set up as in docs/deployment.md.
      project="helpdesk"
      transport={transport}
      guideUrl={DEPLOYMENT_GUIDE}
      // US English dates, as everywhere in the app.
      dateLocale="en-US"
      // An ended session (401, sign-in page): the app's sign-in handling, as for a 401 of any
      // API request. A lost superadmin role (403, 404) only stops the requests.
      onSignedOut={(reason) => {
        if (reason === "signed-out") sessionEnded();
      }}
    >
      {children}
    </UpdatesProvider>
  );
}
