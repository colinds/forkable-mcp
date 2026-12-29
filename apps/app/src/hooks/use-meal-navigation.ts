import { useRouter } from "@tanstack/react-router";
import type { Delivery } from "@forkable-mcp/shared/contracts/meals.ts";
import type { BrowserView } from "@forkable-mcp/shared/contracts/browser.ts";
import { useMealApp } from "@/app/lib/app-context.ts";
import { isPastDelivery } from "@/app/lib/initial-view.ts";
import { MEAL_PATH, type navigationSchema } from "@/app/lib/navigation.ts";
import type { z } from "zod";

export function useMealNavigation(
  delivery: Delivery | undefined,
  clearFeedback: () => void,
  changeDay: (deliveryId?: number) => void,
  resetFilters: () => void,
) {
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
    changeDay(selected?.deliveryId);
    void browse({ sourcePieceId: undefined });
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
    setView: (view: BrowserView, sourcePieceId?: string | number) =>
      browse({ view, sourcePieceId }),
    browse: () => {
      resetFilters();
      void browse({ sourcePieceId: undefined, view: "browse" }, false);
    },
    setDelivery: (deliveryId: number) => {
      if (queryClient.isMutating()) return;
      clearFeedback();
      changeDay(deliveryId);
      void browse({ sourcePieceId: undefined }, false);
    },
  };
}
