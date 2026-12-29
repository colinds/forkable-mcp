import { useMutation, useQuery, useSuspenseQuery, skipToken } from "@tanstack/react-query";
import { useParams, useRouterState, useSearch } from "@tanstack/react-router";
import type { MealReference } from "@forkable-mcp/shared/meal-reference.ts";
import type { Menu, Recommendation, SearchMatch } from "@forkable-mcp/shared/contracts/meals.ts";
import { isPastDelivery } from "@/app/lib/initial-view.ts";
import { useMealWrite } from "./use-meal-write.ts";
import { useMealNavigation } from "./use-meal-navigation.ts";
import { refreshMeals } from "@/app/lib/meal-refresh.ts";
import { useBrowseState } from "./use-browse-state.ts";
import { useMealApp } from "@/app/lib/app-context.ts";
import { MEAL_PATH } from "@/app/lib/navigation.ts";
import { useOnReturn } from "./use-on-return.ts";

import type { MealDraftValues, MealPreview } from "@/app/lib/editor-types.ts";

type PendingAction = "loading" | "saving" | "drafting";
export type MealBrowserController = ReturnType<typeof useMealBrowser>;
const noMatches: SearchMatch[] = [];
const noMenus: Menu[] = [];
const noRecommendations: Recommendation[] = [];

