import type { Metadata } from "next";
import { Dashboard } from "@/components/dashboard/dashboard";

export const metadata: Metadata = { title: "Jobs" };

export default function AppHome() {
  return <Dashboard />;
}
