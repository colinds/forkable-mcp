import type { ForkableClient } from "../net/client.ts";
import type { MenuItem, SelectionsHash } from "./types.ts";
import { ReauthRequiredError } from "../net/errors.ts";

interface Diet {
  name: string;
  level: number | null;
  label: string;
  restrictedIngredients: string[];
}

// Only the public catalog is shared. Resolve the effective member on each read.
let catalog: Diet[] | undefined;
export async function loadDiets(client: ForkableClient) {
  if (catalog) return catalog;
  try {
    const diets = await client.query<Diet[]>(
      "diets",
      undefined,
      "name level label restrictedIngredients",
    );
    if (diets?.length) catalog = diets;
    return diets ?? [];
  } catch (error) {
    if (error instanceof ReauthRequiredError) throw error;
    return [];
  }
}

export function menuPreferences(diets: Diet[], saved?: string[] | null) {
  const matching = diets.filter((d) => saved?.includes(d.name));
  const lifestyle = matching
    .filter((d) => d.level != null && d.name !== "omnivore")
    .toSorted((a, b) => a.level! - b.level!)[0];
  const avoid = matching.filter((d) => d.level === null);
  const tags = new Set(avoid.flatMap((d) => d.restrictedIngredients));
  return {
    byLevel: new Map(
      diets.flatMap((diet) => (diet.level == null ? [] : [[diet.level, diet.label] as const])),
    ),
    labels: [...(lifestyle ? [lifestyle.label] : []), ...avoid.map((d) => d.label)],
    excludes(item: Pick<MenuItem, "dietLevel" | "ingredientTags">) {
      return (
        (lifestyle?.level != null && item.dietLevel != null && item.dietLevel > lifestyle.level) ||
        !!item.ingredientTags?.some((tag) => tags.has(tag))
      );
    },
  };
}

export async function mealConflicts(
  client: ForkableClient,
  userId: number,
  menuId: number,
  itemId: number,
  selectionsHash: SelectionsHash,
) {
  try {
    const result = await client.query<{ conflicts?: string[] | null }>(
      "mealRestrictions",
      { userId, menuId, itemId, customization: JSON.stringify(selectionsHash) },
      "conflicts",
    );
    // Forkable sends { conflicts: null } for a successful check with no conflicts.
    if (result?.conflicts === null) return [];
    return Array.isArray(result?.conflicts) && result.conflicts.every((c) => typeof c === "string")
      ? result.conflicts
      : null;
  } catch (error) {
    if (error instanceof ReauthRequiredError) throw error;
    return null;
  }
}