export function useMealBrowser() {
  const {
    host: { createDraft: writeDraft },
    displayMode,
    queries,
    queryClient,
  } = useMealApp();
  const route = useSearch({ from: "__root__" });
  const inMealRoute = useRouterState({ select: (state) => state.location.pathname !== "/" });
  const params = useParams({ from: MEAL_PATH, shouldThrow: false });
  const target = inMealRoute ? params : undefined;
  const { launch } = queries;
  const view = route.view ?? launch.view;
  const presentation = displayMode === "fullscreen" ? "browse" : view;
  const showMenus = presentation !== "delivery";

  const deliveriesQuery = useSuspenseQuery(queries.deliveries());
  const deliveries = deliveriesQuery.data;
  const {
    state: navigation,
    changeDay,
    resetFilters,
    ...controls
  } = useBrowseState(deliveries[0]?.deliveryId);
  const wanted = target?.deliveryId ?? navigation.deliveryId;
  const delivery =
    wanted == null ? deliveries[0] : deliveries.find((item) => item.deliveryId === wanted);
  const upcoming = delivery && !isPastDelivery(delivery.date) ? delivery : undefined;
  const menusQuery = useQuery(
    upcoming && (showMenus || target || upcoming.meals.length)
      ? queries.menus(upcoming)
      : { queryKey: ["menus"], queryFn: skipToken },
  );
  const recommendationsQuery = useQuery(
    upcoming && showMenus
      ? queries.recommendations(upcoming, launch.limit)
      : { queryKey: ["recommendations"], queryFn: skipToken },
  );
  const statusQuery = useQuery(
    delivery && presentation !== "meals"
      ? queries.status(delivery)
      : { queryKey: ["status"], queryFn: skipToken },
  );
  const detailQuery = useQuery(
    target && upcoming ? queries.detail(target) : { queryKey: ["meal"], queryFn: skipToken },
  );
  const serverSearch =
    showMenus && navigation.serverSearch && !!navigation.query.trim() && !!upcoming;
  const searchQuery = useQuery(
    serverSearch
      ? queries.search(upcoming.deliveryId, navigation.query)
      : { queryKey: ["search"], queryFn: skipToken },
  );
  const menus = menusQuery.data?.menus ?? noMenus;
  const detail = target ? detailQuery.data : undefined;
  const listedItem = target
    ? menus
        .find((menu) => menu.menuId === target.menuId)
        ?.items.find((item) => item.itemId === target.itemId)
    : undefined;
  let selectedMeal: MealPreview | undefined;
  if (detail)
    selectedMeal = { ...detail, ingredients: listedItem?.ingredients ?? detail.ingredients };
  else if (listedItem && target)
    selectedMeal = {
      ...listedItem,
      menuId: target.menuId,
      description: listedItem.description ?? null,
    };

  const { returnToBrowser, ...actions } = useMealNavigation(
    delivery,
    clearFeedback,
    changeDay,
    resetFilters,
  );
  async function refreshBrowser(reason: "write" | "manual") {
    const selected = await refreshMeals(queryClient, queries, delivery?.deliveryId, reason);
    returnToBrowser(selected);
  }
  const { writeMutation, review } = useMealWrite(
    () => refreshBrowser("write"),
    () => returnToBrowser(delivery),
  );
  const refreshMutation = useMutation({
    mutationFn: () => refreshBrowser("manual"),
    onSuccess: () => {
      writeMutation.reset();
      draftMutation.reset();
    },
  });
  const draftMutation = useMutation({
    mutationFn: async (reference: MealReference) => {
      if (!writeDraft) throw new Error("Chat drafts are unavailable in this host.");
      await writeDraft(reference);
    },
  });
  const needsRefresh = writeMutation.data?.needsRefresh ?? false;

  let pendingAction: PendingAction | undefined;
  if (writeMutation.isPending) pendingAction = "saving";
  else if (draftMutation.isPending) pendingAction = "drafting";
  else if (refreshMutation.isPending || detailQuery.isLoading || (!!target && menusQuery.isLoading))
    pendingAction = "loading";
  const busy = pendingAction !== undefined;
  const readError =
    (target ? detailQuery.error : searchQuery.error) ?? menusQuery.error ?? deliveriesQuery.error;
  const missingDelivery = deliveriesQuery.isSuccess && wanted != null && !delivery;
  const error = writeMutation.error ?? draftMutation.error ?? refreshMutation.error ?? readError;
  const fallbackNotice = missingDelivery
    ? "This delivery is not in the requested date range. Refresh to see current deliveries."
    : "";
  const notice = [
    writeMutation.data?.notice,
    error?.message ??
      (draftMutation.isSuccess
        ? "Added to your draft. Edit it in chat, then send when ready."
        : fallbackNotice),
  ]
    .filter(Boolean)
    .join(" ");

  const canRefreshOnReturn =
    deliveriesQuery.isSuccess && !busy && !inMealRoute && !statusQuery.isLoading && !needsRefresh;
  useOnReturn(canRefreshOnReturn, () => {
    void queryClient.invalidateQueries(
      {
        predicate: ({ queryKey: [kind] }) => kind === "deliveries" || kind === "status",
      },
      { cancelRefetch: false },
    );
  });

  function canWrite() {
    return (
      !busy &&
      !needsRefresh &&
      !queryClient.isMutating() &&
      !!delivery &&
      !isPastDelivery(delivery.date)
    );
  }

  function clearFeedback() {
    if (!needsRefresh && !writeMutation.isIdle) writeMutation.reset();
    if (!draftMutation.isIdle) draftMutation.reset();
  }
  return {
    ...actions,
    ...controls,
    review,
    launch,
    view,
    presentation,
    editing: inMealRoute,
    state: {
      deliveries,
      delivery,
      menus,
      savedPreferences: menusQuery.data?.savedPreferences,
      mealsLoading:
        menusQuery.isLoading ||
        (serverSearch && searchQuery.isLoading) ||
        (navigation.filters.recommendedOnly && recommendationsQuery.isLoading),
      recommendations: recommendationsQuery.data ?? noRecommendations,
      detail,
      detailError: detailQuery.error,
      selectedMeal,
      deliveryStatus: statusQuery.data,
      statusUnavailable: statusQuery.isError,
      statusLoading: statusQuery.isLoading,
      recommendationsLoading: recommendationsQuery.isLoading,
      recommendationsUnavailable: recommendationsQuery.isError,
      query: navigation.query,
      filters: navigation.filters,
      usePreferences: navigation.usePreferences,
      // Don't offer local matches while Forkable is still ranking the launch query.
      searchMatches: serverSearch && searchQuery.isPending ? noMatches : searchQuery.data,
      busy,
      pendingAction,
      notice,
      problem: !!error || missingDelivery || !!writeMutation.data?.problem,
      needsRefresh,
    },
    refresh: () => {
      if (queryClient.isMutating() === 0) refreshMutation.mutate();
    },
    submit: (draft: MealDraftValues) => {
      if (!delivery || !detail || !canWrite()) return;
      // Validation is part of the mutation so the same error state covers form and server failures.
      writeMutation.mutate({ kind: "set", delivery, detail, draft });
    },
    skipMeal: async (pieceId: string | number) => {
      if (!delivery || !canWrite()) return false;
      const meal = delivery.meals.find(
        (candidate) => String(candidate.pieceId) === String(pieceId),
      );
      if (!meal || meal.cancellationPending) return false;
      try {
        const result = await writeMutation.mutateAsync({
          kind: "remove",
          deliveryId: delivery.deliveryId,
          pieceId: meal.pieceId,
        });
        return !result.problem;
      } catch {
        return false;
      }
    },
    askAboutMeal: writeDraft
      ? (reference: MealReference) => {
          if (busy || queryClient.isMutating() > 0) return;
          draftMutation.mutate(reference);
        }
      : undefined,
    clearFeedback,
  };
}
