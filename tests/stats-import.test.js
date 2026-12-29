import test from "node:test";
import assert from "node:assert/strict";

import {
  applyStatsImport,
  buildImportPreview,
  buildStatsPreview,
  csvToStats,
  normalizeStatsPayload
} from "../engine/manual-import.js";

const NOW = "2026-12-29T10:00:00.000Z";

const baseRecords = [
  {
    fixtureId: 1,
    leagueId: 39,
    season: 2024,
    date: "2024-09-01T18:00:00.000Z",
    homeTeamId: 10,
    awayTeamId: 20,
    homeGoals: 2,
    awayGoals: 1,
    status: "FT",
    dataSource: "REAL",
    fetchedAt: "2026-01-01T00:00:00.000Z"
  },
  {
    fixtureId: 2,
    leagueId: 39,
    season: 2024,
    date: "2024-09-08T18:00:00.000Z",
    homeTeamId: 30,
    awayTeamId: 40,
    homeGoals: 0,
    awayGoals: 0,
    status: "FT",
    dataSource: "REAL",
    fetchedAt: "2026-01-01T00:00:00.000Z"
  }
];

test("importa un CSV de estadísticas y las adjunta por fixtureId", async () => {
  const csv = "fixtureId,cornersHome,cornersAway,yellowHome,yellowAway,shotsHome,shotsAway\n1,7,3,1,4,14,9\n2,5,6,2,2,10,11\n";
  const preview = await buildStatsPreview({ content: csv, existingRecords: baseRecords, importedAt: NOW });

  assert.equal(preview.ok, true);
  assert.equal(preview.applicable.length, 2);
  assert.equal(preview.coverage.complete, 2);

  const updated = applyStatsImport(preview, baseRecords);
  assert.equal(updated[0].stats.home.corners, 7);
  assert.equal(updated[1].stats.away.corners, 6);
  assert.equal(updated[0].stats.home.yellowCards, 1);
  assert.equal(baseRecords[0].stats, undefined, "no muta la lista original");
});

test("un fixtureId desconocido se reporta y no se inventa el partido", async () => {
  const csv = "fixtureId,cornersHome,cornersAway\n99,5,4\n1,7,3\n";
  const preview = await buildStatsPreview({ content: csv, existingRecords: baseRecords, importedAt: NOW });

  assert.deepEqual(preview.unmatched, [99]);
  assert.equal(preview.applicable.length, 1);
  assert.equal(applyStatsImport(preview, baseRecords).length, baseRecords.length);
});

test("no sobrescribe estadísticas distintas: reporta conflicto", async () => {
  const first = await buildStatsPreview({
    content: "fixtureId,cornersHome,cornersAway\n1,7,3\n",
    existingRecords: baseRecords,
    importedAt: NOW
  });
  const enriched = applyStatsImport(first, baseRecords);

  const conflict = await buildStatsPreview({
    content: "fixtureId,cornersHome,cornersAway\n1,9,1\n",
    existingRecords: enriched,
    importedAt: NOW
  });
  assert.deepEqual(conflict.conflicts, [1]);
  assert.equal(conflict.ok, false);
  assert.match(conflict.blockers.join(" "), /Ninguna estadística aplicable/);

  const identical = await buildStatsPreview({
    content: "fixtureId,cornersHome,cornersAway\n1,7,3\n",
    existingRecords: enriched,
    importedAt: NOW
  });
  assert.deepEqual(identical.duplicates, [1]);
});

test("aplica un JSON canónico de estadísticas con mitades", async () => {
  const payload = {
    stats: [
      {
        fixtureId: 2,
        home: { corners: 5, yellowCards: 2 },
        away: { corners: 6, yellowCards: 3 },
        halves: { first: { home: { corners: 2 }, away: { corners: 3 } } }
      }
    ]
  };
  const preview = await buildStatsPreview({ content: JSON.stringify(payload), existingRecords: baseRecords, importedAt: NOW });

  assert.equal(preview.ok, true);
  const updated = applyStatsImport(preview, baseRecords);
  assert.equal(updated[1].stats.halves.first.away.corners, 3);
});

test("aplica el array de estadísticas de API con los ids de equipo", async () => {
  const payload = {
    stats: [
      {
        fixtureId: 1,
        homeTeamId: 10,
        awayTeamId: 20,
        statistics: [
          { team: { id: 10 }, statistics: [{ type: "Corner Kicks", value: 8 }] },
          { team: { id: 20 }, statistics: [{ type: "Corner Kicks", value: 2 }] }
        ]
      }
    ]
  };
  const preview = await buildStatsPreview({ content: JSON.stringify(payload), existingRecords: baseRecords, importedAt: NOW });

  assert.equal(preview.ok, true);
  assert.equal(applyStatsImport(preview, baseRecords)[0].stats.home.corners, 8);
});

test("un CSV sin fixtureId o sin columnas de estadísticas se rechaza", () => {
  assert.match(csvToStats("cornersHome,cornersAway\n5,4\n").errors[0], /fixtureId/);
  assert.match(csvToStats("fixtureId\n1\n").errors[0], /columna de estadísticas/);
});

test("normalizeStatsPayload rechaza formas desconocidas", () => {
  assert.throws(() => normalizeStatsPayload({ foo: 1 }), /Formato no reconocido/);
});

test("una vista previa bloqueada no se puede aplicar", async () => {
  const preview = await buildStatsPreview({
    content: "fixtureId,cornersHome,cornersAway\n99,1,1\n",
    existingRecords: baseRecords,
    importedAt: NOW
  });
  assert.equal(preview.ok, false);
  assert.throws(() => applyStatsImport(preview, baseRecords), /bloqueada/);
});

test("las estadísticas importadas participan en el checksum del registro", async () => {
  const preview = await buildImportPreview({
    content: JSON.stringify([
      {
        ...baseRecords[0],
        stats: { home: { corners: 6, yellowCards: 1 }, away: { corners: 4, yellowCards: 2 } }
      }
    ]),
    importedAt: NOW
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.accepted[0].stats.home.corners, 6);
  assert.ok(preview.accepted[0].players.length === 0);
});
