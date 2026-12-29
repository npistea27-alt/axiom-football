import test from "node:test";
import assert from "node:assert/strict";

import { FAMILY_FIELDS, validateFamily } from "../engine/family-validation.js";
import { buildStatsDataset } from "./helpers/stats-dataset.js";

test("sin datos devuelve NO_VALIDADO y cero predicciones", () => {
  const result = validateFamily({ dataset: [], family: "CORNERS" });
  assert.equal(result.status, "NO_VALIDADO");
  assert.equal(result.evaluated, 0);
  assert.ok(result.reasons.length > 0);
});

test("una familia desconocida no rompe y queda NO_VALIDADA", () => {
  const result = validateFamily({ dataset: buildStatsDataset({ matches: 10 }), family: "OFFSIDES" });
  assert.equal(result.status, "NO_VALIDADO");
  assert.match(result.reasons[0], /Familia desconocida/);
});

test("con muestra corta calcula métricas pero no valida", () => {
  const dataset = buildStatsDataset({ matches: 40 });
  const result = validateFamily({ dataset, family: "CORNERS", line: 9.5 });

  assert.ok(result.evaluated > 0);
  assert.ok(Number.isFinite(result.brier) && result.brier >= 0 && result.brier <= 1);
  assert.ok(Number.isFinite(result.logLoss) && result.logLoss > 0);
  assert.ok(Number.isFinite(result.ece) && result.ece >= 0);
  assert.equal(result.status, "NO_VALIDADO");
  assert.ok(result.reasons.some((reason) => /Predicciones insuficientes/.test(reason)));
});

test("con muestra amplia puede llegar a PENDIENTE_REVISION pero nunca a VALIDADO", () => {
  const dataset = buildStatsDataset({ matches: 220, seed: 5 });
  const result = validateFamily({ dataset, family: "CORNERS", line: 9.5 });

  assert.ok(result.evaluated >= 150, `evaluated=${result.evaluated}`);
  assert.ok(["PENDIENTE_REVISION", "NO_VALIDADO"].includes(result.status));
  assert.notEqual(result.status, "VALIDADO");
  assert.ok(result.reasons.length > 0);
});

test("cada familia usa su propio campo", () => {
  assert.equal(FAMILY_FIELDS.CORNERS.field, "corners");
  assert.equal(FAMILY_FIELDS.CARDS.field, "yellowCards");
  assert.equal(FAMILY_FIELDS.SHOTS.field, "shotsTotal");

  const dataset = buildStatsDataset({ matches: 40 });
  const corners = validateFamily({ dataset, family: "CORNERS" });
  const shots = validateFamily({ dataset, family: "SHOTS" });
  assert.notEqual(corners.line, shots.line);
  assert.ok(corners.evaluated > 0 && shots.evaluated > 0);
});

test("las líneas enteras con push no se cuentan como acierto o fallo", () => {
  const dataset = buildStatsDataset({ matches: 30 });
  const half = validateFamily({ dataset, family: "CORNERS", line: 9.5 });
  const whole = validateFamily({ dataset, family: "CORNERS", line: 9 });
  assert.ok(whole.evaluated <= half.evaluated);
});
