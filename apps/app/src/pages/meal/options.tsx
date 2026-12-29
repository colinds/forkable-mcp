import { useEditorContext } from "@/app/lib/editor-context.ts";
import { useMealEditor } from "@/app/hooks/use-meal-editor.ts";
import { useModelContext } from "@/app/hooks/use-model-context.ts";
import { MealOptions } from "@/app/components/meal/editor/options.tsx";
import { useMealApp } from "@/app/lib/app-context.ts";
import type { Detail } from "@forkable-mcp/shared/contracts/meals.ts";

export function MealEditorOptions({ meal }: { meal: Detail }) {
  const { browser, inline, view, presentation } = useEditorContext();
  const { updateContext } = useMealApp();
  const editor = useMealEditor(browser, meal);
  const { busy } = editor.state;
  const contextFailed = useModelContext(
    { ...editor.state, presentation },
    inline ? { ...view, ordered: [] } : view,
    !busy ? updateContext : undefined,
  );
  return (
    <MealOptions browser={editor}>
      {contextFailed && (
        <p className="muted" role="status">
          Chat context could not be updated. Try reopening the app.
        </p>
      )}
    </MealOptions>
  );
}
