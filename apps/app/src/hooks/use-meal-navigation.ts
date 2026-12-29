import { useRouter } from "@tanstack/react-router";
import type { Delivery } from "@forkable-mcp/shared/contracts/meals.ts";
import type { BrowserView } from "@forkable-mcp/shared/contracts/browser.ts";
import { useMealApp } from "@/app/lib/app-context.ts";
import { isPastDelivery } from "@/app/lib/initial-view.ts";
import { defaultFilters, type MenuFilters } from "@/app/lib/menu-filters.ts";
import { MEAL_PATH, type navigationSchema } from "@/app/lib/navigation.ts";
import type { z } from "zod";

const emptyFilters = {
  query: "",
  serverSearch: false,
  filters: defaultFilters,
};
const cleared = { ...emptyFilters, sourcePieceId: undefined };

export function useMealNavigation(delivery: Delivery | undefined, clearFeedback: () => void) {
  const router = useRouter();
  const { queryClient } = useMealApp();
  function browse(patch: z.infer<typeof navigationSchema>, replace = true) {
    return router.navigate({
      to: "/",
      search: (previous) => ({ ...previous, ...patch }),
      replace,
      resetScroll: false,
    });
  }
  function returnToBrowser(selected: Delivery | undefined) {
    const deliveryId = selected?.deliveryId;
    void browse(
      deliveryId === delivery?.deliveryId
        ? { deliveryId, sourcePieceId: undefined }
        : { ...cleared, deliveryId },
    );
  }
  return {
    returnToBrowser,
    back: () => {
      if (queryClient.isMutating()) return false;
      clearFeedback();
      returnToBrowser(delivery);
      return true;
    },
    choose: (menuId: number, itemId: number, sourcePieceId?: string | number) => {
      if (!delivery || isPastDelivery(delivery.date) || queryClient.isMutating()) return;
      clearFeedback();
      void router.navigate({
        to: MEAL_PATH,
        params: { deliveryId: delivery.deliveryId, menuId, itemId },
        resetScroll: false,
        search: (previous) => ({
          ...previous,
          sourcePieceId: sourcePieceId ?? previous.sourcePieceId,
        }),
      });
    },
    setFilters: (filters: MenuFilters) => browse({ filters }),
    setQuery: (query: string, serverSearch = false) => browse({ query, serverSearch }),
    clearFilters: () => browse(emptyFilters),
    setView: (view: BrowserView, sourcePieceId?: string | number) =>
      browse({ view, sourcePieceId }),
    browse: () => browse({ ...cleared, view: "browse" }, false),
    setDelivery: (deliveryId: number) => {
      if (queryClient.isMutating()) return;
      clearFeedback();
      void browse({ ...cleared, deliveryId }, false);
    },
  };
}
