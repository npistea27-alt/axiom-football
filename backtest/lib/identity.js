/**
 * Identidad reproducible de una ejecución del protocolo.
 *
 * La identidad no incluye fechas, rutas ni identificadores de ejecución: dos
 * corridas con el mismo motor, el mismo arnés de backtest, el mismo dataset y
 * la misma configuración producen la misma huella. Ese valor es el único que
 * puede registrarse en `APPROVED_PROTOCOL_RUNS` (engine/model-validation.js).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** Hash estable de una lista de archivos: ruta relativa + contenido, ordenada. */
export function fingerprintFiles(baseDir, relativeFiles) {
  const files = [...relativeFiles].sort();
  const parts = files.map((file) => `${file}:${sha256(fs.readFileSync(path.join(baseDir, file), "utf8"))}`);
  return { sha256: sha256(parts.join("\n")), files: files.length };
}

/** Huella del motor: todos los módulos que pueden cambiar una probabilidad. */
export function engineFingerprint(repoRoot) {
  const dir = path.join(repoRoot, "engine");
  const files = fs.readdirSync(dir).filter((file) => file.endsWith(".js"));
  return fingerprintFiles(dir, files);
}

/** Huella del arnés: los módulos que deciden cómo se puntúa y se compara. */
export function harnessFingerprint(repoRoot) {
  const dir = path.join(repoRoot, "backtest");
  const files = [
    "run.mjs",
    ...fs.readdirSync(path.join(dir, "lib")).filter((file) => file.endsWith(".js")).map((file) => path.join("lib", file))
  ];
  return fingerprintFiles(dir, files);
}

/** Identidad de la ejecución a partir de sus cuatro componentes. */
export function runChecksumOf({ engine, harness, datasetChecksum, configHash }) {
  const parts = [engine?.sha256, harness?.sha256, datasetChecksum, configHash];
  if (parts.some((part) => typeof part !== "string" || part.length === 0)) {
    throw new Error("La identidad de la ejecución exige motor, arnés, dataset y configuración.");
  }
  return sha256(["axiom-run-v1", ...parts].join("|"));
}
