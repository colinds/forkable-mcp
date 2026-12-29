import { expect, test, type Page } from "@playwright/test";
import { fixtureUrl, type FixtureConfig } from "./fixture-config.ts";

async function replaceMeal(
  page: Page,
  write: FixtureConfig["write"],
  displayMode: FixtureConfig["displayMode"] = "inline",
) {
  await page.clock.setFixedTime(new Date("2026-10-05T12:00:00-07:00"));
  await page.route("https://cdn.filestackcontent.com/**", (route) => route.abort());
  await page.goto(fixtureUrl({ write, displayMode }));
  const ui = page.frameLocator("iframe");
  await ui.getByRole("button", { name: /View Spicy tofu/ }).click();
  await ui.getByLabel("Meal to replace").selectOption("b");
  await ui.getByLabel("Kimchi").check();
  await ui.getByRole("button", { name: "Replace meal · $16.00" }).click();
  return ui;
}

function writes(page: Page) {
  return page.evaluate(() =>
    (window as unknown as { calls: { name: string; arguments: Record<string, unknown> }[] }).calls
      .filter((c) => c.name === "set_meal")
      .map((c) => c.arguments),
  );
}

test("a dietary warning waits for confirmation and cancellation preserves edits", async ({
  page,
}) => {
  const ui = await replaceMeal(page, { warning: "Conflicts with your dietary preferences: soy." });
  const review = ui.getByRole("dialog", { name: "Review meal" });
  await expect(review).toContainText("soy");
  await expect(review).not.toContainText("fixture-token");
  await review.getByRole("button", { name: "Cancel" }).click();
  await expect(ui.getByLabel("Kimchi")).toBeChecked();
  await expect(ui.getByLabel("Meal to replace")).toHaveValue("b");
  await expect(ui.getByRole("button", { name: "Replace meal · $16.00" })).toBeEnabled();
  expect(await writes(page)).toHaveLength(1);
});

for (const totalCents of [1800, null]) {
  test(`a changed price (${totalCents}) requires approval of the exact preview`, async ({
    page,
  }) => {
    const ui = await replaceMeal(page, { totalCents }, "fullscreen");
    const review = ui.getByRole("dialog", { name: "Review meal" });
    await expect(review).toContainText(totalCents == null ? "price unavailable" : "$18.00");
    const previews = await writes(page);
    expect(previews).toHaveLength(1);
    await review.getByRole("button", { name: "Confirm change" }).click();
    await expect(ui.getByText("Change sent. Delivery refreshed.")).toBeVisible();
    expect(await writes(page)).toEqual([
      previews[0],
      { ...previews[0], confirmToken: "fixture-token" },
    ]);
  });
}

test("a replacement preview returned by confirmation never shows or reuses the new token", async ({
  page,
}) => {
  const ui = await replaceMeal(page, { outcome: "new-preview" });
  await expect(ui.getByRole("alert")).toHaveText("Confirmation expired.");
  await expect(ui.locator("body")).not.toContainText("fixture-secret");
  expect(await writes(page)).toHaveLength(2);
});

for (const [outcome, message] of [
  ["reauth", "session expired"],
  ["planning-error", "Delivery 1 not found"],
] as const) {
  test(`preview preserves the ${outcome} explanation without confirming`, async ({ page }) => {
    const ui = await replaceMeal(page, { outcome });
    await expect(ui.getByRole("alert")).toContainText(message);
    expect(await writes(page)).toHaveLength(1);
  });
}
