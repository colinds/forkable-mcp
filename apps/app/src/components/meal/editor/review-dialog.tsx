import { Button } from "@/app/components/button.tsx";
import { Dialog } from "@/app/components/dialog.tsx";
import type { MealReview } from "@/app/hooks/use-meal-write.ts";

export function MealReviewDialog({ review }: { review: MealReview }) {
  const cancel = () => review.decide(false);
  return (
    <Dialog
      className="confirmation-dialog"
      label="Review meal"
      labelledBy="review-meal-title"
      busy={false}
      onClose={cancel}
    >
      <h2 id="review-meal-title" tabIndex={-1}>
        Review meal
      </h2>
      <p>{review.summary}</p>
      {[...new Set(review.warnings)].map((warning) => (
        <p key={warning} className="notice">
          {warning}
        </p>
      ))}
      <div className="confirmation-actions">
        <Button onClick={cancel}>Cancel</Button>
        <Button primary onClick={() => review.decide(true)}>
          Confirm change
        </Button>
      </div>
    </Dialog>
  );
}
