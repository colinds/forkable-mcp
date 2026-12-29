import { orderingNotice } from "@forkable-mcp/shared/ordering.ts";
import { BrowserToolbar } from "@/app/components/browser-toolbar.tsx";
import { ArrowLeft } from "lucide-react";
import { IconButton } from "@/app/components/icon-button.tsx";
import { MealReviewDialog } from "@/app/components/meal/editor/review-dialog.tsx";
import { Outlet } from "@tanstack/react-router";
import { useMealApp } from "@/app/lib/app-context.ts";
import { MealEditorContext } from "@/app/lib/editor-context.ts";
import { activeFilterCount, menuView } from "@/app/lib/menu-filters.ts";
import { isPastDelivery } from "@/app/lib/initial-view.ts";
import { Button } from "@/app/components/button.tsx";
import { DateStrip } from "@/app/components/date-strip.tsx";
import { MealFilters } from "@/app/components/meal/browse/filters.tsx";
import { MealCards } from "@/app/components/meal/browse/grid.tsx";
import { DeliveryProgress } from "@/app/components/delivery-progress.tsx";
import { SelectedMeals } from "@/app/components/meal/browse/selected.tsx";
import { useModelContext } from "@/app/hooks/use-model-context.ts";
import { useMealBrowser } from "@/app/hooks/use-meal-browser.ts";
import { useMemo, useRef, useState } from "react";

