import { lazy, Suspense, useEffect, useState } from "react";
import { ClientOnly } from "@tanstack/react-router";

// The migrated KONTIA app uses react-router and browser APIs, so it renders client-side only.
const App = lazy(() => import("@/kontia/App"));

function KontiaClient() {
  // Ensure react-router's createBrowserHistory sees history.state.idx before BrowserRouter
  // renders, so it doesn't call history.replaceState during render and trigger TanStack
  // Router's monkey-patched history listener inside CatchNotFound.
  const [historyReady, setHistoryReady] = useState(
    () => typeof window !== "undefined" && window.history.state?.idx != null,
  );

  useEffect(() => {
    if (window.history.state?.idx == null) {
      window.history.replaceState({ ...window.history.state, idx: 0 }, "");
    }
    setHistoryReady(true);
  }, []);

  if (!historyReady) {
    return <div className="min-h-screen" />;
  }

  return (
    <Suspense fallback={<div className="min-h-screen" />}>
      <App />
    </Suspense>
  );
}

export function KontiaApp() {
  return (
    <ClientOnly fallback={<div className="min-h-screen" />}>
      <KontiaClient />
    </ClientOnly>
  );
}
