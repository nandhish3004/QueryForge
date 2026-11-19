# QueryForge — Adversarial & Self-Healing Cost-Based Query Optimizer Workbench

A light-theme **Precision CAD Studio** for watching a query planner get ambushed by skewed,
correlated data — then repair itself mid-execution.

Two halves, one contract:

| Layer | File | What it does |
| --- | --- | --- |
| Optimizer kernel | `src/lib/optimizer/engine.ts` | Pure, dependency-free, strictly typed 5-stage CBO simulation (`runQueryForgeSimulation`) |
| Database | `supabase/migrations/001_queryforge_schema.sql` | Catalog + forged sessions + benchmark telemetry, RLS, seeded JOB & TPC-H stats |
| 3D studio | `src/components/three/ForgeCanvas.tsx` | React Three Fiber scene with five distinct stage animations |
| Workbench | `src/components/studio/Workbench.tsx` | Responsive studio shell: presets, knobs, scrubber, X-ray inspector |

## Run it

```bash
npm install
npm run dev          # http://localhost:3000
npm run typecheck    # strict + noUncheckedIndexedAccess
npm run build
```

## The five stages

| # | Stage | Engine field | What the scene shows |
| --- | --- | --- | --- |
| 01 | Parse & AST | `ast` | SQL keyword blocks fly along cobalt splines and weld onto a 3D relational-algebra tree |
| 02 | Logical rewrite | `logicalRewrite` | σ cubes slide below ⋈ nodes, π prunes columns, pipe radii shrink |
| 03 | Skew & cardinality | `cardinality` | Histogram bars rise from table pads; naive vs forged row beams split apart |
| 04 | DP & fragility terrain | `dpAndTerrain` | 24×24 emerald→crimson cost surface with contours, DP lattice, cobalt beacon on the plateau, crimson cliff marker |
| 05 | Live execution | `executionTimeline` | 260 instanced tuples stream through operator pipes into a `work_mem` glass vessel; at `adaptiveMorphEvent` the Hash Join cube becomes a Sort-Merge prism |

## Engine notes

* **Zero dependencies, zero nondeterminism** — no `Date`, no `Math.random`, no DOM. Same input → byte-identical
  output, so sessions can be shared as URLs and replayed.
* **Strictly typed** — no `any`, no `as any`; compiles under `--strict --noUncheckedIndexedAccess`.
* **Cardinality** — ten-bucket histograms warped by `base_frequency^(1 + α)`, MCV lists for skewed codes
  (`kind_id = 1`, `info_type_id = 112`, `country_code = '[us]'`), pairwise correlation lift
  `s_i · s_j^(1−ρ)`, and hot-key fanout on FK joins.
* **Physical planning** — left-deep System R enumeration over `Seq Scan | Index Scan | Hash Join |
  Sort-Merge Join | Nested Loop`, scored with spill-aware costing and objective weights
  (latency / balanced / energy).
* **Spill model** — `build_bytes = rows × 104 B × 1.18`; batches `⌈build_bytes / work_mem⌉`; each extra
  batch re-reads the probe side, which is what turns a 2× memory overrun into a 10× latency cliff.
* **Calibration** — 1 page read = 1.0 cost unit, `0.004 ms` per unit, `0.0008 J` per unit.

### Verified preset behaviour

| Preset | q-error | Speedup | Naive / forged latency | Naive spill | Cliffs (of 576) | DP states |
| --- | --- | --- | --- | --- | --- | --- |
| `job-correlated-probe` | **205.2×** | 2.84× | 778.9 → 274.4 ms | 0 MB | 413 | 15 |
| `tpch-q3-build-side` | 1.06× | 2.56× | 2351.6 → 918.0 ms | 13 MB | 483 | 7 |
| `tpch-nation-fanout` | 1.74× | 1.97× | 1479.0 → 752.4 ms | 0 MB | 34 | 15 |

Preset 1 is the cardinality ambush (uniformity + independence fail by two orders of magnitude).
Preset 2 is the memory ambush (estimation is fine; the hash build still overruns 4 MiB of `work_mem`).
Preset 3 is the ordering ambush (energy-weighted DP refuses an unnecessary materialisation).

## Database

`supabase/migrations/001_queryforge_schema.sql`

* `catalog_schemas(id, name, description, tables_json, created_at)` — seeded with
  **IMDb Join Order Benchmark (Skewed)** (10 tables, 67.6M rows) and **TPC-H Enterprise Warehouse**
  (8 tables, 8.7M rows). `tables_json` carries per-table row counts, page counts, indexes,
  10-bucket histograms, MCV lists and correlation/fanout edges — generated from the engine catalog so
  the two can never drift.
* `forged_sessions` — immutable plan snapshots (`work_mem_mb` 4–512, `zipf_skew` 0–2, `q_error ≥ 1`).
* `benchmark_runs` — head-to-head latency and `memory_saved_pct` telemetry.
* RLS enabled **and forced** on all three; `select` + `insert` for `anon, authenticated`, no
  update/delete policies. `insert` policies re-assert the numeric envelopes.

Apply with `supabase db push`, or `psql "$DATABASE_URL" -f supabase/migrations/001_queryforge_schema.sql`.

## Verification performed

* `tsc --noEmit` with `strict` + `noUncheckedIndexedAccess` — clean.
* `next build` — compiled, type-checked, 4/4 static pages.
* `pglast` (real PostgreSQL grammar) parsed the migration — **40 statements, zero errors**.
* Invariant suite over every preset: unique tree ids, single root, reachable nodes, finite coordinates,
  24×24 grids, 20 timeline samples spanning exactly 0→1500 ms, JSON-serialisable output, morph time
  inside the replay window.
* Engine throughput ≈ 11 ms per full simulation (576-cell terrain + DP + timeline).

## Notes

* `Environment preset="studio"` fetches a small HDRI from the drei CDN. If it is blocked, an error
  boundary drops it and the explicit hemisphere + directional rig keeps the scene lit.
* The 3D scene needs WebGL2; the canvas renders a labelled fallback otherwise.
