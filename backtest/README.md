# Backtest walk-forward — AXIOM FOOTBALL

**Estado del modelo: NO_VALIDADO.** Este directorio produce evidencia sobre el
comportamiento del motor en datos históricos. No valida el modelo, no cambia
probabilidades de producción y no mide rentabilidad.

Protocolo de referencia: [`docs/BACKTEST_VALIDATION_PROTOCOL.md`](../docs/BACKTEST_VALIDATION_PROTOCOL.md).

## Qué hace

1. Carga los paquetes históricos (`*.json`) y genera inventario + checksums.
2. Divide el periodo de evaluación en bloques temporales fijos.
3. Para cada bloque entrega al motor **solo** partidos anteriores al inicio del
   bloque y pide un informe por partido con la misma función que usa la PWA
   (`buildMatchReport`).
4. Liquida cada mercado publicado con los datos del partido ya jugado.
5. Compara el motor con baselines calculados solo con el pasado.
6. Guarda predicciones, métricas, intervalos, calibración y controles.

## Ejecutar

```bash
npm run backtest                          # configuración por defecto
node backtest/run.mjs --config backtest/configs/walk-forward.scope-season.json --run-id estacional
node backtest/run.mjs --quiet             # sin progreso por bloque
```

- `--config` ruta al JSON de configuración.
- `--dataset` directorio de paquetes históricos (por defecto `config.datasetDir`).
- `--out` directorio raíz de artefactos (por defecto `artifacts/backtest`).
- `--run-id` nombre de la ejecución (nunca se sobrescribe una anterior).

Los artefactos van a `artifacts/`, que está en `.gitignore`.

## Controles anti-leakage

Todos son comprobaciones ejecutables, no afirmaciones:

- La historia de cada bloque termina estrictamente antes de su fecha de inicio.
- Se excluye el **día completo** del partido evaluado: la fuente publica fecha
  sin hora, así que no puede demostrarse el orden intra-día.
- El partido evaluado nunca aparece en la historia que recibe el motor.
- Los registros sintéticos no se evalúan ni alimentan los baselines.
- Los duplicados por `fixtureId` se descartan antes de evaluar y se reportan.
- Los baselines solo usan partidos anteriores al inicio del bloque.

`leakage-controls.json` guarda el resultado por bloque (`historyMaxDay`,
`evaluatedFixturesInHistory`, `sameDayRecordsInHistory`).

## Métricas

- **Brier**: multicategoría (suma) en mercados a tres bandas; media de las
  selecciones en mercados binarios. El baseline usa exactamente la misma fórmula.
- **Log-loss** de la probabilidad asignada al resultado observado.
- **RPS** en mercados ordenados (1X2, más corners).
- **Calibración** en 10 bins fijos + ECE.
- **Bootstrap por bloques temporales** para el intervalo del Brier del modelo y
  del delta pareado frente al baseline.

Las líneas enteras que empatan exactamente se liquidan como *push* y quedan
fuera de las métricas, contabilizadas en `coverage.json`.

## Baselines

- `HISTORICAL_FREQUENCY`: frecuencia histórica suavizada (Laplace) de cada
  selección en la misma liga, calculada solo con partidos anteriores al bloque.
  Requiere un mínimo de observaciones (`baselines.minObservations`).
- `UNIFORM`: reparto uniforme entre las selecciones publicadas.

## Criterios y veredictos

Los criterios se fijan en la configuración **antes** de ver resultados
(`criteria.minObservations`). Un mercado puede quedar:

- `NO_EVALUABLE`: sin observaciones puntuables.
- `NO_VALIDADO`: hay muestra, pero no hay criterio aprobado ni evidencia
  suficiente. Es el resultado esperado incluso cuando el motor supera al
  baseline.
- `NO_SUPERA_BASELINE`: no mejora al baseline en Brier y log-loss.

Ningún veredicto cambia el estado `NO_VALIDADO` del modelo.

## Limitaciones conocidas del conjunto actual

- **Cuotas históricas**: no existen con timestamp anterior al kickoff. ROI, yield,
  drawdown y EV se declaran `NO EVALUABLE` y no se reconstruyen.
- **Mitades** (corners y tarjetas por parte): la fuente no las publica
  (`stats.halves` es `null`), así que esos mercados no se liquidan.
- **Fueras de juego**: cobertura 0 en la fuente.
- **Jugadores**: la fuente no trae estadísticas por jugador.
- **Precisión temporal**: solo fecha. No se asume orden intra-día.

## Estructura

```
backtest/
  run.mjs                  CLI: carga, ejecuta, escribe artefactos
  configs/                 configuraciones congeladas
  lib/dataset.js           carga, inventario, checksums, orden temporal
  lib/settlement.js        liquidación real de cada mercado
  lib/metrics.js           Brier/log-loss/RPS/calibración/bootstrap
  lib/baselines.js         frecuencias históricas solo con el pasado
  lib/walk-forward.js      bloques, orquestación, controles y veredictos
```

Pruebas: `tests/backtest-*.test.js` (liquidación, métricas, dataset,
anti-leakage y baselines).

## Identidad de la ejecución

`manifest.json` guarda SHA de Git, versión de Node, huella del motor
(`engine/*.js`), huella del arnés (`backtest/run.mjs` + `backtest/lib/*.js`),
checksums de los paquetes, configuración completa y semilla.

Ese conjunto produce `runChecksum`, una identidad que **no** depende de la fecha,
del `run-id` ni de la ruta de salida: dos ejecuciones con el mismo motor, arnés,
dataset y configuración dan la misma huella.

`runChecksum` es el único valor que puede registrarse en
`APPROVED_PROTOCOL_RUNS` (`engine/model-validation.js`). Registrarlo exige
revisión humana del informe, de los controles anti-leakage y de un bloque de
prueba no utilizado. Sin ese registro, el estado oficial del modelo sigue siendo
`NO_VALIDADO` aunque el informe muestre ventajas puntuales.

## Reproducir un informe

El comando exacto de reproducción es el de la sección «Ejecutar» con la misma
configuración y el mismo directorio de datos. Si `runChecksum` cambia sin que
cambien esos cuatro componentes, hay un defecto de reproducibilidad.
