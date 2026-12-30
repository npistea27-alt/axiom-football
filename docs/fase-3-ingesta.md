# Fase 3 — Ingesta verificable, incremental y reanudable (E1–E3)

Esta fase prepara la ingesta de históricos reales de API-Football **sin haber
realizado ninguna solicitud**. Las etapas E4 (una temporada) y E5 (validación
walk-forward con datos reales) siguen bloqueadas hasta autorización expresa.

El modelo continúa **NO VALIDADO**: no existe todavía ninguna evaluación con
datos reales.

## Etapas entregadas

| Etapa | Contenido |
|---|---|
| E1 | Controles de integridad, datos sintéticos explícitos, chequeo sintáctico de todo el repositorio |
| E2 | Manifiestos con SHA-256, verificación de manipulación, checkpoints persistentes (memoria, IndexedDB, archivos) |
| E3 | Ledger de presupuesto diario, ingesta con reanudación, CLI `--dry-run` |

## Controles de integridad

Implementados en `engine/validate-historical-data.js`:

| Control | Regla | Severidad |
|---|---|---|
| Competición | `leagueId` en las 9 ligas soportadas | error |
| Temporada | entero 2000–2100 | error |
| Ventana de temporada | kickoff entre el 1 jul (temporada−1) y el 31 jul (temporada+1) | error |
| Fecha futura | kickoff ≤ `fetchedAt` + 24 h | error |
| Fecha inválida | ISO parseable | error |
| Equipos | `homeTeamId` y `awayTeamId` presentes y distintos | error |
| Identidad de equipo | un `teamId` no puede tener dos nombres | error |
| Doble partido | un equipo no juega dos veces el mismo día | error |
| Estado | FT/AET/PEN | error |
| Marcador | entero 0–15 | error |
| Duplicado por `fixtureId` | único | error |
| Duplicado por equipos y día | único | error |
| Procedencia | `dataSource` REAL o SYNTHETIC y `fetchedAt` válido | error |
| Mezcla de fuentes | se informa `integrity.mixedSources` | aviso |

Las cuatro sondas de la auditoría (A: temporada/fecha incoherentes, B: fecha
futura, C: marcador imposible, D: duplicado por equipos y día) quedan cubiertas
por `tests/data-integrity.test.js`.

## Manifiestos y checksums

`engine/ingestion-manifest.js` calcula un SHA-256 sobre los campos de contenido
(`fixtureId`, liga, temporada, fecha, estado, equipos y goles), ordenados y sin
timestamps de ingesta. Dos descargas del mismo contenido producen el mismo
checksum; cambiar un gol lo invalida.

Cada temporada genera un manifiesto con:

- `fixtures`, `pages`, `requestsUsed`
- `firstKickoff` / `lastKickoff`
- `coverage` (FT/AET/PEN) y `sources`
- `checksum` y `validatorVersion`
- `integrity` (ok, incompletos, duplicados, conflictos)
- `status`: `COMPLETE`, `PARTIAL` o `EMPTY`

`verifyManifest` detecta manipulación, cambios de liga o temporada, conteos
incorrectos y rangos de fecha inconsistentes.

## Checkpoints

`engine/checkpoint-store.js` ofrece tres implementaciones con la misma interfaz
asíncrona:

| Almacén | Uso |
|---|---|
| `createMemoryCheckpointStore` | pruebas |
| `createIndexedDbCheckpointStore` | PWA (cuando se conecte la UI) |
| `createFileCheckpointStore` | CLI, siempre fuera del repositorio |

El checkpoint guarda `nextPage`, `totalPages`, `rawRecords` y `requestsUsed`
después de cada página. Reanudar no repite solicitudes.

## Ledger de presupuesto

`engine/budget-ledger.js` registra cada solicitud con fecha, URL, página y
coste. El límite es duro, el ledger es inmutable (`spend` devuelve uno nuevo) y
se reinicia al cambiar el día UTC. La CLI lo persiste en `<data-dir>/ledger`.

## CLI

```bash
# Sin red y sin clave
node scripts/ingest-season.mjs --league 39 --season 2024 --dry-run

# Con clave (E4, requiere autorización; hoy no se ha ejecutado)
API_FOOTBALL_KEY=... node scripts/ingest-season.mjs --league 39 --season 2024
```

- La clave se lee **solo** de `API_FOOTBALL_KEY` y nunca se imprime.
- Los datos se escriben en `AXIOM_DATA_DIR` o `../axiom-data`, nunca dentro del
  repositorio (la CLI rechaza un directorio interno).
- Estructura: `records/`, `manifests/`, `checkpoints/`, `ledger/`.
- Códigos de salida: `0` correcto, `1` error, `2` falta la clave, `3` integridad
  fallida, `4` cuota agotada.

## Fuga temporal

Se mantiene la política conservadora: un partido del mismo día de la referencia
queda excluido. `queryTeamMatches` exige kickoff estrictamente anterior
(`engine/historical-store.js`), el backtest audita el orden y el walk-forward
actualiza el historial después de predecir.

## Consumo de API

**Cero solicitudes.** Las pruebas usan `fetch` inyectado; `--dry-run` no abre
conexiones; no se ejecutó el modo real.

## Verificación

```
$ npm run check
Sintaxis OK: 48 archivos.

$ npm test
tests 164
pass 164
fail 0
```

## Importación manual

La PWA puede cargar históricos desde archivos locales (API-Football, canónicos
AXIOM y CSV) con vista previa, informe de aceptados/rechazados/duplicados,
idempotencia y almacenamiento en IndexedDB. Ver `docs/importacion-historica.md`.

## Pendiente (E4–E5, requieren autorización)

1. Ingesta real de 1 liga × 1 temporada (~19–38 solicitudes estimadas).
2. Verificación de manifiesto y cobertura frente a los partidos esperados.
3. Walk-forward con baselines, Brier, RPS, log-loss, ECE y bootstrap.
4. El modelo solo pasará a validado si cumple los umbrales de
   `engine/model-validation.js`; hasta entonces seguirá marcado NO VALIDADO.
