import { createHash } from "node:crypto";
import { isGuestInterviewId } from "./guest-interview-v1.js";

export const PAIRING_CANDIDATE_VERSION = "musicdna-pairing-candidate.v1";
const MAX_OBSERVATIONS = 256;
const MIN_TRAIN_INTERVIEWS = 20;
const MIN_HOLDOUT_INTERVIEWS = 10;
const MIN_TRAIN_PAIRINGS = 5;
const MIN_HOLDOUT_PAIRINGS = 3;
const MIN_BRIER_GAIN = 0.005;
const MAX_WEIGHTS = 12;
const selectorPattern = /^[0-9a-f]{64}$/;

type PairingObservation = {
  interview_id: string;
  day: string;
  rounds: { pairing: string; picked: boolean }[];
};

type PairCounts = { attempts: number; picks: number };
type Weight = { pairing: string; multiplier_bps: number };
type Candidate = {
  version: typeof PAIRING_CANDIDATE_VERSION;
  baseline: string;
  id: string;
  weights: Weight[];
  comparison: {
    training_interviews: number;
    holdout_interviews: number;
    holdout_rounds: number;
    baseline_brier: number;
    candidate_brier: number;
  };
};

export type PairingCandidateRequest = {
  baseline: string;
  observations: PairingObservation[];
};

function isPairingObservation(value: unknown): value is PairingObservation {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3) return false;
  const { interview_id, day, rounds } = value as Partial<PairingObservation>;
  if (!isGuestInterviewId(interview_id) || typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day ||
      !Array.isArray(rounds) || rounds.length < 4 || rounds.length > 32 ||
      !rounds.every((round) => !!round && typeof round === "object" && !Array.isArray(round) &&
        Object.keys(round).length === 2 && isGuestInterviewId(round.pairing) && typeof round.picked === "boolean")) return false;
  return new Set(rounds.map((round) => round.pairing)).size === rounds.length &&
    rounds.filter((round) => round.picked).length >= 4;
}

export function isPairingCandidateRequest(value: unknown): value is PairingCandidateRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { baseline, observations } = value as Partial<PairingCandidateRequest>;
  return Object.keys(value).length === 2 && typeof baseline === "string" &&
    selectorPattern.test(baseline) && Array.isArray(observations) &&
    observations.length <= MAX_OBSERVATIONS && observations.every(isPairingObservation) &&
    new Set(observations.map((row) => row.interview_id)).size === observations.length;
}

function tally(interviews: PairingObservation[]) {
  const counts = new Map<string, PairCounts>();
  let picks = 0;
  let attempts = 0;
  for (const { rounds } of interviews) {
    for (const round of rounds) {
      const pair = counts.get(round.pairing) ?? { attempts: 0, picks: 0 };
      const picked = Number(round.picked);
      pair.attempts++;
      pair.picks += picked;
      counts.set(round.pairing, pair);
      picks += picked;
      attempts++;
    }
  }
  return { counts, attempts, picks };
}

function predictionLoss(probability: number, { attempts, picks }: PairCounts): number {
  return picks * (1 - probability) ** 2 + (attempts - picks) * probability ** 2;
}

/**
 * Fits a smoothed pick probability using only earlier interviews. The later
 * holdout measures prediction of recorded choices, not the causal lift of a
 * different selector. Music DNA measures that separately with randomized arms.
 */
export function proposePairingCandidate({ baseline, observations }: PairingCandidateRequest): Candidate | null {
  const byDay = [...observations].sort((a, b) =>
    a.day.localeCompare(b.day) || a.interview_id.localeCompare(b.interview_id));
  const cutoff = byDay[Math.floor(byDay.length * 2 / 3)]?.day;
  if (!cutoff) return null;
  const training = byDay.filter((row) => row.day < cutoff);
  const holdout = byDay.filter((row) => row.day >= cutoff);
  if (training.length < MIN_TRAIN_INTERVIEWS || holdout.length < MIN_HOLDOUT_INTERVIEWS) return null;
  const train = tally(training);
  const test = tally(holdout);
  const base = (train.picks + 1) / (train.attempts + 2);
  // Rank from training data only. Holdout counts may screen support, but
  // outcome values never determine weights or the order of chosen matchups.
  const ranked = [...train.counts]
    .filter(([pairing, count]) => count.attempts >= MIN_TRAIN_PAIRINGS &&
      (test.counts.get(pairing)?.attempts ?? 0) >= MIN_HOLDOUT_PAIRINGS)
    .map(([pairing, count]) => ({
      pairing,
      shift: (count.picks + 8 * base) / (count.attempts + 8) - base,
    }))
    .filter(({ shift }) => Math.abs(shift) >= 0.05)
    .sort((a, b) => Math.abs(b.shift) - Math.abs(a.shift) || a.pairing.localeCompare(b.pairing))
    .slice(0, MAX_WEIGHTS);

  if (!ranked.some(({ shift }) => shift > 0)) return null;
  const shifts = new Map(ranked.map(({ pairing, shift }) => [pairing, shift]));
  let baselineLoss = 0;
  let candidateLoss = 0;
  for (const [pairing, count] of test.counts) {
    baselineLoss += predictionLoss(base, count);
    candidateLoss += predictionLoss(base + (shifts.get(pairing) ?? 0), count);
  }
  const baselineBrier = baselineLoss / test.attempts;
  const candidateBrier = candidateLoss / test.attempts;
  if (baselineBrier - candidateBrier < MIN_BRIER_GAIN) return null;

  const weights = ranked.map(({ pairing, shift }) => ({
    pairing,
    multiplier_bps: 10000 + Math.round(Math.max(-0.15, Math.min(0.15, shift)) * 10000),
  })).sort((a, b) => a.pairing.localeCompare(b.pairing));
  const id = createHash("sha256").update(JSON.stringify([PAIRING_CANDIDATE_VERSION, baseline, weights])).digest("hex");
  return {
    version: PAIRING_CANDIDATE_VERSION,
    baseline,
    id,
    weights,
    comparison: {
      training_interviews: training.length,
      holdout_interviews: holdout.length,
      holdout_rounds: test.attempts,
      baseline_brier: baselineBrier,
      candidate_brier: candidateBrier,
    },
  };
}
