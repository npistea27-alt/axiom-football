/**
 * Resolución de equipos: el formulario debe encontrar a quien está en los
 * históricos por nombre (con tildes, espacios o mayúsculas) o por ID, y
 * rechazar sin inventar a quien no está.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { normalizeTeamText, resolveTeam, teamDisplayName, teamIdOf, teamIndex } from "../engine/team-resolver.js";
import { createDatasetStore, createMemoryDatasetAdapter } from "../engine/dataset-store.js";
import { makeMatch, makeRealMatch } from "./helpers/dataset.js";

const dataset = [
  makeMatch({ id: 1, date: "2024-09-01T18:00:00.000Z", homeTeamId: 1, homeTeamName: "Atlético Madrid", awayTeamId: 2, awayTeamName: "Real Betis", homeGoals: 2, awayGoals: 1 }),
  makeMatch({ id: 2, date: "2024-09-08T18:00:00.000Z", homeTeamId: 2, homeTeamName: "Real Betis", awayTeamId: 1, awayTeamName: "Atlético Madrid", homeGoals: 0, awayGoals: 0 })
];

test("normaliza tildes, mayúsculas, puntuación y espacios", () => {
  assert.equal(normalizeTeamText("  Atlético   de MADRID "), "atletico de madrid");
  assert.equal(normalizeTeamText("M'gladbach"), "m gladbach");
  assert.equal(normalizeTeamText("FC Köln"), "fc koln");
});

test("encuentra un equipo por nombre exacto, sin tildes o en mayúsculas", () => {
  for (const query of ["Atlético Madrid", "atletico madrid", "ATLETICO MADRID", "  atlético   madrid  "]) {
    const resolution = resolveTeam(query, dataset);
    assert.equal(resolution.id, 1, query);
    assert.equal(resolution.reason, "name");
  }
});

test("encuentra un equipo por su ID numérico", () => {
  for (const query of ["1", " 1 ", "01"]) {
    const resolution = resolveTeam(query, dataset);
    assert.equal(resolution.id, 1, query);
    assert.equal(resolution.reason, "id");
  }
});

test("rechaza un ID que no está en los históricos", () => {
  const resolution = resolveTeam("999", dataset);
  assert.equal(resolution.reason, "unknown-id");
  assert.match(teamDisplayName(999, ""), /Equipo 999/);
});

test("rechaza un nombre inexistente y propone alternativas cercanas", () => {
  const resolution = resolveTeam("Atletico Madird", dataset);
  assert.equal(resolution.id, null);
  assert.equal(resolution.reason, "not-found");
  assert.equal(resolution.suggestions[0].id, 1);
});

test("no asocia dos equipos distintos por parecido de texto", () => {
  const twoCities = [
    makeMatch({ id: 1, date: "2024-09-01T18:00:00.000Z", homeTeamId: 1, homeTeamName: "Manchester United", awayTeamId: 3, awayTeamName: "Fulham", homeGoals: 1, awayGoals: 0 }),
    makeMatch({ id: 2, date: "2024-09-08T18:00:00.000Z", homeTeamId: 2, homeTeamName: "Manchester City", awayTeamId: 3, awayTeamName: "Fulham", homeGoals: 2, awayGoals: 2 })
  ];
  const resolution = resolveTeam("Manchester", twoCities);
  assert.equal(resolution.id, null);
  assert.equal(resolution.reason, "ambiguous");
  assert.deepEqual(resolution.candidates.map((candidate) => candidate.id).sort(), [1, 2]);
});

test("un histórico sin nombres sigue ofreciendo el equipo por su ID", () => {
  // Archivo antiguo o mal etiquetado: hay IDs, no nombres. Antes el equipo
  // desaparecía del índice y el formulario decía que no existía ninguno.
  const nameless = [
    makeMatch({ id: 10, date: "2024-09-01T18:00:00.000Z", homeTeamId: 933891, awayTeamId: 991809, homeGoals: 0, awayGoals: 4 }),
    makeMatch({ id: 11, date: "2024-09-08T18:00:00.000Z", homeTeamId: 991809, awayTeamId: 933891, homeGoals: 2, awayGoals: 2 })
  ];
  const teams = teamIndex(nameless);
  assert.equal(teams.length, 2);
  assert.deepEqual(teams.map((team) => team.name).sort(), ["Equipo 933891", "Equipo 991809"]);
  assert.equal(resolveTeam("933891", nameless).id, 933891);
  assert.equal(resolveTeam("Equipo 991809", nameless).id, 991809);
});

test("un nombre escrito en el campo del ID no se convierte en equipo", () => {
  // Registro corrupto: el nombre acabó en el campo del ID.
  const corrupt = [makeMatch({ id: 10, date: "2024-09-01T18:00:00.000Z", homeTeamId: "Werder Bremen", awayTeamId: "Bayern Munich", homeGoals: 1, awayGoals: 3 })];
  assert.equal(teamIdOf("Werder Bremen"), null);
  assert.equal(teamIndex(corrupt).length, 0);
  assert.equal(resolveTeam("Werder Bremen", corrupt).reason, "not-found");
});

test("los equipos se recuperan del almacén después de recargar", async () => {
  const adapter = createMemoryDatasetAdapter([]);
  const first = createDatasetStore({ adapter });
  await first.ready;
  await first.replaceAll([makeRealMatch({ id: 1, date: "2024-09-01T18:00:00.000Z", homeTeamId: 7, homeTeamName: "Sevilla", awayTeamId: 8, awayTeamName: "Betis", homeGoals: 1, awayGoals: 1 })]);

  // Nueva instancia sobre el mismo almacenamiento: equivale a recargar la página.
  const second = createDatasetStore({ adapter });
  const reloaded = await second.ready;
  assert.equal(reloaded.length, 1);
  assert.equal(resolveTeam("sevilla", reloaded).id, 7);
  assert.equal(resolveTeam("8", reloaded).id, 8);
});
