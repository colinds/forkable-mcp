import { browserInputSchema } from "@forkable-mcp/shared/contracts/browser.ts";
import { setMealInputSchema } from "@forkable-mcp/shared/contracts/inputs.ts";

export const MEAL_PATH = "/delivery/$deliveryId/menu/$menuId/item/$itemId";
export const navigationSchema = browserInputSchema.pick({ view: true }).extend({
  sourcePieceId: setMealInputSchema.shape.sourcePieceId,
});
export const mealIdentitySchema = setMealInputSchema.pick({
  deliveryId: true,
  menuId: true,
  itemId: true,
});

export function parseMealParams(params: {
  deliveryId: string | number;
  menuId: string | number;
  itemId: string | number;
}) {
  return mealIdentitySchema.parse({
    deliveryId: Number(params.deliveryId),
    menuId: Number(params.menuId),
    itemId: Number(params.itemId),
  });
}
