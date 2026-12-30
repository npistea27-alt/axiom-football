import test from "node:test";
import assert from "node:assert/strict";

import {
  IMPORT_FORMATS,
  applyImport,
  buildImportManifests,
  buildImportPreview,
  csvToRecords,
  detectFormat,
  summarizeProvenance,
  toCanonicalRecord
} from "../engine/manual-import.js";
import { makeRealMatch, makeMatch } from "./helpers/dataset.js";

function apiFixture(id, { season = 2024, status = "FT", home = 10, away = 20, hg = 1, ag = 0, date = `2024-09-${String(id).padStart(2, "0")}T18:00:00+00:00` } = {}) {
  return {
    fixture: { id, date, status: { short: status } },
    league: { id: 39, season },
    teams: { home: { id: home, name: `H${home}` }, away: { id: away, name: `A${away}` } },
    goals: { home: hg, away: ag }
  };
}

const NOW = "2026-12-29T10:00:00.000Z";

test("importa una exportación de API-Football con procedencia declarada", async () => {
  const payload = { response: [apiFixture(1), apiFixture(2, { status: "NS" }), apiFixture(3, { hg: 2, ag: 2 })] };
  const preview = await buildImportPreview({ content: JSON.stringify(payload), fileName: "api.json", importedAt: NOW });

  assert.equal(preview.format, IMPORT_FORMATS.API_FOOTBALL);
  assert.equal(preview.ok, true);
  assert.equal(preview.summary.accepted, 2, "el partido NS se rechaza");
  assert.equal(preview.summary.rejected, 1);
  assert.equal(preview.accepted[0].homeTeamName, "H10");
  assert.equal(preview.accepted[0].dataSource, "REAL");
  assert.equal(preview.accepted[0].provenance.verification, "UNVERIFIED");
  assert.equal(preview.accepted[0].provenance.fileName, "api.json");
  assert.match(preview.checksum, /^sha256:/);
});

test("importa registros canónicos en array y en { records }", async () => {
  const record = makeRealMatch({ id: 501, date: "2024-09-01T18:00:00.000Z", homeTeamId: 10, awayTeamId: 20, homeGoals: 1, awayGoals: 0 });
  const asArray = await buildImportPreview({ content: JSON.stringify([record]), importedAt: NOW });
  const asObject = await buildImportPreview({ content: JSON.stringify({ records: [record] }), importedAt: NOW });

  assert.equal(asArray.summary.accepted, 1);
  assert.equal(asObject.summary.accepted, 1);
  assert.equal(asArray.format, IMPORT_FORMATS.CANONICAL);
});

test("CSV con cabeceras en español y separador punto y coma", async () => {
  const csv = [
    "Partido;Liga;Temporada;Fecha;Local;Visitante;Goles local;Goles visitante;Estado",
    "101;39;2024;2024-09-01;10;20;2;1;FT",
    "102;39;2024;2024-09-08;30;40;0;0;FT"
  ].join("\n");

  const preview = await buildImportPreview({ content: csv, fileName: "liga.csv", importedAt: NOW });

  assert.equal(preview.format, IMPORT_FORMATS.CSV);
  assert.equal(preview.ok, true);
  assert.equal(preview.summary.accepted, 2);
  assert.equal(preview.accepted[1].fixtureId, 102);
  assert.equal(preview.accepted[1].homeGoals, 0);
});

test("CSV con cabeceras configurables por el usuario", async () => {
  const csv = ["ID,L,T,F,H,A,GH,GA,S", "201,39,2024,2024-09-01,10,20,3,1,FT"].join("\n");
  const preview = await buildImportPreview({
    content: csv,
    importedAt: NOW,
    csv: {
      headerMap: {
        fixtureId: "ID",
        leagueId: "L",
        season: "T",
        date: "F",
        homeTeamId: "H",
        awayTeamId: "A",
        homeGoals: "GH",
        awayGoals: "GA",
        status: "S"
      }
    }
  });

  assert.equal(preview.ok, true);
  assert.equal(preview.accepted[0].fixtureId, 201);
  assert.equal(preview.accepted[0].awayGoals, 1);
});

