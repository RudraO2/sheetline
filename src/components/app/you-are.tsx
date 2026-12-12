"use client";
// Sidebar line naming the demo company this browser is acting as (Lone Star Drywall or the UK persona).
import { useWorkspace } from "@/lib/client/hooks";
import { countryName } from "@/lib/domain/locale";

export function YouAre() {
  const { workspace } = useWorkspace();
  if (!workspace) return <>Subcontractor view.</>;
  const place = [workspace.address?.city, countryName(workspace.country)].filter(Boolean).join(", ");
  return (
    <>
      Subcontractor view. You are {workspace.companyName}
      {place ? `, ${place}` : ""}.
    </>
  );
}
