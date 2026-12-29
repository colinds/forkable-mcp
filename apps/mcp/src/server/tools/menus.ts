import { withReauth } from "@forkable-mcp/shared/contracts/errors.ts";
import {
  getMenusResultSchema,
  searchResultsSchema,
  recommendationsSchema,
} from "@forkable-mcp/shared/contracts/meals.ts";
import {
  getMenusInputSchema,
  searchItemsInputSchema,
  recommendMealsInputSchema,
} from "@forkable-mcp/shared/contracts/inputs.ts";
import { type McpServer } from "@modelcontextprotocol/server";

import { appResult, errResult } from "@/server/results.ts";
import { guardRead, APP_TOOL_META } from "@/server/tools/shared.ts";
import { loadDiets, menuPreferences } from "../order/diets.ts";
import { loadMenuDelivery, loadMenuSummaries } from "@/server/order/data.ts";
import { loadMenuIndicators } from "@/server/order/menu-indicators.ts";
import { isMenuSoldOut } from "@forkable-mcp/shared/menu-availability.ts";
import {
  imageMd,
  itemLookup,
  loadAvailableItem,
  formatKnownPrice,
  compactMenus,
  itemDetail,
  fmtItemDetail,
} from "@/server/order/menu.ts";

export function registerMenuTool(server: McpServer): void {
  server.registerTool(
    "get_menus",
    {
      _meta: APP_TOOL_META,
      title: "Get menus for a delivery",
      description:
        "List menu items for a delivery. Item IDs can repeat across menus; pass both menuId and itemId " +
        "to get the modifier and option IDs for one item.",
      inputSchema: getMenusInputSchema,
      outputSchema: withReauth(getMenusResultSchema),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ deliveryId, itemId, menuId }) =>
      guardRead(async (client) => {
        const { delivery: d, restrictions } = await loadMenuDelivery(client, deliveryId);
        if (!d) return errResult(`Delivery ${deliveryId} not found in your upcoming deliveries.`);
        // Detail mode includes the modifier and option ids needed for set_meal.
        if (itemId != null) {
          const { item, menu } = await loadAvailableItem(client, d, itemId, menuId);
          const detail = itemDetail(item, menu);
          return appResult(getMenusResultSchema, fmtItemDetail(detail) + imageMd(item), {
            item: detail,
          });
        }

        const menus = await loadMenuSummaries(client, d);
        if (!menus.length)
          return appResult(getMenusResultSchema, `Delivery ${deliveryId} has no available menus.`, {
            menus: [],
          });
        const [diets, indicators] = await Promise.all([
          loadDiets(client),
          loadMenuIndicators(client, d, menus),
        ]);
        const prefs = menuPreferences(diets, restrictions);
        const compact = compactMenus(menus, prefs, indicators);
        const summary = compact
          .map((menu) => {
            const lines = menu.items.map(
              (it) => `    ${it.itemId}  ${it.name}  ${formatKnownPrice(it.price)}${imageMd(it)}`,
            );
            return `${menu.name} (${lines.length} items)${isMenuSoldOut(menu) ? " — sold out" : ""}:\n${lines.join("\n")}`;
          })
          .join("\n\n");
        return appResult(getMenusResultSchema, summary || "No items.", {
          menus: compact,
          savedPreferences: prefs.labels,
        });
      }),
  );
}

export function registerSearchTool(server: McpServer): void {
  server.registerTool(
    "search_items",
    {
      _meta: APP_TOOL_META,
      title: "Search menu items",
      description:
        "Search items across a delivery's available menus by keyword. Returns meal data without opening a UI. To display results, call open_forkable afterwards with this deliveryId and query.",
      inputSchema: searchItemsInputSchema,
      outputSchema: withReauth(searchResultsSchema),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ deliveryId, query }) =>
      guardRead(async (client) => {
        const { delivery: d } = await loadMenuDelivery(client, deliveryId);
        if (!d?.availableMenuIds?.length)
          return errResult(`Delivery ${deliveryId} not found or has no menus.`);
        const res = await client.query<{ nodes: { id: number; menuId: number }[] }>(
          "searchMenuItems",
          { menuIds: d.availableMenuIds, search: query },
          "nodes { id menuId }",
        );
        const nodes = res?.nodes ?? [];
        if (!nodes.length)
          return appResult(searchResultsSchema, `No items match "${query}".`, { items: [] });
        const findItem = itemLookup(await loadMenuSummaries(client, d));
        const results = nodes.map((node) => findItem(node.menuId, node.id));
        const lines = results.map(
          (r) =>
            `  ${r.itemId}  ${r.name ?? "(item)"}  ${formatKnownPrice(r.price)}  [menu ${r.menuId}]${imageMd({ name: r.name ?? "item", imageUrl: r.imageUrl })}`,
        );
        return appResult(searchResultsSchema, `Matches for "${query}":\n${lines.join("\n")}`, {
          items: results,
        });
      }),
  );
}

export function registerRecommendationTool(server: McpServer): void {
  server.registerTool(
    "recommend_meals",
    {
      _meta: APP_TOOL_META,
      title: "Recommend meals",
      description: "Return Forkable's ranked meal suggestions for a delivery.",
      inputSchema: recommendMealsInputSchema,
      outputSchema: withReauth(recommendationsSchema),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ deliveryId, limit }) =>
      guardRead(async (client) => {
        const { delivery: d, userId } = await loadMenuDelivery(client, deliveryId);
        if (!d?.availableMenuIds?.length)
          return errResult(`Delivery ${deliveryId} not found or has no menus.`);
        const scores = await client.query<{ menuId: number; itemId: number; score: number }[]>(
          "mealGenerationScores",
          { deliveryId, menuIds: d.availableMenuIds, userId },
          "menuId itemId score",
        );
        const top = (scores ?? []).toSorted((a, b) => b.score - a.score).slice(0, limit ?? 8);
        if (!top.length)
          return appResult(recommendationsSchema, "No recommendations available.", {
            recommendations: [],
          });
        const findItem = itemLookup(await loadMenuSummaries(client, d));
        const enriched = top.map(({ menuId, itemId }, index) => {
          const { name, price, imageUrl } = findItem(menuId, itemId);
          return {
            menuId,
            itemId,
            rank: index + 1,
            name: name ?? `item ${itemId}`,
            price,
            imageUrl,
          };
        });
        const lines = enriched.map(
          (e, i) => `  ${i + 1}. ${e.name}  ${formatKnownPrice(e.price)}${imageMd(e)}`,
        );
        return appResult(
          recommendationsSchema,
          `Top picks for delivery ${deliveryId}:\n${lines.join("\n")}`,
          {
            recommendations: enriched,
          },
        );
      }),
  );
}
