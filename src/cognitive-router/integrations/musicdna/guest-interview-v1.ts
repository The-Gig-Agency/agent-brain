export const GUEST_INTERVIEW_VERSION = "musicdna-guest-interview.v1";
export const GUEST_EVALUATOR_VERSION = "musicdna-guest-evaluator.v1";

export type GuestRound = {
  pairing: string;
  selected: string | null;
  other: string | null;
};

export type GuestInterview = {
  version: typeof GUEST_INTERVIEW_VERSION;
  interview_id: string;
  revision: 1 | 2;
  day: string;
  selector: string | null;
  rounds: GuestRound[];
  accuracy: "accurate" | "mixed" | "not_accurate" | null;
};

export type GuestEvaluation = {
  version: typeof GUEST_EVALUATOR_VERSION;
  interview_id: string;
  revision: GuestInterview["revision"];
  picks: number;
  skips: number;
  feedback: "awaiting_feedback" | Exclude<GuestInterview["accuracy"], null>;
  attribution: "observational_only";
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isGuestInterviewId = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value);

function object(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function round(value: unknown): value is GuestRound {
  return object(value, ["pairing", "selected", "other"]) && isGuestInterviewId(value.pairing) &&
    ((value.selected === null && value.other === null) ||
      (isGuestInterviewId(value.selected) && isGuestInterviewId(value.other) && value.selected !== value.other));
}

export function isGuestInterview(value: unknown): value is GuestInterview {
  if (!object(value, ["version", "interview_id", "revision", "day", "selector", "rounds", "accuracy"]) ||
    value.version !== GUEST_INTERVIEW_VERSION || !isGuestInterviewId(value.interview_id) ||
    typeof value.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.day) ||
    !Number.isFinite(Date.parse(value.day)) || new Date(value.day).toISOString().slice(0, 10) !== value.day ||
    (value.selector !== null && (typeof value.selector !== "string" || !/^[0-9a-f]{64}$/.test(value.selector))) ||
    !Array.isArray(value.rounds) || value.rounds.length > 32 || !value.rounds.every(round) ||
    new Set(value.rounds.map((entry) => entry.pairing)).size !== value.rounds.length ||
    value.rounds.filter((entry) => entry.selected !== null).length < 4) return false;
  return (value.revision === 1 && value.accuracy === null) || (value.revision === 2 &&
    (value.accuracy === "accurate" || value.accuracy === "mixed" || value.accuracy === "not_accurate"));
}

export function isEvaluationFor(value: unknown, interview: GuestInterview): value is GuestEvaluation {
  const picks = interview.rounds.filter((entry) => entry.selected !== null).length;
  return object(value, ["version", "interview_id", "revision", "picks", "skips", "feedback", "attribution"]) &&
    value.version === GUEST_EVALUATOR_VERSION && value.interview_id === interview.interview_id &&
    value.revision === interview.revision && value.picks === picks && value.skips === interview.rounds.length - picks &&
    value.feedback === (interview.accuracy ?? "awaiting_feedback") && value.attribution === "observational_only";
}
