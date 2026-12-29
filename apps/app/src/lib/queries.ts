import { queryOptions, QueryClient } from "@tanstack/react-query";
import {
  deliveriesSchema,
  menusSchema,
  recommendationsSchema,
  deliveryStatusSchema,
  itemDetailSchema,
  searchResultsSchema,
  type Delivery,
} from "@forkable-mcp/shared/contracts/meals.ts";
import { data, type CallTool } from "./tools.ts";
import { initialLaunch, type InitialView } from "./initial-view.ts";

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        retryOnMount: false,
        networkMode: "always",
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
      mutations: { retry: false, networkMode: "always" },
    },
  });
}

function sortDeliveries(deliveries: Delivery[]) {
  return deliveries.toSorted((a, b) => a.date.localeCompare(b.date) || a.deliveryId - b.deliveryId);
}

export function createMealQueries(call: CallTool, initial?: InitialView) {
  const { from, to } = initial?.input ?? {};
  const range = { from, to };
  return {
    launch: initialLaunch(initial),
    deliveries: () =>
      queryOptions({
        queryKey: ["deliveries", range],
        queryFn: async () =>
          sortDeliveries(data(await call("list_deliveries", range), deliveriesSchema).deliveries),
      }),
    menus: (delivery: Delivery) =>
      queryOptions({
        queryKey: ["menus", delivery.deliveryId],
        queryFn: async () =>
          data(await call("get_menus", { deliveryId: delivery.deliveryId }), menusSchema).menus,
      }),
    recommendations: (delivery: Delivery, limit?: number) =>
      queryOptions({
        queryKey: ["recommendations", delivery.deliveryId, limit],
        queryFn: async () =>
          data(
            await call("recommend_meals", {
              deliveryId: delivery.deliveryId,
              ...(limit != null ? { limit } : {}),
            }),
            recommendationsSchema,
          ).recommendations,
      }),
    status: (delivery: Delivery) =>
      queryOptions({
        queryKey: ["status", delivery.deliveryId, delivery.date],
        queryFn: async () =>
          data(
            await call("get_delivery_status", {
              deliveryId: delivery.deliveryId,
              from: delivery.date,
              to: delivery.date,
            }),
            deliveryStatusSchema,
          ).status,
      }),
    detail: (identity: { deliveryId: number; menuId: number; itemId: number }) =>
      queryOptions({
        queryKey: ["meal", identity.deliveryId, identity.menuId, identity.itemId],
        queryFn: async () => data(await call("get_menus", identity), itemDetailSchema).item,
      }),
    search: (deliveryId: number, query: string) =>
      queryOptions({
        queryKey: ["search", deliveryId, query],
        queryFn: async () =>
          data(await call("search_items", { deliveryId, query }), searchResultsSchema).items,
      }),
  };
}

export type MealQueries = ReturnType<typeof createMealQueries>;
