import { createFileRoute } from "@tanstack/react-router";
import { KontiaApp } from "@/components/KontiaApp";

// Every other path is handled by KONTIA's own router.
export const Route = createFileRoute("/$")({
  head: () => ({ meta: [{ title: "KONTIA" }] }),
  component: KontiaApp,
});
