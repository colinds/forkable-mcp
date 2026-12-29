import { useEffect, useEffectEvent, useRef } from "react";

export function useOnReturn(ready: boolean, onReturn: () => void): void {
  const deferred = useRef(false);
  const notify = useEffectEvent(() => {
    deferred.current = !ready;
    if (ready) onReturn();
  });
  useEffect(() => {
    if (ready && deferred.current) notify();
  }, [ready]);

  useEffect(() => {
    let away = false;
    const leave = () => {
      away = true;
    };
    const enter = () => {
      if (document.visibilityState === "hidden" || !away) return;
      away = false;
      notify();
    };
    const visibility = () => (document.visibilityState === "hidden" ? leave() : enter());

    window.addEventListener("blur", leave);
    window.addEventListener("focus", enter);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", enter);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
}
