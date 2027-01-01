import { GUEST_EVALUATOR_VERSION, type GuestEvaluation, type GuestInterview } from "./guest-interview-v1.js";

export function evaluateGuestInterview(interview: GuestInterview): GuestEvaluation {
  const picks = interview.rounds.filter((round) => round.selected !== null).length;
  return {
    version: GUEST_EVALUATOR_VERSION,
    interview_id: interview.interview_id,
    revision: interview.revision,
    picks,
    skips: interview.rounds.length - picks,
    feedback: interview.accuracy ?? "awaiting_feedback",
    attribution: "observational_only",
  };
}
