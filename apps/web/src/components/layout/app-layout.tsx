import { appIcons } from "@/app-icons";
import { toast } from "sonner";
import { submitLogout, verifyIdentity } from "@/lib/iam";
import { useApplications } from "@/hooks/use-switcher";
import { Link, Outlet, useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { hasRole, isStaff } from "@helpdesk/shared/roles";
import type { TicketSummary } from "@helpdesk/shared/api/tickets";
import { AppFrame, type FrameLink, type NavGroup, type SearchResult } from "@meldgrove/ui/app-frame";
import { UpdateButton } from "@meldgrove/ui/updates";
import { useHasRole, useMe } from "@/hooks/use-me";
import { useTheme } from "@/lib/theme";
import { api } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { useAuthConfig } from "@/lib/auth-config";
import { clearForSignOut } from "@/lib/query";
import { useT } from "@/i18n";
import { breadcrumbsFor, NAVIGATION, navMessages } from "@/app/navigation";
import { useRoleLabel, useStatusLabel } from "@/lib/labels";
import { messages as settingsMessages } from "@/modules/profile/messages";
import { SuperadminUpdates } from "@/modules/updates/updates";

const DEFAULT_APP_NAME = "Helpdesk";

/** TanStack Router's link for the frame: every other prop goes on to the <a>. */
// `exact`: otherwise TanStack marks every link the address starts with as the current page
// (breadcrumb parents, the sidebar's sections).
const AppLink: FrameLink = ({ href, ...props }) => (
  <Link to={href} activeOptions={{ exact: true }} {...props} />
);

/** The signed-in application frame: @meldgrove/ui's AppFrame with Helpdesk's navigation. */
export function AppLayout() {
  const me = useMe();
  const applications = useApplications();
  const t = useT(navMessages);
  const ts = useT(settingsMessages);
  const router = useRouter();
  const { pathname, href } = useRouterState({ select: (state) => state.location });
  const superadmin = useHasRole("superadmin");
  const roleLabel = useRoleLabel();
  const statusLabel = useStatusLabel();
  const { theme, setTheme } = useTheme();
  const appName = useAuthConfig()?.appName || DEFAULT_APP_NAME;
  useEffect(() => {
    document.title = appName;
  }, [appName]);

  const nav: NavGroup[] = NAVIGATION.filter((group) => hasRole(me.role, group.role)).map((group) => ({
    admin: group.admin,
    label: group.key ? t(group.key) : undefined,
    items: group.items
      .filter((item) => !item.role || hasRole(me.role, item.role))
      .map((item) => ({ label: t(item.key), href: item.to, shortcut: item.shortcut })),
  }));
  const breadcrumbs =
    pathname === "/settings"
      ? [{ label: ts("title") }]
      : breadcrumbsFor(
          pathname,
          nav.flatMap((group) => group.items),
          { newTicket: t("newTicket"), newRequest: t("newRequest") },
        );

  // Staff find tickets by number or text; requesters find the pages.
  const findTickets = async (query: string, signal: AbortSignal): Promise<SearchResult[]> => {
    const { items } = await api.get<{ items: TicketSummary[] }>(
      "/tickets",
      { q: query, status: "all", limit: 8 },
      signal,
    );
    return items.map((ticket) => ({
      href: `/tickets/${ticket.number}`,
      title: ticket.title,
      reference: `#${ticket.number}`,
      kind: statusLabel(ticket.status),
    }));
  };

  useEffect(() => {
    const verify = () => {
      toast.info(ts("freshLogin"), {
        id: "helpdesk:verify",
        duration: Infinity,
        action: { label: ts("verify"), onClick: verifyIdentity },
      });
    };
    window.addEventListener("helpdesk:verify", verify);
    return () => window.removeEventListener("helpdesk:verify", verify);
  }, [ts]);
  const signOut = async () => {
    const result = await authClient.signOut({ disableRedirect: true });
    clearForSignOut();
    if (result.data?.url) submitLogout(result.data.url);
    else window.location.assign("/sign-in?error=logout");
  };

  return (
    <SuperadminUpdates appName={appName}>
      <AppFrame
        applications={applications}
        app={{ name: DEFAULT_APP_NAME, icon: appIcons.helpdesk }}
        nav={nav}
        pathname={href}
        link={AppLink}
        navigate={(href) => void router.navigate({ href })}
        user={{ name: me.name || me.email, email: me.email, detail: roleLabel(me.role), image: me.image }}
        theme={theme}
        onThemeChange={setTheme}
        settingsHref="/settings"
        onSignOut={() => void signOut()}
        breadcrumbs={breadcrumbs}
        headerEnd={superadmin ? <UpdateButton /> : null}
        search={
          isStaff(me.role)
            ? {
                find: findTickets,
                allResultsHref: (q) => `/tickets?${new URLSearchParams({ q, status: "all" })}`,
              }
            : undefined
        }
      >
        {/* A page never carries one person's input over to another who signed in in the meantime. */}
        <Outlet key={me.id} />
      </AppFrame>
    </SuperadminUpdates>
  );
}
