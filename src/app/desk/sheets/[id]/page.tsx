import type { Metadata } from "next";
import { Suspense } from "react";
import { TakeoffWorkspace, WorkspaceSkeleton } from "@/components/desk/workspace";

export const metadata: Metadata = { title: "Takeoff" };

export default function DeskSheetPage() {
  return (
    <Suspense fallback={<WorkspaceSkeleton />}>
      <TakeoffWorkspace />
    </Suspense>
  );
}
