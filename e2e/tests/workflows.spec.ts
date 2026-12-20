import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { apiCall, signIn } from "./helpers";

test("staff use templates, checklists, links, mentions and filtered views", async ({ browser }, testInfo) => {
  const admin = await signIn(browser, "alma");
  const operator = await signIn(browser, "oscar");
  await expect(admin).toHaveURL(/\/board/);
  await expect(operator).toHaveURL(/\/board/);
  await admin.goto("/admin/templates");
  await admin.getByRole("button", { name: "New checklist template" }).click();
  await admin.getByLabel("Template name").fill("Equipment");
  await admin.getByLabel("Checklist items").fill("Label device\nPrepare pickup");
  await admin.getByLabel("Apply automatically").selectOption({ label: "General" });
  await admin.getByRole("button", { name: "Save template" }).click();
  await expect(admin.getByText("Equipment", { exact: true })).toBeVisible();
  await admin.getByRole("button", { name: "New reply template" }).click();
  await admin.getByLabel("Template name").fill("Pickup");
  await admin.getByRole("textbox", { name: "Reply" }).fill("Ready for {{requester}} — #{{number}}");
  await admin.getByRole("button", { name: "Save template" }).click();
  await expect(admin.getByText("Pickup", { exact: true })).toBeVisible();
  await admin.screenshot({ animations: "disabled", path: testInfo.outputPath("templates.png") });
  const { items } = await apiCall<{ items: { name: string; id: string }[] }>(admin, "GET", "/categories");
  const categoryId = items.find((c) => c.name === "General")!.id;
  const me = await apiCall<{ id: string; name: string }>(admin, "GET", "/me");
  const create = async (title: string) =>
    (
      await apiCall<{ number: number }>(admin, "POST", "/tickets", {
        requesterId: me.id,
        categoryId,
        title,
        submissionKey: randomUUID(),
      })
    ).number;
  const first = await create("Desk monitor");
  const second = await create("Extra cable");
  await admin.goto("/tickets/" + first);
  await admin.getByRole("checkbox", { name: "Label device" }).click();
  await expect(admin.getByRole("checkbox", { name: "Label device" })).toBeChecked();
  await admin.getByLabel("Status", { exact: true }).click();
  await admin.getByRole("option", { name: "Done" }).click();
  await expect(admin.getByText(/with unfinished tasks/)).toBeVisible();
  await admin.keyboard.press("Escape");
  await admin.getByRole("button", { name: "Link ticket" }).click();
  await admin.getByLabel("This ticket is").selectOption("parent");
  await admin.getByLabel("Ticket number").fill("#" + second);
  await admin.getByRole("button", { name: "Add link" }).click();
  await expect(admin.getByRole("link", { name: /Extra cable/ })).toBeVisible();
  const reply = admin.getByRole("textbox", { name: "Reply to requester" });
  await reply.fill("Hello! ::Pick");
  await admin.getByRole("option", { name: /Pickup/ }).click();
  await expect(reply).toHaveValue("Hello! Ready for " + me.name + " — #" + first);
  await admin.getByRole("tab", { name: "Internal note" }).click();
  const note = admin.getByRole("textbox", { name: "Internal note" });
  await expect(note).toHaveValue("");
  await note.fill("Check serial 5732 with @osc");
  await admin.getByRole("option", { name: /oscar@example.org/ }).click();
  await admin.getByRole("button", { name: "Add note" }).click();
  await expect(note).toHaveValue("");
  await admin.evaluate(() => window.scrollTo(0, 0));
  await admin.screenshot({ animations: "disabled", path: testInfo.outputPath("ticket.png"), fullPage: true });
  await admin.getByRole("link", { name: /Extra cable/ }).click();
  await expect(admin.getByText(/Child of/)).toBeVisible();
  await admin.getByRole("button", { name: "Edit checklist" }).click();
  await admin.getByRole("button", { name: "Remove task 1" }).click();
  await admin.getByRole("button", { name: "Remove task 1" }).click();
  await admin.getByLabel("Add from template").selectOption({ label: "Equipment" });
  await admin.getByRole("textbox", { name: "Task 2" }).fill("Arrange shipping");
  await admin.getByRole("button", { name: "Save checklist" }).click();
  await expect(admin.getByRole("checkbox", { name: "Arrange shipping" })).toBeVisible();
  await operator.goto("/board");
  await operator.getByRole("button", { name: /Needs my attention/ }).click();
  await expect(operator.getByRole("link", { name: /Desk monitor/ })).toBeVisible();
  await expect(operator.getByRole("link", { name: /Extra cable/ })).toHaveCount(0);
  await operator.screenshot({ animations: "disabled", path: testInfo.outputPath("board.png") });
  await operator.getByRole("link", { name: /Desk monitor/ }).click();
  await operator.getByRole("button", { name: "Mark mention as read" }).click();
  await expect(operator.getByRole("button", { name: "Mark mention as read" })).toHaveCount(0);
  await operator.goto("/tickets");
  await operator.getByRole("combobox", { name: "Search in" }).click();
  await operator.getByRole("option", { name: "Internal notes" }).click();
  await operator.getByRole("searchbox").fill("serial 5732");
  await expect(operator.getByRole("link", { name: "Extra cable" })).toHaveCount(0);
  await expect(operator.getByRole("link", { name: "Desk monitor" })).toBeVisible();
  await operator.setViewportSize({ width: 390, height: 844 });
  await operator.screenshot({ animations: "disabled", path: testInfo.outputPath("mobile.png") });
  await operator.goto("/settings");
  await operator.getByRole("button", { name: "New reply template" }).click();
  await operator.getByLabel("Template name").fill("Shortcut");
  await operator.getByRole("textbox", { name: "Reply" }).fill("On it.");
  await operator.getByRole("button", { name: "Save template" }).click();
  await expect(operator.getByText("Shortcut", { exact: true })).toBeVisible();
  await operator.goto("/tickets/" + first);
  await operator.getByRole("textbox", { name: "Reply to requester" }).fill("::Short");
  await operator.getByRole("option", { name: /Shortcut/ }).click();
  await expect(operator.getByRole("textbox", { name: "Reply to requester" })).toHaveValue("On it.");
  await operator.context().close();
  await admin.context().close();
});
