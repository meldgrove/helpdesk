import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/query";
import { createAppRouter } from "@/router";
import { stubFetch } from "@/test-utils";

const me = {
  id: "44444444-4444-4444-8444-444444444444",
  email: "erin@example.org",
  name: "Erin",
  role: "requester",
  image: null,
  notifyVia: "email",
  slackAvailable: false,
  identityRequests: false,
};
const request = {
  id: "11111111-1111-4111-8111-111111111111",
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
let down = false;

beforeEach(() => {
  down = false;
  queryClient.clear();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  stubFetch().mockImplementation(async (url: string) => {
    if (down) return new Response("Bad gateway", { status: 502 });
    const body = url.includes("/requests/7") ? request : url.includes("/me") ? me : { applications: [] };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps a reply that is being written when a background refresh fails", async () => {
  const user = userEvent.setup();
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: ["/requests/7"] }),
    queryClient,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await user.type(await screen.findByLabelText("Reply", {}, { timeout: 10_000 }), "The serial number is 42");

  down = true;
  await act(() => queryClient.refetchQueries({ queryKey: ["request", 7] }));
  expect(queryClient.getQueryState(["request", 7])?.status).toBe("error");
  // React Query tells the page about the error in a later task.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.getByLabelText("Reply")).toHaveValue("The serial number is 42");
}, 30_000);
