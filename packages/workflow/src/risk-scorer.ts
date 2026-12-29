export interface RiskInput {
  isPrivileged: boolean;
  isFirstUserOrOwner: boolean;
  workflowType: string;
  scheduledCutoffAt: Date | null;
  activeOAuthAndKeyCount: number;
  assignedDeviceCount: number;
  hasActiveLegalHold: boolean;
}

export interface RiskAssessment {
  score: number;
  level: "low" | "medium" | "high" | "critical";
  factors: string[];
  requiresExtraReview: boolean;
}

export function computeOffboardingRisk(input: RiskInput): RiskAssessment {
  let score = 10;
  const factors: string[] = [];

  if (input.isPrivileged) {
    score += 25;
    factors.push("Privileged administrative role or cloud infrastructure access");
  }
  if (input.isFirstUserOrOwner) {
    score += 25;
    factors.push("First-user / primary billing owner on one or more SaaS apps");
  }
  if (input.workflowType === "immediate_termination") {
    score += 20;
    factors.push("Immediate involuntary / emergency termination");
  }
  if (input.scheduledCutoffAt) {
    const hoursUntil = (input.scheduledCutoffAt.getTime() - Date.now()) / 3_600_000;
    if (hoursUntil > 0 && hoursUntil < 48) {
      score += 10;
      factors.push("Short notice departure (< 48 hours)");
    }
  }
  if (input.activeOAuthAndKeyCount > 0) {
    const pts = Math.min(20, input.activeOAuthAndKeyCount * 5);
    score += pts;
    factors.push(
      `${input.activeOAuthAndKeyCount} active OAuth grant(s), API key(s), or shadow SaaS account(s)`
    );
  }
  if (input.assignedDeviceCount > 0) {
    score += Math.min(10, input.assignedDeviceCount * 5);
    factors.push(`${input.assignedDeviceCount} corporate endpoint device(s) assigned`);
  }
  if (input.hasActiveLegalHold) {
    score += 10;
    factors.push("Subject to active Legal Hold preservation order");
  }

  const bounded = Math.min(100, score);
  const level: RiskAssessment["level"] =
    bounded >= 75
      ? "critical"
      : bounded >= 50
        ? "high"
        : bounded >= 25
          ? "medium"
          : "low";

  return {
    score: bounded,
    level,
    factors,
    requiresExtraReview: bounded >= 50,
  };
}
