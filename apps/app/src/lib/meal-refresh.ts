import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { MealQueries } from "./queries.ts";

/** Always reconcile against a fresh delivery list. A write only changes that
 * delivery's status and availability, not the menu options or search results. */
export async function refreshMeals(
  client: QueryClient,
  queries: MealQueries,
  deliveryId: number | undefined,
  reason: "write" | "manual",
) {
  const afterWrite = reason === "write";
  const affected: QueryFilters = {
    predicate: ({ queryKey: [kind, id] }) =>
      !afterWrite ||
      kind === "deliveries" ||
      (id === deliveryId && (kind === "menus" || kind === "status")),
  };
  await client.cancelQueries(affected);
  await client.invalidateQueries({ ...affected, refetchType: "none" });
  const listed = await client.fetchQuery(queries.deliveries());
  const selected = listed.find((d) => d.deliveryId === deliveryId) ?? listed[0];
  if (selected && selected.deliveryId === deliveryId) {
    const active = (kinds: string[]) =>
      client.refetchQueries(
        {
          type: "active",
          predicate: ({ queryKey: [kind, id] }) =>
            id === deliveryId && kinds.includes(String(kind)),
        },
        { throwOnError: true, cancelRefetch: false },
      );
    // Optional data must not make an accepted change look like a failed write.
    void active(afterWrite ? ["menus", "status"] : ["status", "recommendations"]).catch(() => {});
    if (!afterWrite) await active(["menus", "search"]);
  }
  return selected;
}
