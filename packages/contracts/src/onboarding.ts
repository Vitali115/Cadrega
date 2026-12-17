import { z } from "zod";

export interface OnboardingStatus {
  completed: boolean;
  dismissed: boolean;
  completedAt: number | null;
  shouldShow: boolean;
}

export const onboardingCommands = [
  z.object({ method: z.literal("onboarding.status") }),
  z.object({ method: z.literal("onboarding.complete"), dismissed: z.boolean().optional() }),
] as const;
