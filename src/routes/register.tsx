import { createFileRoute } from "@tanstack/react-router";
import { Access } from "../access";
export const Route = createFileRoute("/register")({
  component: () => <Access register />,
});
