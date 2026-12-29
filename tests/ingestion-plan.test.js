import test from "node:test";
import assert from "node:assert/strict";

import {
  buildIngestionPlan,
  completeStep,
  nextStep,
  planKey,
  summarizeQuota
} from "../engine/ingestion-plan.js";

test("resume el presupuesto diario sin superar el limite", () => {
  const quota = summarizeQuota({ dailyLimit: 100, used: 60, requestsPerSeason: 20 });
  assert.equal(quota.remaining, 40);
  assert.equal(quota.seasonsPossible, 2);
  assert.equal(quota.percentUsed, 60);

  const exhausted = summarizeQuota({ dailyLimit: 100, used: 500, requestsPerSeason: 20 });
  assert.equal(exhausted.remaining, 0);
  assert.equal(exhausted.used, 100);
});

test("planifica por prioridad y temporada reciente primero", () => {
  const plan = buildIngestionPlan({
    leagues: [140, 39],
    seasons: [2023, 2024],
    priority: [39],
    dailyLimit: 100,
    requestsPerSeason: 20
  });

  assert.equal(plan.steps.length, 4);
  assert.equal(plan.steps[0].key, planKey(39, 2024));
  assert.equal(plan.steps[1].key, planKey(39, 2023));
  assert.equal(plan.steps[2].key, planKey(140, 2024));
  assert.equal(plan.estimatedRequests, 80);
  assert.deepEqual(plan.deferred, []);
});

test("omite temporadas ya almacenadas y difiere las que no caben", () => {
  const plan = buildIngestionPlan({
    leagues: [39],
    seasons: [2024, 2023, 2022],
    stored: ["39:2024"],
    dailyLimit: 100,
    used: 60,
    requestsPerSeason: 20
  });

  assert.equal(plan.skippedStored, 1);
  assert.equal(plan.totalTasks, 3);
  assert.equal(plan.steps.length, 2);
  assert.deepEqual(plan.deferred.map((item) => item.key), []);
  assert.equal(plan.quota.remaining, 40);
});

test("difiere con motivo cuando el presupuesto no alcanza", () => {
  const plan = buildIngestionPlan({
    leagues: [39, 140],
    seasons: [2024],
    dailyLimit: 100,
    used: 90,
    requestsPerSeason: 20
  });

  assert.equal(plan.steps.length, 0);
  assert.equal(plan.deferred.length, 2);
  assert.ok(plan.deferred.every((item) => item.reason === "PRESUPUESTO"));
});

test("completar un paso libera presupuesto y conserva el resto", () => {
  const plan = buildIngestionPlan({
    leagues: [39, 140],
    seasons: [2024],
    dailyLimit: 100,
    requestsPerSeason: 20
  });
  const step = nextStep(plan);
  assert.equal(step.key, planKey(39, 2024));

  const next = completeStep(plan, step);
  assert.equal(next.steps.length, 1);
  assert.equal(next.steps[0].key, planKey(140, 2024));
  assert.equal(next.quota.used, 20);
  assert.equal(next.skippedStored, 1);
});

test("rechaza entradas invalidas", () => {
  assert.throws(() => buildIngestionPlan({ leagues: [0], seasons: [2024] }), /leagueId invalido/);
  assert.throws(() => buildIngestionPlan({ leagues: [39], seasons: [1999] }), /season invalido/);
  assert.throws(() => summarizeQuota({ dailyLimit: 0 }), /dailyLimit invalido/);
  assert.throws(() => summarizeQuota({ dailyLimit: 100, used: -1 }), /used invalido/);
  assert.throws(() => completeStep(null, null), /Plan o paso invalido/);
});

test("un plan sin ligas es vacio y explicito", () => {
  const plan = buildIngestionPlan({ leagues: [], seasons: [2024] });
  assert.deepEqual(plan.steps, []);
  assert.equal(plan.estimatedRequests, 0);
  assert.equal(plan.totalTasks, 0);
  assert.equal(nextStep(plan), null);
});
