import type { Metadata } from "next";
import { Onboarding } from "@/components/onboarding/onboarding";

export const metadata: Metadata = { title: "Account setup" };

export default function OnboardingPage() {
  return <Onboarding />;
}
