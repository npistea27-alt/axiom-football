import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const SCRIPT = path.resolve("scripts/ingest-season.mjs");

function run(args, { withKey = false } = {}) {
  const env = { ...process.env };
  delete env.API_FOOTBALL_KEY;
  if (withKey) env.API_FOOTBALL_KEY = "clave-de-prueba-no-real";
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env, timeout: 15000 });
}

function tempDir() {
  return mkdtempSync(path.join(os.tmpdir(), "axiom-cli-"));
}

test("--dry-run calcula el plan sin clave y sin red", () => {
  const dir = tempDir();
  try {
    const result = run(["--league", "39", "--season", "2024", "--dry-run", "--data-dir", dir]);

    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.mode, "dry-run");
    assert.equal(output.leagueId, 39);
    assert.equal(output.season, 2024);
    assert.equal(output.estimatedRequests, 20);
    assert.equal(output.steps.length, 1);
    assert.equal(output.steps[0].key, "39:2024");
    assert.equal(output.quota.dailyLimit, 100);
    assert.match(output.note, /Sin red/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--dry-run respeta temporadas ya almacenadas en el manifiesto", () => {
  const dir = tempDir();
  try {
    mkdirSync(path.join(dir, "manifests"), { recursive: true });
    writeFileSync(
      path.join(dir, "manifests", "39-2024.json"),
      JSON.stringify({ leagueId: 39, season: 2024, checksum: "sha256:test", fixtures: 380 }, null, 2)
    );

    const result = run(["--league", "39", "--season", "2024", "--dry-run", "--data-dir", dir]);

    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output.storedSeasons, ["39:2024"]);
    assert.equal(output.steps.length, 0);
    assert.equal(output.estimatedRequests, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sin API_FOOTBALL_KEY el modo real no hace nada y no filtra secretos", () => {
  const dir = tempDir();
  try {
    const result = run(["--league", "39", "--season", "2024", "--data-dir", dir]);

    assert.equal(result.status, 2);
    assert.match(result.stderr, /Falta API_FOOTBALL_KEY/);
    assert.equal(result.stdout.trim(), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rechaza un directorio de datos dentro del repositorio", () => {
  const result = run(["--league", "39", "--season", "2024", "--dry-run", "--data-dir", path.resolve("data")]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /fuera del repositorio/);
});

test("--help muestra el uso sin ejecutar nada", () => {
  const result = run(["--help"]);

  assert.equal(result.status, 0);
  assert.match(result.stdout, /--dry-run/);
});

test("exige liga y temporada válidas", () => {
  const missingLeague = run(["--season", "2024", "--dry-run"]);
  assert.equal(missingLeague.status, 1);
  assert.match(missingLeague.stderr, /--league/);

  const badSeason = run(["--league", "39", "--season", "1999", "--dry-run"]);
  assert.equal(badSeason.status, 1);
  assert.match(badSeason.stderr, /--season/);
});
