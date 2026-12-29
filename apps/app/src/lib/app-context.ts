import { createContext, useContext } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { App, McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";
import type { WriteDraft } from "./chat-draft.ts";
import type { InitialView } from "./initial-view.ts";
import type { MealQueries } from "./queries.ts";
import type { UpdateContext } from "./model-context.ts";
import type { OpenLink, CallTool } from "./tools.ts";

export interface MealAppProps {
  app: App;
  host: { callTool: CallTool; createDraft?: WriteDraft };
  initial?: InitialView;
  displayMode?: McpUiDisplayMode;
  expand?: () => Promise<void>;
  updateContext?: UpdateContext;
  openLink?: OpenLink;
}
export const MealAppContext = createContext<
  (MealAppProps & { queryClient: QueryClient; queries: MealQueries }) | undefined
>(undefined);
export function useMealApp() {
  const context = useContext(MealAppContext);
  if (!context) throw new Error("Meal browser must be inside MealApp.");
  return context;
}
