import { useState } from "react";
import { useViewState } from "@modelcontextprotocol/ext-apps/react";
import { z } from "zod";
import {
  menuFiltersSchema,
  type MenuFilters,
} from "@forkable-mcp/shared/contracts/menu-filters.ts";
import { useMealApp } from "@/app/lib/app-context.ts";
import { defaultFilters } from "@/app/lib/menu-filters.ts";

// v1 included the selected delivery and search. Never restore them from the host.
const savedFilters = menuFiltersSchema.pick({ sort: true, maxPrice: true, recommendedOnly: true });
const viewStateSchema = savedFilters.extend({ version: z.literal(2) });
const emptyPreferences = viewStateSchema.parse({ version: 2 });
const emptySearch = { query: "", serverSearch: false };

export function useBrowseState(firstDeliveryId?: number) {
  const { app, initial } = useMealApp();
  const input = initial?.input;
  const host = app.getHostCapabilities()?.viewState ? app : null;
  const [saved, save] = useViewState(host, emptyPreferences);
  const [deliveryId, setDeliveryId] = useState(input?.deliveryId ?? firstDeliveryId);
  const [search, setSearch] = useState({
    query: input?.query ?? "",
    serverSearch: !!input?.query?.trim(),
  });
  const [usePreferences, setUsePreferences] = useState(true);
  const [filters, setLocalFilters] = useState<MenuFilters>(() => {
    if (input?.filters) return input.filters;
    const restored = viewStateSchema.safeParse(saved).data;
    return restored ? menuFiltersSchema.parse(restored) : defaultFilters;
  });

  function setFilters(changes: Partial<MenuFilters>) {
    setLocalFilters((previous) => ({ ...previous, ...changes }));
    if (host && Object.keys(changes).some((key) => Object.hasOwn(savedFilters.shape, key))) {
      save((previous) => {
        const preferences = viewStateSchema.safeParse(previous).data ?? emptyPreferences;
        return viewStateSchema.parse({ ...preferences, ...changes });
      });
    }
  }

  function resetFilters() {
    setSearch(emptySearch);
    setLocalFilters(defaultFilters);
  }

  function changeDay(id?: number) {
    setDeliveryId(id);
    if (id === deliveryId) return;
    setSearch(emptySearch);
    setLocalFilters(host ? { ...defaultFilters, ...savedFilters.parse(filters) } : defaultFilters);
  }

  return {
    state: { deliveryId, ...search, filters, usePreferences },
    changeDay,
    resetFilters,
    setFilters,
    setUsePreferences,
    setQuery: (query: string, serverSearch = false) => setSearch({ query, serverSearch }),
    clearFilters: () => {
      resetFilters();
      if (host) save(emptyPreferences);
    },
  };
}
