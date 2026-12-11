import { redirect } from "next/navigation";

// The jobs list lives on the dashboard.
export default function JobsIndex() {
  redirect("/app");
}