export function MealBrowserPage() {
  const { openLink, updateContext, expand, displayMode = "inline" } = useMealApp();
  const [displayError, setDisplayError] = useState<string>();
  const menuHeading = useRef<HTMLHeadingElement>(null);
  const browser = useMealBrowser();
  const { state, presentation, editing } = browser;
  const compact = presentation !== "browse";
  const inlineEditor = displayMode === "inline" && editing;
  const [usePreferences, setUsePreferences] = useState(true);
  const view = useMemo(
    () =>
      menuView({
        menus: state.menus,
        recommendations: state.recommendations,
        query: state.query,
        filters: state.filters,
        searchMatches: state.searchMatches,
        usePreferences,
        layout: presentation === "meals" ? "results" : undefined,
      }),
    [
      state.menus,
      state.recommendations,
      state.query,
      state.filters,
      state.searchMatches,
      usePreferences,
      presentation,
    ],
  );
  const contextFailed = useModelContext(
    { ...state, presentation, source: "", choices: {}, instructions: "" },
    view,
    !state.busy && !editing && (presentation === "delivery" || !state.mealsLoading)
      ? updateContext
      : undefined,
  );
  const { delivery, busy, notice, problem } = state;
  const deadline = delivery && !isPastDelivery(delivery.date) ? orderingNotice(delivery) : "";
  const [opener, setOpener] = useState<HTMLElement>();
  function openFullView() {
    setDisplayError(undefined);
    if (expand)
      void expand().catch(() => setDisplayError("Full view is unavailable in this host."));
  }
  function browseAll() {
    browser.browse();
    openFullView();
  }
  let title = "Meals";
  if (presentation === "browse") title = "Deliveries";
  else if (presentation === "delivery") title = "Your delivery";
  else if (state.query.trim()) title = "Search meals";
  else if (state.filters.recommendedOnly) title = "Recommended meals";
  else if (activeFilterCount(state.filters)) title = "Filtered meals";
  function choose(menuId: number, itemId: number, sourcePieceId?: string | number) {
    setOpener(document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
    browser.choose(menuId, itemId, sourcePieceId);
  }
  function browseMeals(sourcePieceId?: string | number) {
    browser.setView(presentation === "browse" ? browser.view : "meals", sourcePieceId);
    if (presentation === "browse") {
      menuHeading.current?.focus({ preventScroll: true });
      menuHeading.current?.scrollIntoView({ block: "start" });
    }
  }
  return (
    <MealEditorContext
      value={{
        browser,
        inline: displayMode === "inline",
        opener,
        backLabel: presentation === "delivery" ? "Back to delivery" : "Back to meals",
        view,
        presentation,
      }}
    >
      <div aria-busy={busy && !state.selectedMeal} className={compact ? "compact-view" : undefined}>
        <div hidden={inlineEditor}>
          <BrowserToolbar
            title={title}
            date={compact ? delivery?.date : undefined}
            service={presentation === "meals" ? (delivery?.service ?? undefined) : undefined}
            busy={busy}
            onRefresh={browser.refresh}
          >
            {presentation === "meals" && (
              <>
                {browser.launch.view === "delivery" && (
                  <IconButton
                    icon={ArrowLeft}
                    label="Back to delivery"
                    disabled={busy}
                    onClick={() => browser.setView("delivery")}
                  />
                )}
                <Button disabled={busy} onClick={browseAll}>
                  Browse all meals
                </Button>
              </>
            )}
          </BrowserToolbar>
          {displayError && (
            <p role="alert" className="notice">
              {displayError}
            </p>
          )}
          {contextFailed && (
            <p className="muted" role="status">
              Chat context could not be updated. Try reopening the app.
            </p>
          )}
          {notice && !state.selectedMeal && (
            <p className={`notice ${problem ? "error" : ""}`} role={problem ? "alert" : "status"}>
              {notice}
            </p>
          )}
          {!state.deliveries.length && <p className="empty">No upcoming deliveries.</p>}
          {!!state.deliveries.length && (
            <>
              {presentation === "browse" && (
                <DateStrip
                  deliveries={state.deliveries}
                  selectedId={delivery?.deliveryId}
                  busy={busy}
                  onSelect={browser.setDelivery}
                />
              )}
              {deadline && <p className="notice">{deadline}</p>}
              {presentation !== "meals" && delivery && (
                <SelectedMeals
                  delivery={delivery}
                  menus={state.menus}
                  busy={busy}
                  choose={choose}
                  status={state.deliveryStatus}
                  onBrowseMeals={!isPastDelivery(delivery.date) ? browseMeals : undefined}
                />
              )}
              {presentation !== "meals" && delivery && (
                <DeliveryProgress
                  key={delivery.deliveryId}
                  delivery={delivery}
                  status={state.deliveryStatus}
                  unavailable={state.statusUnavailable}
                  loading={state.statusLoading}
                  openLink={openLink}
                />
              )}
              {delivery && isPastDelivery(delivery.date) ? (
                <p className="muted">
                  Past delivery. Menus and meal changes are available for upcoming deliveries.
                </p>
              ) : (
                presentation !== "delivery" && (
                  <section className="menu-browser" aria-labelledby="browse-menus-title">
                    <h2
                      id="browse-menus-title"
                      ref={menuHeading}
                      tabIndex={-1}
                      className={compact ? "sr-only" : undefined}
                    >
                      {compact ? "Meal results" : "Browse menus"}
                    </h2>
                    <MealFilters
                      menus={state.menus}
                      value={state.filters}
                      query={state.query}
                      onQueryChange={browser.setQuery}
                      busy={busy}
                      onChange={browser.setFilters}
                      onClear={() => {
                        setUsePreferences(false);
                        browser.clearFilters();
                      }}
                    />
                    {!!state.savedPreferences?.length && (
                      <div className="saved-preferences">
                        <label className="option">
                          <input
                            type="checkbox"
                            checked={usePreferences}
                            disabled={busy}
                            onChange={(event) => setUsePreferences(event.currentTarget.checked)}
                          />
                          Use my preferences · {state.savedPreferences.join(" · ")}
                        </label>
                        {usePreferences && (
                          <p className="muted">
                            Based on reported ingredients. Some ingredients may be missing.
                          </p>
                        )}
                      </div>
                    )}
                    {(!compact || state.filters.recommendedOnly) &&
                      state.recommendationsUnavailable && (
                        <p className="muted" role="status">
                          {state.filters.recommendedOnly
                            ? 'Recommendations are unavailable. Turn off "Recommended only" to browse all meals.'
                            : "Recommendations are unavailable. You can still browse all meals."}
                        </p>
                      )}
                    <MealCards
                      menus={state.menus}
                      view={view}
                      query={state.query}
                      busy={busy || (state.filters.recommendedOnly && state.recommendationsLoading)}
                      loading={state.mealsLoading}
                      choose={choose}
                    />
                  </section>
                )
              )}
            </>
          )}
        </div>
        <Outlet />
        {browser.review && <MealReviewDialog review={browser.review} />}
      </div>
    </MealEditorContext>
  );
}
