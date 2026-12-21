import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
export const Route = createFileRoute("/onboarding")({ component: Onboarding });
function Onboarding() {
  useEffect(() => {
    sessionStorage.setItem("onboarding", "1");
    location.replace("/");
  }, []);
  return null;
}