test("un CSV sin columnas obligatorias se bloquea con mensaje claro", async () => {
  const parsed = csvToRecords("id,liga\n1,39");
  assert.equal(parsed.records.length, 0);
  assert.match(parsed.errors[0], /Faltan columnas obligatorias/);

  const preview = await buildImportPreview({ content: "id,liga\n1,39", importedAt: NOW });
  assert.equal(preview.ok, false);
  assert.equal(preview.summary.accepted, 0);
});

test("un JSON corrupto o con forma desconocida no rompe el proceso", async () => {
  await assert.rejects(() => buildImportPreview({ content: "{ esto no es json", importedAt: NOW }), /JSON inválido/);
  await assert.rejects(() => buildImportPreview({ content: JSON.stringify({ a: 1 }), importedAt: NOW }), /Formato no reconocido/);
});

test("informa de cada registro rechazado con su motivo", async () => {
  const payload = {
    response: [
      apiFixture(1, { status: "NS" }),
      apiFixture(2, { hg: -1 }),
      apiFixture(3, { season: 2024, date: "2019-09-01T18:00:00+00:00" })
    ]
  };
  const preview = await buildImportPreview({ content: JSON.stringify(payload), importedAt: NOW });

  assert.equal(preview.summary.accepted, 0);
  assert.equal(preview.summary.rejected, 3);
  assert.match(preview.rejected[0].errors.join(" "), /status no finalizado/);
  assert.match(preview.rejected[1].errors.join(" "), /homeGoals/);
  assert.match(preview.rejected[2].errors.join(" "), /ventana de la temporada/);
  assert.equal(preview.ok, false);
  assert.ok(preview.blockers.some((blocker) => /No hay registros aceptados/.test(blocker)));
});

test("detecta duplicados dentro del archivo y ya importados", async () => {
  const existing = [makeRealMatch({ id: 1, date: "2024-09-01T18:00:00.000Z", homeTeamId: 10, awayTeamId: 20, homeGoals: 2, awayGoals: 1 })];
  const payload = {
    response: [apiFixture(1, { hg: 2, ag: 1 }), apiFixture(1, { hg: 2, ag: 1 })]
  };
  const preview = await buildImportPreview({ content: JSON.stringify(payload), existingRecords: existing, importedAt: NOW });

  assert.equal(preview.summary.accepted, 0, "el idéntico no se reimporta");
  assert.equal(preview.summary.duplicates, 2);
  assert.equal(preview.noop, true);
  assert.equal(preview.ok, true, "reimportar lo mismo no es un error");
});

test("un mismo fixture con otro marcador se marca como actualización", async () => {
  const existing = [makeRealMatch({ id: 1, date: "2024-09-01T18:00:00.000Z", homeTeamId: 10, awayTeamId: 20, homeGoals: 0, awayGoals: 0 })];
  const preview = await buildImportPreview({
    content: JSON.stringify({ response: [apiFixture(1, { hg: 2, ag: 1 })] }),
    existingRecords: existing,
    importedAt: NOW
  });

  assert.equal(preview.summary.accepted, 1);
  assert.equal(preview.summary.updates, 1);
  assert.equal(preview.duplicates[0].kind, "ACTUALIZA");

  const applied = applyImport(preview, existing);
  assert.equal(applied.updated, 1);
  assert.equal(applied.records[0].homeGoals, 2);
});

test("la importación es idempotente al aplicarla dos veces", async () => {
  const preview = await buildImportPreview({
    content: JSON.stringify({ response: [apiFixture(1), apiFixture(2)] }),
    importedAt: NOW
  });
  const first = applyImport(preview, []);
  assert.equal(first.added, 2);

  const again = await buildImportPreview({
    content: JSON.stringify({ response: [apiFixture(1), apiFixture(2)] }),
    existingRecords: first.records,
    importedAt: NOW
  });
  assert.equal(again.noop, true);
  const second = applyImport(again, first.records);
  assert.equal(second.added, 0);
  assert.equal(second.updated, 0);
  assert.equal(second.records.length, 2);
});

