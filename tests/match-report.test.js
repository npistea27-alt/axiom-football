import test from "node:test";
import assert from "node:assert/strict";

import { DATA_ORIGIN, IMPORT_HINTS, MODEL_STATUS, buildMatchReport } from "../engine/match-report.js";
import { buildStatsDataset } from "./helpers/stats-dataset.js";

function referenceAfter(dataset, days = 1) {
  return new Date(new Date(dataset.at(-1).date).getTime() + days * 86400000).toISOString();
}

function reportFor(options = {}) {
  const dataset = options.dataset || buildStatsDataset({ matches: 80, withPlayers: true });
  return {
    dataset,
    report: buildMatchReport({
      dataset,
      homeTeamId: 1,
      awayTeamId: 5,
      referenceDate: options.referenceDate || referenceAfter(dataset),
      ...options
    })
  };
}

test("el informe siempre se declara NO VALIDADO", () => {
  const { report } = reportFor();
  assert.equal(report.status, MODEL_STATUS);
  assert.equal(report.status, "NO_VALIDADO");
});

test("separa datos reales, datos de prueba y ausencia de datos", () => {
  const real = reportFor({ dataset: buildStatsDataset({ matches: 60, dataSource: "REAL" }) }).report;
  assert.equal(real.provenance.origin, DATA_ORIGIN.REAL);
  assert.match(real.provenance.label, /reales importados/);

  const synthetic = buildStatsDataset({ matches: 60, dataSource: "SYNTHETIC_TEST_FIXTURE" });
  const realMode = reportFor({ dataset: synthetic }).report;
  assert.equal(realMode.provenance.usedOrigin, DATA_ORIGIN.NONE, "el modo real no usa registros de prueba");
  assert.equal(realMode.provenance.origin, DATA_ORIGIN.TEST, "pero el conjunto sí es de prueba y se etiqueta");
  assert.equal(realMode.evaluation, null);
  assert.ok(realMode.notes.some((note) => /no están marcados como REAL/.test(note)));

  const testMode = reportFor({ dataset: synthetic, includeSynthetic: true }).report;
  assert.equal(testMode.provenance.origin, DATA_ORIGIN.TEST);
  assert.equal(testMode.mode, "TEST");
  assert.ok(testMode.notes.some((note) => /Modo de pruebas/.test(note)));

  const mixed = reportFor({
    dataset: [
      ...buildStatsDataset({ matches: 20, dataSource: "REAL" }),
      ...buildStatsDataset({ matches: 20, dataSource: "SYNTHETIC_TEST_FIXTURE", seed: 99 })
    ]
  }).report;
  assert.equal(mixed.provenance.origin, DATA_ORIGIN.MIXED, "la etiqueta describe el conjunto considerado");
  assert.equal(mixed.provenance.usedOrigin, DATA_ORIGIN.REAL, "la forma solo resume lo real");
  assert.equal(mixed.blocked, true);
  assert.ok(mixed.notes.some((note) => /Conjunto mixto/.test(note)));
  assert.ok(mixed.notes.some((note) => /no publica probabilidades/.test(note)));

  const empty = buildMatchReport({ dataset: [], homeTeamId: 1, awayTeamId: 5 });
  assert.equal(empty.provenance.origin, DATA_ORIGIN.NONE);
  assert.equal(empty.evaluation, null);
  assert.deepEqual(empty.families, []);
  assert.ok(empty.notes.some((note) => /No hay partidos/.test(note)));
});

test("resume forma, goles y rendimiento local/visitante sin inventar datos", () => {
  const dataset = buildStatsDataset({ matches: 80, withPlayers: false });
  const { report } = reportFor({ dataset });
  const home = report.teams.home;
  assert.equal(home.name, "Equipo 1");
  assert.equal(home.matches, home.wins + home.draws + home.losses);
  assert.equal(home.form.length, 5);
  assert.deepEqual(
    home.form.map((entry) => entry.outcome).every((value) => ["W", "D", "L"].includes(value)),
    true
  );
  const dates = home.form.map((entry) => new Date(entry.date).getTime());
  assert.deepEqual(dates, [...dates].sort((a, b) => b - a), "la forma va de más reciente a más antigua");
  assert.equal(home.venueSplit.home.matches + home.venueSplit.away.matches, home.matches);
  assert.ok(home.goalsFor !== null && home.goalsAgainst !== null);
});

