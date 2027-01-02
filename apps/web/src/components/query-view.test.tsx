import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { meQuery } from "@/hooks/use-me";
import { CategoriesEditor } from "@/modules/form-editor/categories-editor";
import { EmailCard } from "@/modules/integrations/email-card";
import { IamCard } from "@/modules/integrations/iam-card";
import { SlackCard } from "@/modules/integrations/slack-card";
import { stubFetch } from "@/test-utils";
import { QueryView } from "./query-view";

afterEach(() => {
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
});

function renderWith(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(meQuery.queryKey, { id: "u1", email: "ada@example.org", role: "superadmin" } as never);
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return client;
}

/** A refresh that fails, and the later task in which React Query tells the page. */
async function failRefresh(client: QueryClient, queryKey: readonly string[]) {
  await act(() => client.refetchQueries({ queryKey, exact: true }));
  expect(client.getQueryState(queryKey)?.status).toBe("error");
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
}

describe("QueryView", () => {
  function Name({ load }: { load: () => Promise<string> }) {
    const query = useQuery({ queryKey: ["name"], queryFn: load });
    return <QueryView query={query}>{(name) => <input defaultValue={name} />}</QueryView>;
  }

  it("shows that it loads, then an error with a retry, then the content, which a failed refresh keeps", async () => {
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("Bad gateway"))
      .mockResolvedValueOnce("Ada")
      .mockRejectedValue(new Error("Bad gateway"));
    const client = renderWith(<Name load={load} />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(await screen.findByText("Bad gateway")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button"));
    const input = await screen.findByDisplayValue("Ada");
    expect(screen.queryByText("Bad gateway")).not.toBeInTheDocument();

    await userEvent.type(input, " L.");
    await failRefresh(client, ["name"]);
    expect(screen.getByDisplayValue("Ada L.")).toBe(input);
  });

  it("does not submit a form around it on retry", async () => {
    const submit = vi.fn();
    const load = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error("Bad gateway"));
    load.mockResolvedValue("Ada");
    renderWith(
      <form onSubmit={submit}>
        <Name load={load} />
      </form>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByDisplayValue("Ada")).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
  });

  it("shows a message instead of loading without end when opened offline, and loads once online", async () => {
    onlineManager.setOnline(false);
    renderWith(<Name load={() => Promise.resolve("Ada")} />);
    expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();

    act(() => onlineManager.setOnline(true));
    expect(await screen.findByDisplayValue("Ada")).toBeInTheDocument();
  });
});

describe("settings with input", () => {
  const settings = {
    email: {
      provider: "smtp",
      fromAddress: "helpdesk@example.org",
      fromName: "",
      smtp: { host: "mail.example.org", port: 587, security: "starttls", username: "", passwordHint: null },
      mailersend: { tokenHint: null },
    },
    slack: {
      configured: false,
      botTokenHint: null,
      teamName: null,
      botName: null,
      channelId: null,
      channelName: null,
      missingScopes: [],
    },
    iam: { url: "https://iam.example.org", apiKeyHint: null, mapping: {} },
  };
  it.each([
    ["Email", <EmailCard />, settings.email, ["integrations", "email"]],
    ["Slack", <SlackCard />, settings.slack, ["integrations", "slack"]],
    ["IAM", <IamCard />, settings.iam, ["integrations", "iam"]],
    ["Categories", <CategoriesEditor />, { items: [] }, ["categories"]],
  ])("%s keeps what was typed when a background refresh fails", async (_name, ui, body, queryKey) => {
    stubFetch({ body }); // Every later request fails.
    const client = renderWith(ui);
    const [field] = await screen.findAllByRole("textbox");
    // In capitals: a Slack channel ID has no others.
    await userEvent.type(field!, "TYPED");
    const typed = (field as HTMLInputElement).value;
    expect(typed).toContain("TYPED");

    await failRefresh(client, queryKey);
    expect(field).toBeInTheDocument();
    expect(field).toHaveValue(typed);
  });
});
