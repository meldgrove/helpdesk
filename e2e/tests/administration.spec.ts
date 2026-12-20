import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

test("administration shows only permitted pages and returns to the filtered tickets", async ({ browser }) => {
  const page = await signIn(browser, "alma");
  await expect(page).toHaveURL(/\/board/);
  await page.goto("/tickets?q=laptop&status=all");
  const tickets = page.url();
  await expect(page.getByRole("link", { name: "Request form" })).toHaveCount(0);
  await page.getByRole("link", { name: "Open the administration" }).click();
  await expect(page).toHaveURL(/\/admin\/form$/);
  const admin = page.getByRole("navigation", { name: "Administration" });
  await expect(admin.getByRole("link")).toHaveText(["Request form", "Templates", "People"]);
  await admin.getByRole("link", { name: "People" }).click();
  await expect(page).toHaveURL(/\/admin\/people$/);
  await page.getByRole("link", { name: "Close the administration" }).click();
  await expect(page).toHaveURL(tickets);
  await page.context().close();
});
