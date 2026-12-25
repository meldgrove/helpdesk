import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_FORM } from "@helpdesk/shared/form";
import { setUnauthorizedHandler } from "@/lib/api";
import { queryClient } from "@/lib/query";
import { createAppRouter } from "@/router";
import { stubFetch } from "@/test-utils";

const IT = "11111111-1111-4111-8111-111111111111";
const form = {
  versionId: "33333333-3333-4333-8333-333333333333",
  version: 2,
  updatedAt: "2026-11-16T09:00:00.000Z",
  updatedBy: null,
  categories: [{ id: IT, name: "IT" }],
  definition: DEFAULT_FORM,
};
const request = {
  id: IT,
  number: 7,
  title: "Laptop",
  status: "waiting_for_requester",
  category: "IT",
  createdAt: "2026-12-20T09:00:00.000Z",
  updatedAt: "2026-12-20T09:00:00.000Z",
  closedAt: null,
  urgency: "normal",
  assigneeName: null,
  answers: [],
  messages: [],
  canReply: true,
  replyReopens: false,
};
let signedIn = true;
let role = "requester";
let me = "44444444-4444-4444-8444-444444444444";
let posted: unknown[] = [];

beforeEach(() => {
  signedIn = true;
  role = "requester";
  me = "44444444-4444-4444-8444-444444444444";
  posted = [];
  queryClient.clear();
  window.sessionStorage.clear();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  Element.prototype.scrollIntoView = () => undefined;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  stubFetch().mockImplementation(async (url: string, init?: RequestInit) => {
    if (!signedIn) return json({ error: { code: "unauthorized", message: "Sign in to continue" } }, 401);
    if (init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      return json(url.includes("/messages") ? request : { number: 7 });
    }
    if (url.includes("/me")) {
      return json({
        id: me,
        email: "erin@example.org",
        name: "Erin",
        role,
        image: null,
        notifyVia: "email",
        slackAvailable: false,
        identityRequests: false,
      });
    }
    if (url.includes("/requests/7")) return json(request);
    if (url.includes("/form")) return json(form);
    if (url.includes("/switcher")) return json({ applications: [] });
    return json({ items: [], total: 0 });
  });
});
afterEach(() => {
  setUnauthorizedHandler(() => undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The first page of a test file also waits for its lazily loaded module. */
const field = (label: string) => screen.findByLabelText(label, {}, { timeout: 10_000 });

function open(path: string) {
  const router = createAppRouter({ history: createMemoryHistory({ initialEntries: [path] }), queryClient });
  // As in main.tsx.
  setUnauthorizedHandler(() => {
    if (router.state.location.pathname.startsWith("/sign-in")) return;
    queryClient.removeQueries({ queryKey: ["me"] });
    void router.navigate({ to: "/sign-in" });
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  /** The session ends, any request answers 401, and the person signs in again. */
  const signInAgain = async () => {
    signedIn = false;
    await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
    signedIn = true;
    await act(() => router.navigate({ to: path }));
  };
  return { router, signInAgain };
}

it("keeps a half-filled request when the session ends, and forgets it once sent", async () => {
  const user = userEvent.setup();
  const { router, signInAgain } = open("/requests/new");
  await user.type(await field("What is your request about?"), "New laptop");
  await user.click(screen.getByLabelText("IT"));
  await user.click(screen.getByLabelText("Normal"));
  await user.click(screen.getByRole("button", { name: /Next/ }));
  await user.type(screen.getByLabelText("Describe your request"), "Mine is broken");

  await signInAgain();
  expect(await field("Describe your request")).toHaveValue("Mine is broken");
  await user.click(screen.getByRole("button", { name: /Next/ }));
  expect(screen.getByText("New laptop")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Send/ }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/requests/7"));
  expect(posted).toHaveLength(1);

  await act(() => router.navigate({ to: "/requests/new" }));
  expect(await field("What is your request about?")).toHaveValue("");
}, 40_000);

it("keeps a reply when the session ends, and forgets it once sent", async () => {
  const user = userEvent.setup();
  const { signInAgain } = open("/requests/7");
  await user.type(await field("Reply"), "The serial number is 42");
  await signInAgain();
  expect(await field("Reply")).toHaveValue("The serial number is 42");
  await user.click(screen.getByRole("button", { name: "Reply" }));
  await waitFor(() => expect(screen.getByLabelText("Reply")).toHaveValue(""));
  await signInAgain();
  expect(await field("Reply")).toHaveValue("");
}, 40_000);

it("keeps a new ticket of staff when the session ends", async () => {
  role = "operator";
  const user = userEvent.setup();
  const { signInAgain } = open("/tickets/new");
  await user.type(await field("Title"), "Phone call");
  await user.type(screen.getByLabelText(/Description/), "Needs a monitor");
  await signInAgain();
  expect(await field("Title")).toHaveValue("Phone call");
  expect(screen.getByLabelText(/Description/)).toHaveValue("Needs a monitor");
}, 40_000);

it("does not carry a draft over to another person who signed in in the meantime", async () => {
  const user = userEvent.setup();
  open("/requests/new");
  await user.type(await field("What is your request about?"), "New laptop");
  me = "55555555-5555-4555-8555-555555555555";
  await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));
  await waitFor(() => expect(screen.getByLabelText("What is your request about?")).toHaveValue(""));
  expect(Object.keys(window.sessionStorage).filter((key) => key.includes(me))).toEqual([]);
}, 40_000);
