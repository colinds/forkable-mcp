import { refreshMeals } from "@/app/lib/meal-refresh.ts";
import { afterEach, expect, mock, test } from "bun:test";
import { createMealQueries, createQueryClient } from "@/app/lib/queries.ts";
import type { Delivery } from "@forkable-mcp/shared/contracts/meals.ts";

const clients: ReturnType<typeof createQueryClient>[] = [];
function client() {
  const instance = createQueryClient();
  clients.push(instance);
  return instance;
}
afterEach(() => {
  clients.splice(0).forEach((instance) => instance.clear());
});

const item = {
  menuId: 10,
  itemId: 7,
  name: "Curry",
  price: 15,
  imageUrl: null,
  description: null,
  modifiers: [],
};
const delivery: Delivery = {
  deliveryId: 1,
  date: "2099-10-05",
  service: "Lunch",
  club: "Office",
  status: "confirmed",
  fulfillment: "initial",
  meals: [],
};

test("concurrent page loaders share one MCP request", async () => {
  const call = mock(async () => ({ content: [], structuredContent: { item } }));
  const queries = createMealQueries(call);
  const cache = client();
  const options = queries.detail({ deliveryId: 1, menuId: 10, itemId: 7 });
  const results = await Promise.all([
    cache.ensureQueryData(options),
    cache.ensureQueryData(options),
  ]);
  expect(results[0]).toEqual(item);
  expect(results[1]).toEqual(item);
  expect(call).toHaveBeenCalledTimes(1);
  expect(await cache.ensureQueryData(options)).toEqual(item);
  expect(call).toHaveBeenCalledTimes(1);
});

test("meal cache identity includes delivery, menu and item", async () => {
  const call = mock(async (_name: string, args: Record<string, unknown>) => ({
    content: [],
    structuredContent: { item: { ...item, menuId: args.menuId, itemId: args.itemId } },
  }));
  const queries = createMealQueries(call);
  const cache = client();
  await cache.ensureQueryData(queries.detail({ deliveryId: 1, menuId: 10, itemId: 7 }));
  await cache.ensureQueryData(queries.detail({ deliveryId: 1, menuId: 20, itemId: 7 }));
  await cache.ensureQueryData(queries.detail({ deliveryId: 2, menuId: 10, itemId: 7 }));
  expect(call).toHaveBeenCalledTimes(3);
});

test("MCP errors are rejected without additional Query retries", async () => {
  const call = mock(async () => ({
    isError: true,
    content: [{ type: "text" as const, text: "Session expired" }],
  }));
  const cache = client();
  await expect(cache.fetchQuery(createMealQueries(call).deliveries())).rejects.toThrow(
    "Session expired",
  );
  expect(call).toHaveBeenCalledTimes(1);
  expect(cache.getDefaultOptions().mutations).toMatchObject({
    retry: false,
    networkMode: "always",
  });
  const write = mock(async () => {
    throw new Error("Outcome unknown");
  });
  const mutation = cache.getMutationCache().build(cache, { mutationFn: write });
  await expect(mutation.execute(undefined)).rejects.toThrow("Outcome unknown");
  expect(write).toHaveBeenCalledTimes(1);
});

test("launch uses the specified range and sorts fresh deliveries", async () => {
  const later = { ...delivery, deliveryId: 2, date: "2099-10-06" };
  const call = mock(async () => ({ structuredContent: { deliveries: [later, delivery] } }));
  const input = { from: delivery.date, to: later.date };
  const queries = createMealQueries(call, { input, result: {} });
  const listed = await client().ensureQueryData(queries.deliveries());
  expect(listed.map((entry) => entry.deliveryId)).toEqual([1, 2]);
  expect(call).toHaveBeenCalledWith("list_deliveries", input);
});

test("manual refresh marks other dates stale without loading them, while writes stay scoped", async () => {
  const cache = client();
  const menuReads: number[] = [];
  const queries = createMealQueries(async (name, args) => {
    if (name === "list_deliveries") return { structuredContent: { deliveries: [delivery] } };
    if (name !== "get_menus" || !("deliveryId" in args)) throw Error("Unexpected read");
    menuReads.push(args.deliveryId);
    return { structuredContent: { menus: [{ menuId: 10, name: "Kitchen", items: [item] }] } };
  });
  const other = queries.menus({ ...delivery, deliveryId: 2 });
  await cache.fetchQuery(other);
  await refreshMeals(cache, queries, 1, "write");
  await cache.fetchQuery(other);
  expect(menuReads).toEqual([2]);
  await refreshMeals(cache, queries, 1, "manual");
  expect(menuReads).toEqual([2]);
  await cache.fetchQuery(other);
  expect(menuReads).toEqual([2, 2]);
});