test("las familias sin muestra se abstienen y dicen qué importar", () => {
  const dataset = buildStatsDataset({ matches: 6, withPlayers: false });
  const { report } = reportFor({ dataset });
  const result = report.families.find((family) => family.id === "RESULT");
  const players = report.families.find((family) => family.id === "PLAYERS");
  assert.ok(result.insufficient > 0, "con 6 partidos no hay muestra para 1X2");
  assert.ok(players.insufficient > 0);

  for (const family of report.families) {
    for (const market of family.missing) {
      assert.ok(market.reason.length > 10, `${market.id} sin motivo`);
      assert.equal(market.importHint, IMPORT_HINTS[family.id]);
      assert.ok(market.importHint.length > 20);
    }
  }
  assert.equal(players.available, 0, "sin estadísticas de jugador no hay mercados de jugador");
});

test("el informe no usa partidos posteriores a la fecha de referencia", () => {
  const dataset = buildStatsDataset({ matches: 80, withPlayers: false });
  const cutoff = dataset[39].date;
  const { report } = reportFor({ dataset, referenceDate: cutoff });
  assert.ok(new Date(report.teams.home.lastDate).getTime() < new Date(cutoff).getTime());
  for (const entry of [...report.teams.home.form, ...report.teams.away.form]) {
    assert.ok(new Date(entry.date).getTime() < new Date(cutoff).getTime());
  }
});

test("sin equipos seleccionados no hay evaluación y se explica", () => {
  const dataset = buildStatsDataset({ matches: 40 });
  const report = buildMatchReport({ dataset, homeTeamId: null, awayTeamId: null });
  assert.equal(report.evaluation, null);
  assert.ok(report.notes.some((note) => /Selecciona equipo local y visitante/.test(note)));
});

test("la competición filtra la evaluación pero no la forma del equipo", () => {
  const dataset = buildStatsDataset({ matches: 80, withPlayers: false });
  const filtered = reportFor({ dataset, leagueId: 39 }).report;
  const unfiltered = reportFor({ dataset }).report;
  assert.equal(filtered.leagueId, 39);
  assert.equal(filtered.teams.home.matches, unfiltered.teams.home.matches);
  assert.ok(filtered.evaluation.families.some((family) => family.id === "RESULT"));
});

test("1X2 solo se evalúa con datos reales y el informe lo explica", () => {
  const testData = reportFor({ dataset: buildStatsDataset({ matches: 60, dataSource: "SYNTHETIC_TEST_FIXTURE" }) }).report;
  assert.deepEqual(testData.families, [], "sin datos reales no hay familia que evaluar");
  assert.ok(testData.notes.some((note) => /marcados como REAL/.test(note)));

  const realData = reportFor({ dataset: buildStatsDataset({ matches: 60, dataSource: "REAL" }) }).report;
  const realResult = realData.families.find((family) => family.id === "RESULT");
  assert.ok(realResult.available > 0, "con datos reales el 1X2 debe evaluarse");
  assert.ok(!realData.notes.some((note) => /marcados como REAL/.test(note)));
});

test("cada mercado publicado trae probabilidad, cuota justa y confianza", () => {
  const { report } = reportFor();
  const markets = report.families.flatMap((family) => family.markets).filter((market) => market.available);
  assert.ok(markets.length > 20);
  for (const market of markets) {
    assert.ok(market.confidence?.level, `${market.id} sin confianza`);
    for (const selection of market.probabilities) {
      assert.ok(selection.probability > 0 && selection.probability <= 1);
      assert.ok(selection.fairOdds > 1);
    }
  }
});

function boundaryDataset() {
  const base = buildStatsDataset({ matches: 40, withPlayers: false });
  const index = base.length - 3;
  const match = (record, date, homeGoals, awayGoals) => ({
    ...record,
    date,
    season: 2026,
    fetchedAt: date,
    homeTeamId: 1,
    awayTeamId: 5,
    homeTeamName: "Equipo 1",
    awayTeamName: "Equipo 5",
    homeGoals,
    awayGoals
  });
  return {
    dataset: [
      ...base.slice(0, index),
      match(base[index], "2026-12-20T20:00:00.000Z", 2, 1),
      match(base[index + 1], "2026-12-29T20:00:00.000Z", 9, 0),
      match(base[index + 2], "2026-12-30T20:00:00.000Z", 8, 0)
    ],
    kickoff: "2026-12-29T20:00:00.000Z"
  };
}

