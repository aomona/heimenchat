import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/")({
  component: () => (
    <main>
      <h1>heimenchat</h1>
    </main>
  ),
});
