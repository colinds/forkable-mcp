import type { MenuView } from "@/app/lib/menu-filters.ts";
import { useEffect, useEffectEvent, useState } from "react";
import { browserContext, type UpdateContext } from "@/app/lib/model-context.ts";

export function useModelContext(
  view: Parameters<typeof browserContext>[0],
  menu: MenuView,
  update?: UpdateContext,
) {
  const [failed, setFailed] = useState(false);
  const payload = update && browserContext(view, menu);
  const snapshot = JSON.stringify(payload);
  const publish = useEffectEvent(async (signal: AbortSignal) => {
    if (!update || !payload) return;
    try {
      await update(payload, signal);
      if (!signal.aborted) setFailed(false);
    } catch {
      if (!signal.aborted) setFailed(true);
    }
  });

  useEffect(() => {
    if (!update || !snapshot) return;
    const controller = new AbortController();
    const timer = setTimeout(() => void publish(controller.signal), 100);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [snapshot, update]);
  return failed;
}