test("un partido en la fecha de referencia no es histórico", () => {
  const { dataset, kickoff } = boundaryDataset();
  const report = buildMatchReport({ dataset, homeTeamId: 1, awayTeamId: 5, referenceDate: kickoff });

  const formDates = [...report.teams.home.form, ...report.teams.away.form].map((entry) => entry.date);
  assert.ok(formDates.includes("2026-12-20T20:00:00.000Z"), "el partido anterior sí es histórico");
  assert.ok(!formDates.includes("2026-12-29T20:00:00.000Z"), "el partido del kickoff no puede aparecer en la forma");
  assert.ok(!formDates.includes("2026-12-30T20:00:00.000Z"), "un partido posterior no puede aparecer");

  assert.ok(!report.headToHead.lastDate || new Date(report.headToHead.lastDate).getTime() < new Date(kickoff).getTime());
  assert.equal(report.teams.home.lastDate, "2026-12-20T20:00:00.000Z");
});

test("la forma y el H2H coinciden con la muestra que usan los mercados", () => {
  const { dataset, kickoff } = boundaryDataset();
  const report = buildMatchReport({ dataset, homeTeamId: 1, awayTeamId: 5, referenceDate: kickoff });

  const before = dataset.filter((record) => new Date(record.date).getTime() < new Date(kickoff).getTime());
  const expectedHome = before.filter((record) => record.homeTeamId === 1 || record.awayTeamId === 1).length;
  const expectedH2H = before.filter(
    (record) =>
      (record.homeTeamId === 1 && record.awayTeamId === 5) || (record.homeTeamId === 5 && record.awayTeamId === 1)
  ).length;

  const result = report.evaluation.families.find((family) => family.id === "RESULT");
  const market = result.markets.find((entry) => entry.id === "result_1x2");
  assert.equal(market.sample.home, expectedHome, "la muestra del 1X2 no puede incluir el partido del kickoff");
  assert.equal(report.teams.home.matches, expectedHome, "la ficha del equipo usa la misma ventana");
  assert.equal(report.headToHead.matches, expectedH2H);
});

test("el kickoff con zona horaria define la referencia y se muestra", () => {
  const { dataset } = boundaryDataset();
  const report = buildMatchReport({
    dataset,
    homeTeamId: 1,
    awayTeamId: 5,
    kickoff: "2026-12-29T20:00:00.000Z",
    timeZone: "Europe/London"
  });

  assert.equal(report.referenceDate, "2026-12-29T20:00:00.000Z");
  assert.equal(report.reference.zone, "Europe/London");
  assert.match(report.reference.zoneLabel, /Europe\/London/);
  assert.match(report.reference.zoneLabel, /20:00/);
  assert.equal(report.reference.utcLabel, "2026-12-29 20:00 UTC");
  assert.ok(!report.teams.home.form.some((entry) => entry.date === "2026-12-29T20:00:00.000Z"));
});

test("la trazabilidad informa procedencia, recuentos y manifiesto", () => {
  const { dataset, kickoff } = boundaryDataset();
  const manifests = [
    {
      id: "39:2026",
      leagueId: 39,
      season: 2026,
      status: "COMPLETE",
      fixtures: 380,
      checksum: "sha256:abc123",
      createdAt: "2026-12-01T00:00:00.000Z"
    }
  ];
  const report = buildMatchReport({ dataset, homeTeamId: 1, awayTeamId: 5, referenceDate: kickoff, leagueId: 39, manifests });
  const trace = report.traceability;

  assert.equal(trace.mode, "REAL");
  assert.match(trace.modeLabel, /no verificado/);
  assert.equal(trace.records.considered, report.traceability.records.used + trace.records.excluded);
  assert.equal(trace.records.test, 0);
  assert.equal(trace.manifest.id, "39:2026");
  assert.equal(trace.manifest.checksum, "sha256:abc123");
  assert.equal(trace.manifest.fixtures, 380);
  assert.equal(trace.manifest.status, "COMPLETE");

  const withoutManifest = buildMatchReport({ dataset, homeTeamId: 1, awayTeamId: 5, referenceDate: kickoff });
  assert.equal(withoutManifest.traceability.manifest, null);
});

test("los registros excluidos se cuentan y se explican", () => {
  const { dataset, kickoff } = boundaryDataset();
  const synthetic = buildStatsDataset({ matches: 30, dataSource: "SYNTHETIC_TEST_FIXTURE", seed: 42 }).map((record) => ({
    ...record,
    date: "2026-11-01T20:00:00.000Z"
  }));
  const report = buildMatchReport({ dataset: [...dataset, ...synthetic], homeTeamId: 1, awayTeamId: 5, referenceDate: kickoff });

  assert.equal(report.blocked, true, "real + sintético bloquea la publicación");
  assert.equal(report.traceability.records.test, 30);
  assert.equal(report.traceability.records.excluded, 30);
  assert.equal(report.traceability.records.evaluated, 0);
  assert.ok(report.notes.some((note) => /Excluye los registros sintéticos|Excluye los sintéticos/.test(note)));
});
