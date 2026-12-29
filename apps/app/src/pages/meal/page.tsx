import { useState } from "react";
import { MealDraftContext } from "@/app/lib/meal-draft-context.ts";
import type { MealDraftValues } from "@/app/lib/editor-types.ts";
import { useEditorContext } from "@/app/lib/editor-context.ts";
import { MealFrame } from "@/app/components/meal/editor/frame.tsx";
import { MealDetailLayout } from "@/app/components/meal/editor/layout.tsx";
import { MealNavigation } from "@/app/components/meal/editor/navigation.tsx";
import { MealSummary } from "@/app/components/meal/editor/summary.tsx";
import { MealSummaryLoading } from "@/app/components/meal/editor/summary-loading.tsx";
import { MealOptionsLoading } from "@/app/components/meal/editor/options-loading.tsx";
import { MealEditorOptions } from "./options.tsx";

export function MealEditorPage() {
  const [draft, setDraft] = useState<MealDraftValues>();
  const { browser, inline, backLabel } = useEditorContext();
  const { detail, detailError, selectedMeal, delivery, busy, pendingAction, needsRefresh } =
    browser.state;
  if (!detail && detailError) throw detailError;
  const locked = (busy && pendingAction !== "loading") || needsRefresh;
  return (
    <MealDraftContext value={{ draft, setDraft }}>
      <MealFrame locked={locked}>
        <MealDetailLayout
          inline={inline}
          title={
            selectedMeal?.name ?? <span className="skeleton skeleton-title" aria-hidden="true" />
          }
          navigation={
            <MealNavigation
              backLabel={inline ? backLabel : undefined}
              disabled={busy && pendingAction !== "loading"}
              onBack={browser.back}
            />
          }
        >
          {selectedMeal ? (
            <MealSummary meal={selectedMeal} delivery={delivery} />
          ) : (
            <MealSummaryLoading />
          )}
          {detail ? <MealEditorOptions meal={detail} /> : <MealOptionsLoading />}
        </MealDetailLayout>
      </MealFrame>
    </MealDraftContext>
  );
}
