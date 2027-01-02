import type { Server } from "node:http";

import { ROUTER_RECOMMEND_API_VERSION, ROUTER_INTAKE_RECOMMEND_V1_PATH } from "./constants.js";
import { createRouterRecommendHttpServer } from "./http-server.js";
import { isEvaluationFor, type GuestInterview } from "../cognitive-router/integrations/musicdna/guest-interview-v1.js";

function listenOnRandomPort(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "object" && address?.port) {
        resolve(address.port);
        return;
      }
      reject(new Error("Could not resolve smoke server port"));
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error?: Error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

async function expectStatus(url: string, status: number, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, init);
  if (response.status !== status) {
    const text = await response.text();
    throw new Error(`Expected ${status} for ${url}, got ${response.status}: ${text}`);
  }
  return response;
}

const validRequest = {
  problem_summary: "HTTP smoke test problem",
  terrain: {
    feedback_latency: "medium",
    reversibility: "medium",
    uncertainty: "medium",
    branching_factor: "medium",
    adversariality: "none",
    ruggedness: "medium",
    local_minima_risk: "medium",
    information_cost: "medium",
    coordination_load: "medium",
    environment_stability: "stable",
    time_horizon: "iterative",
    mode_pressure: "prune",
  },
};

async function main(): Promise<void> {
  const misconfigured = createRouterRecommendHttpServer({ allowUnauthenticated: false, bearerToken: "" });
  const misconfiguredPort = await listenOnRandomPort(misconfigured);
  const misconfiguredBase = `http://127.0.0.1:${misconfiguredPort}`;
  await expectStatus(`${misconfiguredBase}/health`, 200);
  await expectStatus(`${misconfiguredBase}/ready`, 503);
  await closeServer(misconfigured);

  const token = "smoke-token";
  const evaluatorToken = "fixture-evaluator-token";
  const server = createRouterRecommendHttpServer({ allowUnauthenticated: false, bearerToken: token,
    musicDnaEvaluatorToken: evaluatorToken });
  const port = await listenOnRandomPort(server);
  const base = `http://127.0.0.1:${port}`;

  await expectStatus(`${base}/health`, 200);
  await expectStatus(`${base}/ready`, 200);
  await expectStatus(`${base}/v1/recommend`, 401, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(validRequest),
  });

  const ok = await expectStatus(`${base}/v1/recommend`, 200, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "X-Trace-Id": "smoke-trace",
    },
    body: JSON.stringify(validRequest),
  });
  const body = await ok.json() as { api_version?: string; recommendation?: { primary_regime?: string } };
  if (body.api_version !== ROUTER_RECOMMEND_API_VERSION || !body.recommendation?.primary_regime) {
    throw new Error(`Unexpected recommendation response: ${JSON.stringify(body)}`);
  }

  const intakeUrl = `${base}${ROUTER_INTAKE_RECOMMEND_V1_PATH}`;
  const intakeRes = await expectStatus(intakeUrl, 200, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "X-Trace-Id": "smoke-intake-trace",
    },
    body: JSON.stringify({
      problem_summary:
        "Production deploy fails after packaging changes; could be dependency resolution or permission handling on the release host.",
      context: "Staging only; prod works.",
    }),
  });
  const intakeBody = await intakeRes.json() as {
    api_version?: string;
    trace_id?: string;
    ingestion?: { terrain_profile?: { mode_pressure?: string }; regime_hint?: string };
    recommendation?: { primary_regime?: string };
  };
  if (intakeBody.api_version !== ROUTER_RECOMMEND_API_VERSION) {
    throw new Error(`Unexpected intake api_version: ${JSON.stringify(intakeBody)}`);
  }
  if (intakeBody.trace_id !== "smoke-intake-trace") {
    throw new Error(`Expected trace_id echoed in body, got ${JSON.stringify(intakeBody.trace_id)}`);
  }
  if (!intakeBody.ingestion?.terrain_profile || !intakeBody.recommendation?.primary_regime) {
    throw new Error(`Unexpected intake response shape: ${JSON.stringify(intakeBody)}`);
  }

  const guest: GuestInterview = {
    version: "musicdna-guest-interview.v1", interview_id: "00000000-0000-4000-8000-000000000001",
    revision: 2, day: "2027-01-01", selector: null, accuracy: "mixed",
    rounds: [
      { pairing: "00000000-0000-4000-8000-000000000002", selected: null, other: null },
      ...[3, 4, 5, 6].map((n) => ({ pairing: "00000000-0000-4000-8000-00000000000" + n,
        selected: "00000000-0000-4000-8000-000000000010", other: "00000000-0000-4000-8000-000000000011" })),
    ],
  };
  const guestUrl = `${base}/v1/musicdna/guest-interviews/evaluate`;
  const request = (data: unknown, bearer: string) => ({ method: "POST", body: JSON.stringify(data),
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" } });
  await expectStatus(guestUrl, 401, request(guest, token));
  await expectStatus(guestUrl, 400, request({ ...guest, transcript: "fixture private text" }, evaluatorToken));
  for (const round of guest.rounds.slice(0, 2)) {
    await expectStatus(guestUrl, 400, request({ ...guest, rounds: [...guest.rounds, round] }, evaluatorToken));
  }
  const evaluation = await expectStatus(guestUrl, 200, request(guest, evaluatorToken));
  if (!isEvaluationFor(await evaluation.json(), guest)) throw new Error("Wrong Music DNA evaluation receipt");

  const baseline = "a".repeat(64);
  const batch = Array.from({ length: 42 }, (_, i) => ({
    interview_id: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`,
    day: i < 28 ? "2027-01-01" : "2027-01-02",
    rounds: guest.rounds.map(({ pairing, selected }) => ({ pairing, picked: selected !== null })),
  }));
  const candidateUrl = `${base}/v1/musicdna/guest-interviews/pairing-candidate`;
  const candidateRequest = { baseline, observations: batch };
  await expectStatus(candidateUrl, 401, request(candidateRequest, token));
  await expectStatus(candidateUrl, 400, request({ baseline, observations: [...batch, batch[0]] }, evaluatorToken));
  await expectStatus(candidateUrl, 400, request({ ...candidateRequest, baseline: "invalid" }, evaluatorToken));
  const insufficient = await expectStatus(candidateUrl, 200, request({ baseline, observations: batch.slice(0, 5) }, evaluatorToken));
  if ((await insufficient.json()).candidate !== null) throw new Error("Trained on insufficient evidence");
  const response = await expectStatus(candidateUrl, 200, request(candidateRequest, evaluatorToken));
  const result = await response.json();
  if (result.candidate?.comparison?.holdout_interviews !== 14 ||
      result.candidate?.weights?.length !== 5 ||
      result.candidate.comparison.baseline_brier <= result.candidate.comparison.candidate_brier ||
      batch.some((row) => JSON.stringify(result).includes(row.interview_id))) throw new Error("Wrong pairing candidate");
  const replay = await expectStatus(candidateUrl, 200, request({ ...candidateRequest, observations: [...batch].reverse() }, evaluatorToken));
  if (JSON.stringify(await replay.json()) !== JSON.stringify(result)) throw new Error("Unstable pairing candidate");

  await closeServer(server);
  console.log(JSON.stringify({ smoke: "router-recommend-http-v1", status: "ok" }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
