import { activeFilterCount, defaultFilters } from "./menu-filters.ts";
import { browserInputSchema, type BrowserView } from "@forkable-mcp/shared/contracts/browser.ts";
import type { z } from "zod";
import { todayLocal } from "@forkable-mcp/shared/dates.ts";
import { type ToolResult } from "./tools.ts";
export interface InitialView {
  input: z.infer<typeof browserInputSchema>;
  result: ToolResult;
}

export function initialLaunch({ input = {} }: Partial<InitialView> = {}) {
  const filters = input.filters ?? defaultFilters;
  let view: BrowserView = "browse";
  if (input.view) view = input.view;
  else if (input.query?.trim() || activeFilterCount(filters) || input.itemId != null)
    view = "meals";
  else if (input.deliveryId != null) view = "delivery";
  return { view, filters, limit: input.limit };
}

export const isPastDelivery = (date: string, today = todayLocal()) => date < today;
