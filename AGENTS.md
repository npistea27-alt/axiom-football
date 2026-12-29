# AGENTS.md

## Mercados estadísticos: devolución y liquidación

- `fairOdds(p, push) = (1 - push) / p` y `EV = p * cuota - (1 - push)`. La
  devolución (`push`) es la misma para las dos selecciones de una línea entera:
  `suma(p_ganar) + push = 1`, nunca `suma(p_ganar + push) = 1`.
- Las líneas enteras no publican selección «Exacto»; el `push` va como nota.
- Tarjetas: `cardSettlement` (`STANDARD`, `RED_DOUBLE`, `YELLOW_ONLY`) se aplica
  al total, equipos, mitades y validación. Perfil desconocido → `STANDARD` con
  `cardSettlement.fallback = true`.
- `confidenceFor` nunca devuelve `ALTA` con menos de 50 partidos.
- `validateFamily` devuelve `predictions[]` y `settlement`; sirve para probar que
  no hay lookahead.
