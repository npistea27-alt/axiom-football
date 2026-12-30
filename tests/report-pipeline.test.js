import test from "node:test";
import assert from "node:assert/strict";

import { applyImport, buildImportManifests, buildImportPreview } from "../engine/manual-import.js";
import { buildMatchReport } from "../engine/match-report.js";
import { buildLeagueDataset, LEAGUE, SEASON } from "./helpers/dataset.js";

const NOW = "2026-12-29T10:00:00.000Z";

function withStats(records) {
  return records.map((record, index) => ({
    ...record,
    stats: {
      home: { corners: 5 + (index % 3), yellowCards: 2, redCards: 0, shots: 12, shotsOnTarget: 4, fouls: 11, offsides: 2 },
      away: { corners: 4 + (index % 4), yellowCards: 3, redCards: 0, shots: 9, shotsOnTarget: 3, fouls: 13, offsides: 1 }
    }
  }));
}

async function importAll(records, existing = []) {
  const preview = await buildImportPreview({
    content: JSON.stringify(records),
    importedAt: NOW,
    existingRecords: existing
  });
  assert.equal(preview.ok, true, preview.blockers.join(" "));
  return preview;
}

test("el informe publica mercados con datos importados y declara la procedencia", async () => {
  const { records, referenceDate } = buildLeagueDataset({ rounds: 6, dataSource: "REAL" });
  const preview = await importAll(withStats(records));
  const { records: dataset } = applyImport(preview, []);

  const report = buildMatchReport({
    dataset,
    homeTeamId: 1,
    awayTeamId: 2,
    kickoff: referenceDate,
    leagueId: LEAGUE
  });

  assert.equal(report.provenance.origin, "REAL");
  assert.equal(report.traceability.records.used, dataset.length);
  assert.equal(report.traceability.records.test, 0);
  assert.equal(report.traceability.records.excluded, 0);

  const published = report.families.flatMap((family) => family.markets).filter((market) => market.available);
  assert.ok(published.length > 0, "con datos suficientes debe publicar mercados");

  const oneXTwo = report.families[0].markets.find((market) => market.id === "result_1x2");
  const total = oneXTwo.probabilities.reduce((sum, selection) => sum + selection.probability, 0);
  assert.ok(Math.abs(total - 1) < 0.02, `1X2 debe sumar ~1, sumó ${total}`);
});

test("reimportar el mismo archivo no duplica y se marca como noop", async () => {
  const { records } = buildLeagueDataset({ rounds: 3, dataSource: "REAL" });
  const first = await importAll(records);
  const { records: stored } = applyImport(first, []);

  const again = await importAll(records, stored);
  assert.equal(again.noop, true, "un archivo ya guardado no debe parecer una importación nueva");
  assert.equal(again.summary.accepted, 0);
  assert.equal(again.summary.duplicates, records.length);

  const { records: merged, added } = applyImport(again, stored);
  assert.equal(added, 0);
  assert.equal(merged.length, stored.length);
});

test("una exportación de API-Football entra como REAL y alimenta el informe", async () => {
  const { referenceDate } = buildLeagueDataset({ rounds: 1 });
  const payload = {
    response: Array.from({ length: 12 }, (_, index) => ({
      fixture: {
        id: 7000 + index,
        date: new Date(Date.UTC(2024, 5, 1 + index)).toISOString(),
        status: { short: "FT" }
      },
      league: { id: 39, season: 2024 },
      teams: {
        home: { id: (index % 4) + 1, name: `Equipo ${(index % 4) + 1}` },
        away: { id: ((index + 1) % 4) + 1, name: `Equipo ${((index + 1) % 4) + 1}` }
      },
      goals: { home: index % 3, away: (index + 1) % 2 }
    }))
  };

  const preview = await buildImportPreview({
    content: JSON.stringify(payload),
    format: "API_FOOTBALL",
    importedAt: NOW
  });
  assert.equal(preview.ok, true, preview.blockers.join(" "));
  assert.equal(preview.summary.sources.real, preview.summary.accepted);
  assert.equal(preview.summary.sources.synthetic, 0);

  const { records } = applyImport(preview, []);
  assert.ok(records.every((record) => record.dataSource === "REAL"));

  const manifests = await buildImportManifests(records, { now: NOW });
  assert.ok(manifests.length > 0);

  const report = buildMatchReport({
    dataset: records,
    homeTeamId: 1,
    awayTeamId: 2,
    kickoff: referenceDate,
    leagueId: LEAGUE,
    season: SEASON,
    manifests
  });
  assert.equal(report.provenance.origin, "REAL");
  assert.ok(report.traceability.manifest, "el informe debe citar el manifiesto de procedencia");
});