test("bloquea archivos que mezclan datos reales y sintéticos", async () => {
  const real = makeRealMatch({ id: 1, date: "2024-09-01T18:00:00.000Z", homeTeamId: 10, awayTeamId: 20, homeGoals: 1, awayGoals: 0 });
  const synthetic = makeMatch({ id: 2, date: "2024-09-08T18:00:00.000Z", homeTeamId: 30, awayTeamId: 40, homeGoals: 1, awayGoals: 0 });

  const preview = await buildImportPreview({ content: JSON.stringify([real, synthetic]), importedAt: NOW });

  assert.equal(preview.integrity.mixedSources, true);
  assert.equal(preview.ok, false);
  assert.ok(preview.blockers.some((blocker) => /mezcla datos reales y sintéticos/.test(blocker)));
});

test("bloquea conflictos de calendario con los históricos guardados", async () => {
  const existing = [makeRealMatch({ id: 1, date: "2024-09-01T12:00:00.000Z", homeTeamId: 10, awayTeamId: 20, homeGoals: 1, awayGoals: 0 })];
  const preview = await buildImportPreview({
    content: JSON.stringify([makeRealMatch({ id: 2, date: "2024-09-01T20:00:00.000Z", homeTeamId: 10, awayTeamId: 30, homeGoals: 1, awayGoals: 0 })]),
    existingRecords: existing,
    importedAt: NOW
  });

  assert.equal(preview.integrity.calendarConflicts.length, 1);
  assert.equal(preview.ok, false);
});

test("applyImport rechaza una vista previa bloqueada", async () => {
  const preview = await buildImportPreview({ content: JSON.stringify({ response: [apiFixture(1, { status: "NS" })] }), importedAt: NOW });
  assert.throws(() => applyImport(preview, []), /Importación bloqueada/);
});

test("resume la procedencia de los registros aceptados", () => {
  const summary = summarizeProvenance([
    makeRealMatch({ id: 1, date: "2024-09-01T18:00:00.000Z", homeTeamId: 1, awayTeamId: 2, homeGoals: 1, awayGoals: 0 }),
    makeMatch({ id: 2, date: "2024-09-08T18:00:00.000Z", homeTeamId: 3, awayTeamId: 4, homeGoals: 1, awayGoals: 0 })
  ]);

  assert.equal(summary.total, 2);
  assert.equal(summary.real, 1);
  assert.equal(summary.synthetic, 1);
  assert.equal(summary.unverified, 0);
});

test("toCanonicalRecord normaliza números, fechas y fuente", () => {
  const record = toCanonicalRecord(
    {
      fixtureId: "77",
      leagueId: "140",
      season: "2023",
      date: "2023-09-01",
      homeTeamId: "529",
      awayTeamId: "530",
      homeGoals: "2",
      awayGoals: "1",
      status: "ft",
      dataSource: "synthetic"
    },
    { importedAt: NOW, fileName: "x.csv", format: "CSV" }
  );

  assert.equal(record.fixtureId, 77);
  assert.equal(record.leagueId, 140);
  assert.equal(record.date, "2023-09-01T00:00:00.000Z");
  assert.equal(record.status, "FT");
  assert.equal(record.dataSource, "SYNTHETIC_TEST_FIXTURE");
  assert.equal(record.provenance.verification, "SYNTHETIC");
});

test("detectFormat distingue JSON de API, canónico y CSV", () => {
  assert.equal(detectFormat(JSON.stringify({ response: [] })), IMPORT_FORMATS.API_FOOTBALL);
  assert.equal(detectFormat(JSON.stringify([{ fixtureId: 1 }])), IMPORT_FORMATS.CANONICAL);
  assert.equal(detectFormat("fixtureId,leagueId\n1,39"), IMPORT_FORMATS.CSV);
});

test("genera manifiestos por liga y temporada con checksum", async () => {
  const preview = await buildImportPreview({
    content: JSON.stringify({ response: [apiFixture(1), apiFixture(2, { hg: 1, ag: 1 }), { ...apiFixture(3), league: { id: 140, season: 2024 } }] }),
    importedAt: NOW
  });
  const manifests = await buildImportManifests(preview.accepted);

  assert.equal(manifests.length, 2);
  const premier = manifests.find((manifest) => manifest.leagueId === 39);
  assert.equal(premier.season, 2024);
  assert.equal(premier.fixtures, 2);
  assert.equal(premier.status, "COMPLETE");
  assert.match(premier.checksum, /^sha256:/);
  assert.equal(premier.sources[0], "REAL");
});

