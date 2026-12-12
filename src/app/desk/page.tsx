import type { Metadata } from "next";
import { DeskQueue } from "@/components/desk/queue";

export const metadata: Metadata = { title: { absolute: "Review queue · Estimator desk · Sheetline" } };

export default function DeskPage() {
  return (
    <div className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 md:px-8 md:py-8">
      <DeskQueue />
    </div>
  );
}
