import { createFileRoute } from "@tanstack/react-router";
import { KontiaApp } from "@/components/KontiaApp";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "KONTIA — Gestión fiscal y contable" },
      {
        name: "description",
        content: "Plataforma de gestión fiscal, financiera y contable para México.",
      },
    ],
  }),
  component: KontiaApp,
});
