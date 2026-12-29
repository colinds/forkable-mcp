import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { Delivery, Detail } from "@forkable-mcp/shared/contracts/meals.ts";
import type { WriteResult } from "@forkable-mcp/shared/contracts/writes.ts";
import { selectedMealTotal } from "@forkable-mcp/shared/meal-options.ts";
import { useMealApp } from "@/app/lib/app-context.ts";
import { Confirmation, selectionArgs, writeResult, type MealWrite } from "@/app/lib/tools.ts";
import type { MealDraftValues } from "@/app/lib/editor-types.ts";

type MealSubmission =
  | { kind: "set"; delivery: Delivery; detail: Detail; draft: MealDraftValues }
  | { kind: "remove"; deliveryId: number; pieceId: string | number };

export interface MealReview {
  summary: string;
  warnings: string[];
  decide: (accepted: boolean) => void;
}

function requestFor(submission: MealSubmission): MealWrite {
  if (submission.kind === "remove") {
    const { deliveryId, pieceId } = submission;
    return { tool: "remove_meal", args: { deliveryId, pieceId } };
  }
  const { delivery, detail, draft } = submission;
  return {
    tool: "set_meal",
    args: selectionArgs(delivery, detail, draft.source, draft.choices, draft.instructions),
  };
}

// Raw tool text can contain a newly issued confirmation token.
function failure(result: WriteResult | undefined, sent: boolean) {
  if (result?.mode === "preview")
    return {
      notice: result.confirmationError?.message ?? "Please review the meal again.",
      problem: true,
      needsRefresh: false,
    };
  const needsRefresh = sent && (!result || result.mode === "outcome_unknown");
  let notice = "Unable to update this meal. Check your selection and try again.";
  if (needsRefresh) notice = "Outcome unknown. Refresh the delivery before trying again.";
  else if (result?.mode === "blocked")
    notice = result.blockers?.map((b) => b.message).join(" ") || "The selected meal is blocked.";
  else if (result?.mode === "rejected") notice = result.message || "Forkable rejected the change.";
  return { notice, problem: true, needsRefresh };
}

export function useMealWrite(refreshBrowser: () => Promise<void>, returnToBrowser: () => void) {
  const {
    host: { callTool },
  } = useMealApp();
  const [review, setReview] = useState<MealReview>();
  const writeMutation = useMutation({
    mutationFn: async (submission: MealSubmission) => {
      const confirmation = new Confirmation();
      const preview = await confirmation.preview(callTool, requestFor(submission));
      if (!confirmation.pending || preview?.mode !== "preview") return failure(preview, false);

      const warnings = preview.warnings?.map((w) => w.message) ?? [];
      if (submission.kind === "set") {
        const price = selectedMealTotal(submission.detail, submission.draft.choices);
        const shown = price == null ? null : Math.round(price * 100);
        if (preview.totalCents !== shown)
          warnings.unshift("The total differs from the price shown in the editor.");
      }
      if (warnings.length) {
        const accepted = await new Promise<boolean>((decide) =>
          setReview({ summary: preview.summary, warnings, decide }),
        );
        setReview(undefined);
        if (!accepted) return { notice: "Change cancelled.", problem: false, needsRefresh: false };
      }

      let sent = false;
      try {
        const result = await confirmation.confirm((name, input) => {
          sent = true;
          return callTool(name, input);
        });
        const outcome = writeResult(result);
        if (outcome?.mode !== "executed") return failure(outcome, true);
      } catch (error) {
        if (!sent) throw error;
        return failure(undefined, true);
      }
      try {
        await refreshBrowser();
        return {
          notice:
            submission.kind === "remove"
              ? "Skip requested. Delivery refreshed."
              : "Change sent. Delivery refreshed.",
          problem: false,
          needsRefresh: false,
        };
      } catch {
        returnToBrowser();
        return {
          notice:
            "Change sent, but delivery refresh failed. Refresh to check its current state; do not submit again.",
          problem: true,
          needsRefresh: true,
        };
      }
    },
  });
  return { writeMutation, review };
}
