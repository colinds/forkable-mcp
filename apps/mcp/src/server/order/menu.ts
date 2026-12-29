import type { menuPreferences } from "./diets.ts";
import type { ForkableClient } from "../net/client.ts";
import { loadMenusByIds } from "./data.ts";
import { type Menu as PublicMenu, type Detail } from "@forkable-mcp/shared/contracts/meals.ts";
import { optionPrice, resolveItemModifiers } from "@/server/order/selections.ts";
import { formatMoney } from "@/server/order/format.ts";
import { type Menu, type MenuItem, type MenuSummary, type Delivery } from "@/server/order/types.ts";
import { ingredientCategories, type loadMenuIndicators } from "./menu-indicators.ts";

export function formatKnownPrice(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? formatMoney(value)
    : "price unavailable";
}

type ResolvedItem = { item: MenuItem; menu: Menu };

export function flattenItems<Modifier>(menus: Menu<Modifier>[]) {
  return menus.flatMap((menu) =>
    menu.sections.flatMap((s) => s.items.map((item) => ({ item, menu }))),
  );
}

// Preserve the first occurrence if a menu lists an item under several sections.
export function itemLookup(menus: MenuSummary[]) {
  const items = new Map<string, MenuItem<{ id: number }>>();
  for (const { menu, item } of flattenItems(menus)) {
    const key = `${menu.id}:${item.id}`;
    if (!items.has(key)) items.set(key, item);
  }
  return (menuId: number, itemId: number) => {
    const item = items.get(`${menuId}:${itemId}`);
    return {
      menuId,
      itemId,
      name: item?.name ?? null,
      price: item?.price ?? null,
      imageUrl: item?.imageUrl ?? null,
    };
  };
}

/** Restrict details to available menus. An unqualified ID still needs an ambiguity check. */
export async function loadAvailableItem(
  client: ForkableClient,
  delivery: Delivery,
  itemId: number,
  menuId?: number,
): Promise<ResolvedItem> {
  const deliveryId = delivery.id;
  const ids = (delivery.availableMenuIds ?? []).filter((id) => menuId == null || id === menuId);
  const menus = ids.length ? await loadMenusByIds(client, delivery, ids) : [];
  if (menuId != null) return resolveExactItem(menus, menuId, itemId, deliveryId);
  const matches = flattenItems(menus).filter(({ item }) => item.id === itemId);
  if (matches.length === 0) {
    throw new Error(`Item ${itemId} is not on any menu available for delivery ${deliveryId}.`);
  }
  if (matches.length > 1) {
    const matchingMenus = [...new Set(matches.map((m) => m.menu.id))].join(", ");
    throw new Error(
      `Item ${itemId} appears on multiple menus for delivery ${deliveryId} (menus: ${matchingMenus}); ` +
        `pass menuId to disambiguate.`,
    );
  }
  return matches[0]!;
}

export function resolveExactItem(
  menus: Menu[],
  menuId: number,
  itemId: number,
  deliveryId: number,
): ResolvedItem {
  const matches = flattenItems(menus).filter(
    (x) => x.menu.id === menuId && x.item.menuId === menuId && x.item.id === itemId,
  );
  if (matches.length !== 1) {
    throw new Error(
      matches.length
        ? `Menu ${menuId} contains item ${itemId} more than once; refusing an ambiguous match.`
        : `Item ${itemId} was not found on menu ${menuId} for delivery ${deliveryId}.`,
    );
  }
  return matches[0]!;
}

/** Menu and item identity plus the fields needed to choose what to order. */
export function compactMenus(
  menus: MenuSummary[],
  preferences: ReturnType<typeof menuPreferences>,
  indicators: Awaited<ReturnType<typeof loadMenuIndicators>>,
): PublicMenu[] {
  return menus.map((m) => ({
    menuId: m.id,
    name: m.displayName || m.name || `menu ${m.id}`,
    capacityStatus: indicators.capacity.get(m.id),
    items: m.sections
      .flatMap((section) => section.items)
      .map((item) => ({
        itemId: item.id,
        name: item.name,
        price: item.price ?? null,
        imageUrl: item.imageUrl ?? null,
        description: item.description ?? null,
        diet: item.dietLevel != null ? (preferences.byLevel.get(item.dietLevel) ?? null) : null,
        ingredients: ingredientCategories(item.ingredientTags, indicators.groups),
        excludedByPreferences: preferences.excludes(item) || undefined,
        hasModifiers: (item.modifiers?.length ?? 0) > 0,
      })),
  }));
}

/** Full modifiers and options for one requested item. */
export function itemDetail(item: MenuItem, menu: Menu): Detail {
  return {
    menuId: menu.id,
    itemId: item.id,
    name: item.name,
    price: item.price ?? null,
    description: item.description ?? null,
    imageUrl: item.imageUrl ?? null,
    instructionsAllowed: !menu.disableSpecialInstructions,
    modifiers: resolveItemModifiers(item).map((mod) => ({
      id: mod.id,
      name: mod.display || mod.name || `modifier ${mod.id}`,
      required: !!mod.required,
      min: mod.min ?? null,
      max: mod.max ?? null,
      options: mod.options.map((o) => ({
        id: o.id,
        name: o.name,
        price: optionPrice(o, mod, menu),
      })),
    })),
  };
}

/** Human-readable rendering of an itemDetail(). */
export function fmtItemDetail(d: Detail): string {
  return [
    `${d.name}  ${formatKnownPrice(d.price)}${d.description ? ` — ${d.description}` : ""}`,
    ...fmtItemModifiers(d),
  ].join("\n");
}

export function fmtItemModifiers(d: Detail): string[] {
  return d.modifiers.map((mod) => {
    const req = mod.required ? " (required)" : "";
    const opts = mod.options
      .map((o) => `${o.id}:${o.name}${o.price ? ` +${formatMoney(o.price)}` : ""}`)
      .join(", ");
    return `  ${mod.name}${req} [${mod.min ?? 0}-${mod.max ?? "∞"}]: ${opts}`;
  });
}

// Markdown keeps dish images visible in clients that render tool text.
export function imageMd(item: { name: string; imageUrl?: string | null }): string {
  return item.imageUrl ? `\n      ![${item.name}](${item.imageUrl})` : "";
}
