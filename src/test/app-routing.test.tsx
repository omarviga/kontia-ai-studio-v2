import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId, RouterProvider } from "@tanstack/react-router";
import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { getRouter } from "@/router";
import { routeTree } from "@/routeTree.gen";

// Match routes without running loaders or rendering: loaders may need a server or
// network the test run lacks, and jsdom never loads the stylesheets React waits on.
describe("App routing", () => {
  it("matches a page for / instead of falling back to not found", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/");

    expect(matches.at(-1)?.routeId).not.toBe(rootRouteId);
  });

  it("mounts KontiaApp without setState-in-render errors between CatchNotFound and BrowserRouter", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      window.history.replaceState(null, "", "/");
      const router = getRouter();
      await router.load();

      render(<RouterProvider router={router} />);

      await waitFor(
        () => {
          expect(document.body.textContent).toContain("Iniciar sesión");
        },
        { timeout: 30000 },
      );

      const renderErrors = errorSpy.mock.calls
        .map((args) => args.map(String).join(" "))
        .filter((msg) => msg.includes("while rendering a different component"));
      expect(renderErrors).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
