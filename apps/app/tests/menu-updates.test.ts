import { expect, test } from "bun:test";
import { defaultFilters, visibleMeals } from "@/app/lib/menu-filters.ts";
import { createContextUpdater } from "@/app/lib/model-context.ts";

test("search follows menu and recommendation replacements without mixing repeated item IDs", () => {
  const menus = [1, 2].map((menuId) => ({
    menuId,
    name: "Café",
    items: [{ itemId: 7, name: "Bowl", imageUrl: null, price: 10 }],
  }));
  const first = [{ menuId: 1, itemId: 7, rank: 1 }];
  const second = [{ menuId: 2, itemId: 7, rank: 1 }];
  const filters = { ...defaultFilters, recommendedOnly: true };
  expect(visibleMeals(menus, first, "cafe", filters)[0]?.menu.menuId).toBe(1);
  expect(visibleMeals(menus, second, "bowl", filters)[0]?.menu.menuId).toBe(2);
  expect(visibleMeals(menus.slice(0, 1), second, "bowl", filters)).toEqual([]);
  const matches = visibleMeals(menus, first, "server match", defaultFilters, [...second, ...first]);
  expect(matches.map((row) => row.menu.menuId)).toEqual([2, 1]);
});

test("an obsolete context queued behind a slow host is never sent", async () => {
  const held = Promise.withResolvers<void>();
  const sent: unknown[] = [];
  const update = createContextUpdater({
    getHostCapabilities: () => ({ updateModelContext: { structuredContent: {} } }),
    getHostContext: () => ({}),
    updateModelContext: async ({ structuredContent }) => {
      sent.push(structuredContent?.search);
      await held.promise;
      return {};
    },
  });
  const controller = new AbortController();
  const browse = update({ structuredContent: { search: "" } });
  await Promise.resolve();
  const partial = update({ structuredContent: { search: "to" } }, controller.signal);
  controller.abort();
  const final = update({ structuredContent: { search: "tofu" } });
  held.resolve();
  await Promise.all([browse, partial, final]);
  expect(sent).toEqual(["", "tofu"]);
});
