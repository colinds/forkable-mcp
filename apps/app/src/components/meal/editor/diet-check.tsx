import { useQuery } from "@tanstack/react-query";
import { mealRestrictionsSchema, type Detail } from "@forkable-mcp/shared/contracts/meals.ts";
import { useMealApp } from "@/app/lib/app-context.ts";
import { data, mealModifiers, modifierProblem } from "@/app/lib/tools.ts";

export function DietCheck({
  deliveryId,
  detail,
  choices,
}: {
  deliveryId: number;
  detail: Detail;
  choices: Record<string, number[]>;
}) {
  const {
    host: { callTool },
  } = useMealApp();
  const { menuId, itemId } = detail;
  const modifiers = mealModifiers(detail, choices);
  const complete = !modifierProblem(detail, choices);
  const check = useQuery({
    queryKey: ["restrictions", deliveryId, menuId, itemId, modifiers],
    enabled: complete,
    queryFn: async ({ signal }) => {
      // Changes invalidate this key immediately. Only send a settled choice.
      await new Promise((resolve) => setTimeout(resolve, 300));
      signal.throwIfAborted();
      return data(
        await callTool("get_meal_restrictions", { deliveryId, menuId, itemId, modifiers }),
        mealRestrictionsSchema,
      ).conflicts;
    },
  });
  if (!complete || check.isPending) return null;
  if (check.isError || check.data === null)
    return (
      <p className="muted" role="status">
        Dietary preferences unchecked. Forkable will check again before ordering.
      </p>
    );
  if (!check.data.length) return null;
  return (
    <p role="alert" className="notice error">
      Conflicts with your saved preferences:{" "}
      {check.data.map((name) => name.replaceAll("_", " ")).join(", ")}.
    </p>
  );
}
