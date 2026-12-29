import { useMemo } from "react";
import { useViewState } from "@modelcontextprotocol/ext-apps/react";
import { z } from "zod";
import { browserInputSchema } from "@forkable-mcp/shared/contracts/browser.ts";
import type { Delivery } from "@forkable-mcp/shared/contracts/meals.ts";
import { menuFiltersSchema } from "@forkable-mcp/shared/contracts/menu-filters.ts";
import { useMealApp } from "@/app/lib/app-context.ts";

// Only browsing controls belong to the host. Never persist a meal draft or write state.
const browseSchema = z.object({
  version: z.literal(1),
  deliveryId: browserInputSchema.shape.deliveryId,
  query: z.string(),
  serverSearch: z.boolean(),
  filters: menuFiltersSchema,
  usePreferences: z.boolean(),
});
export type BrowseState = z.infer<typeof browseSchema>;

export function useBrowseState(deliveries: Delivery[]) {
  const { app, initial, queries } = useMealApp();
  const input = initial?.input;
  const defaults: BrowseState = {
    version: 1,
    deliveryId: input?.deliveryId,
    query: input?.query ?? "",
    serverSearch: !!input?.query?.trim(),
    filters: queries.launch.filters,
    usePreferences: true,
  };
  const [value, save] = useViewState(app.getHostCapabilities()?.viewState ? app : null, defaults);
  const restored = useMemo(() => browseSchema.safeParse(value).data, [value]);
  const state =
    restored &&
    (restored.deliveryId == null || deliveries.some((d) => d.deliveryId === restored.deliveryId))
      ? restored
      : defaults;
  function update(patch: Partial<BrowseState>) {
    save({ ...state, deliveryId: state.deliveryId ?? deliveries[0]?.deliveryId, ...patch });
  }
  return { state, update };
}
