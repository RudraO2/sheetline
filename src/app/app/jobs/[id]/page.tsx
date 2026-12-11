import type { Metadata } from "next";
import { Suspense } from "react";
import { JobDetail } from "@/components/jobs/job-detail";
import { Skeleton } from "@/components/ui/states";

export const metadata: Metadata = { title: "Job" };

export default function JobPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-7 w-80" />
          <Skeleton className="h-24 w-full" />
        </div>
      }
    >
      <JobDetail />
    </Suspense>
  );
}
