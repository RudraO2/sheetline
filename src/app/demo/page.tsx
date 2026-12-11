import type { Metadata } from "next";
import { WorkspaceGate } from "@/components/app/workspace-gate";
import { DemoConsole } from "@/components/demo/console";

export const metadata: Metadata = { title: { absolute: "Demo console · Sheetline" } };

export default function DemoPage() {
  return (
    <WorkspaceGate>
      <DemoConsole />
    </WorkspaceGate>
  );
}