test("la importación manual conserva la precisión horaria declarada", () => {
  const base = {
    leagueId: 39,
    season: 2024,
    homeTeamId: 1,
    homeTeamName: "Man United",
    awayTeamId: 2,
    awayTeamName: "Fulham",
    homeGoals: 1,
    awayGoals: 0,
    status: "FT",
    dataSource: "REAL"
  };
  const withPrecision = (id, kickoffPrecision) =>
    toCanonicalRecord({ ...base, fixtureId: id, date: "2024-08-16T18:30:00.000Z", kickoffPrecision }, { importedAt: "2025-01-01T00:00:00.000Z" });

  assert.equal(withPrecision(1, "time").kickoffPrecision, "time", "la API con hora real se conserva");
  assert.equal(withPrecision(2, "date").kickoffPrecision, "date", "solo fecha se declara como tal");
  assert.equal(withPrecision(3, undefined).kickoffPrecision, null, "sin declaración no se inventa");
  assert.equal(withPrecision(4, "minuto").kickoffPrecision, null, "un valor desconocido se descarta");
});

test("un CSV con nombres en las columnas de equipo se rechaza con una explicación", async () => {
  // Caso real: el archivo trae «Local» y «Visitante» con nombres. Antes se
  // aceptaba y guardaba el nombre dentro del campo del ID: el partido entraba
  // en los históricos pero ningún equipo se podía analizar después.
  const csv = [
    "Partido,Fecha,Local,Visitante,GolesLocal,GolesVisitante,Liga,Temporada,Estado",
    "1001,2024-05-18,Bayern Munich,Werder Bremen,2,0,78,2023,FT",
    "1002,2024-05-11,Werder Bremen,Bayern Munich,1,1,78,2023,FT"
  ].join("\n");

  const preview = await buildImportPreview({ content: csv, fileName: "nombres.csv", importedAt: NOW, existingRecords: [] });

  assert.equal(preview.ok, false);
  assert.equal(preview.summary.accepted, 0);
  assert.ok(
    preview.blockers.some((blocker) => /nombres, no IDs/.test(blocker) && /localId\/visitanteId/.test(blocker)),
    preview.blockers.join(" | ")
  );
  assert.ok(
    preview.rejected.some((entry) => entry.errors.some((message) => /no es un ID de equipo numérico/.test(message)))
  );
});

test("si el CSV trae LocalId y Local, el ID no se toma del nombre", async () => {
  const csv = [
    "Partido,Fecha,LocalId,Local,VisitanteId,Visitante,GolesLocal,GolesVisitante,Liga,Temporada,Estado",
    "1001,2024-05-18,157,Bayern Munich,134,Werder Bremen,2,0,78,2023,FT",
    "1002,2024-05-11,134,Werder Bremen,157,Bayern Munich,1,1,78,2023,FT"
  ].join("\n");

  const preview = await buildImportPreview({ content: csv, fileName: "ids.csv", importedAt: NOW, existingRecords: [] });

  assert.equal(preview.ok, true, preview.blockers.join(" "));
  const record = preview.accepted[0];
  assert.equal(record.homeTeamId, 157);
  assert.equal(record.homeTeamName, "Bayern Munich");
  assert.equal(record.awayTeamId, 134);
  assert.equal(record.awayTeamName, "Werder Bremen");
});

test("un JSON con nombres en los campos de ID se rechaza y no se guarda", async () => {
  const payload = [makeRealMatch({
    id: 5001,
    date: "2024-05-18T18:00:00.000Z",
    homeTeamId: "Bayern Munich",
    homeTeamName: "",
    awayTeamId: "Werder Bremen",
    awayTeamName: "",
    homeGoals: 2,
    awayGoals: 0
  })];

  const preview = await buildImportPreview({ content: JSON.stringify(payload), fileName: "roto.json", importedAt: NOW, existingRecords: [] });

  assert.equal(preview.ok, false);
  assert.equal(preview.summary.accepted, 0);
  assert.throws(() => applyImport(preview, []), /Importación bloqueada/);
});
