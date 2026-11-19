'use client';

/**
 * QueryForge Workbench — Precision CAD Studio (light theme).
 *
 * Layout: lg = 3-column studio (controls | 3D canvas | X-ray inspector).
 * md/sm = collapsible drawers with a sticky bottom scrubber dock.
 */

import dynamic from 'next/dynamic';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
} from 'react';

import {
  CATALOG_SCHEMAS,
  PRESET_QUERIES,
  presetToInput,
  runQueryForgeSimulation,
  type ForgeInput,
  type ForgeObjective,
  type ForgeSimulationResult,
} from '@/lib/optimizer/engine';

const ForgeCanvas = dynamic(() => import('@/components/three/ForgeCanvas'), {
  ssr: false,
  loading: () => (
    <div className="qf-canvas-loading">
      <div>
        <div className="qf-spinner" />
        Booting WebGL studio
      </div>
    </div>
  ),
});

type Stage = 1 | 2 | 3 | 4 | 5;
type ViewMode = 'naive' | 'split' | 'forged';

const STAGES: Array<{ index: Stage; label: string; title: string }> = [
  { index: 1, label: 'Parse', title: 'Parse & AST' },
  { index: 2, label: 'Rewrite', title: 'Logical Rewrite' },
  { index: 3, label: 'Estimate', title: 'Skew & Cardinality' },
  { index: 4, label: 'Search', title: 'DP & Fragility Terrain' },
  { index: 5, label: 'Execute', title: 'Live Execution' },
];

const OBJECTIVES: Array<{ id: ForgeObjective; label: string }> = [
  { id: 'latency', label: 'Latency' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'energy', label: 'Energy' },
];

const INITIAL_PRESET = PRESET_QUERIES[0];

const INITIAL_INPUT: ForgeInput = INITIAL_PRESET
  ? presetToInput(INITIAL_PRESET)
  : {
      sqlQuery: "SELECT t.title FROM title AS t WHERE t.production_year > 2000",
      schemaName: 'IMDb Join Order Benchmark (Skewed)',
      workMemMb: 4,
      zipfSkew: 1.4,
      objective: 'balanced',
    };

interface ShareState {
  q: string;
  s: string;
  w: number;
  z: number;
  o: ForgeObjective;
  st: Stage;
  v: ViewMode;
}

/* ------------------------------- formatters ------------------------------- */

const fmtMs = (ms: number): string => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(ms < 10 ? 2 : 0)} ms`);

const fmtRows = (rows: number): string => {
  if (rows >= 1_000_000_000) return `${(rows / 1_000_000_000).toFixed(2)}B`;
  if (rows >= 1_000_000) return `${(rows / 1_000_000).toFixed(2)}M`;
  if (rows >= 1_000) return `${(rows / 1_000).toFixed(1)}K`;
  return `${Math.round(rows)}`;
};

const fmtBytes = (bytes: number): string => {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
};

function decodeShare(hash: string): Partial<ShareState> | null {
  try {
    const raw = hash.replace(/^#/, '');
    if (!raw) return null;
    const params = new URLSearchParams(raw);
    const payload = params.get('q');
    if (!payload) return null;
    const parsed: unknown = JSON.parse(decodeURIComponent(payload));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const candidate = parsed as Partial<ShareState>;
    const stage = candidate.st;
    if (stage !== 1 && stage !== 2 && stage !== 3 && stage !== 4 && stage !== 5) return null;
    const view = candidate.v;
    if (view !== 'naive' && view !== 'split' && view !== 'forged') return null;
    if (typeof candidate.q !== 'string' || typeof candidate.s !== 'string') return null;
    if (typeof candidate.w !== 'number' || typeof candidate.z !== 'number') return null;
    if (candidate.o !== 'latency' && candidate.o !== 'balanced' && candidate.o !== 'energy') return null;
    return {
      q: candidate.q,
      s: candidate.s,
      w: candidate.w,
      z: candidate.z,
      o: candidate.o,
      st: stage,
      v: view,
    };
  } catch {
    return null;
  }
}

/* -------------------------------- component ------------------------------- */

export default function Workbench() {
  const [sql, setSql] = useState(INITIAL_INPUT.sqlQuery);
  const [schemaName, setSchemaName] = useState(INITIAL_INPUT.schemaName);
  const [workMem, setWorkMem] = useState(INITIAL_INPUT.workMemMb);
  const [zipf, setZipf] = useState(INITIAL_INPUT.zipfSkew);
  const [objective, setObjective] = useState<ForgeObjective>(INITIAL_INPUT.objective);

  const [stage, setStage] = useState<Stage>(1);
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [progress, setProgress] = useState(0.18);
  const [autoplay, setAutoplay] = useState(false);
  const [activePreset, setActivePreset] = useState<string | null>(INITIAL_PRESET?.id ?? null);
  const [copied, setCopied] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  const deferredSql = useDeferredValue(sql);

  const computed = useMemo<{ result: ForgeSimulationResult | null; error: string | null }>(() => {
    try {
      const result = runQueryForgeSimulation({
        sqlQuery: deferredSql,
        schemaName,
        workMemMb: workMem,
        zipfSkew: zipf,
        objective,
      });
      return { result, error: null };
    } catch (error) {
      return { result: null, error: error instanceof Error ? error.message : 'Simulation failed.' };
    }
  }, [deferredSql, schemaName, workMem, zipf, objective]);

  const fallbackResult = useMemo(() => runQueryForgeSimulation(INITIAL_INPUT), []);
  const [lastGood, setLastGood] = useState<ForgeSimulationResult>(fallbackResult);
  const result = computed.result ?? lastGood;

  useEffect(() => {
    if (computed.result) setLastGood(computed.result);
  }, [computed.result]);

  // Hydrate a shared session from the URL hash.
  useEffect(() => {
    const shared = decodeShare(window.location.hash);
    if (!shared) return;
    if (shared.q) setSql(shared.q);
    if (shared.s) setSchemaName(shared.s);
    if (typeof shared.w === 'number') setWorkMem(shared.w);
    if (typeof shared.z === 'number') setZipf(shared.z);
    if (shared.o) setObjective(shared.o);
    if (shared.st) setStage(shared.st);
    if (shared.v) setViewMode(shared.v);
    setActivePreset(null);
  }, []);

  // Autoplay drives the Stage 5 replay clock.
  useEffect(() => {
    if (!autoplay) return;
    let frame = 0;
    let previous = typeof performance !== 'undefined' ? performance.now() : 0;
    let accumulated = 0;
    const tick = (now: number): void => {
      const delta = Math.min(120, now - previous);
      previous = now;
      accumulated += delta;
      if (accumulated >= 33) {
        const step = accumulated / 9200;
        accumulated = 0;
        setProgress((value) => {
          const next = value + step;
          return next >= 1 ? 0 : next;
        });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [autoplay]);

  const applyPreset = useCallback((presetId: string) => {
    const preset = PRESET_QUERIES.find((candidate) => candidate.id === presetId);
    if (!preset) return;
    const input = presetToInput(preset);
    setSql(input.sqlQuery);
    setSchemaName(input.schemaName);
    setWorkMem(input.workMemMb);
    setZipf(input.zipfSkew);
    setObjective(input.objective);
    setActivePreset(preset.id);
    setStage(1);
    setProgress(0.18);
    setAutoplay(false);
    setControlsOpen(false);
  }, []);

  const selectStage = useCallback((next: Stage) => {
    setStage(next);
    if (next === 5) setProgress(0.12);
    setAutoplay(false);
  }, []);

  const share = useCallback(async () => {
    const payload: ShareState = {
      q: sql,
      s: schemaName,
      w: workMem,
      z: zipf,
      o: objective,
      st: stage,
      v: viewMode,
    };
    const hash = `#q=${encodeURIComponent(JSON.stringify(payload))}`;
    const url = `${window.location.origin}${window.location.pathname}${hash}`;
    window.history.replaceState(null, '', hash);
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt('Copy your session link', url);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2200);
  }, [sql, schemaName, workMem, zipf, objective, stage, viewMode]);

  const closeDrawers = useCallback(() => {
    setControlsOpen(false);
    setInspectorOpen(false);
  }, []);

  const memPct = ((workMem - 4) / 508) * 100;
  const zipfPct = (zipf / 2) * 100;
  const morph = result.executionTimeline.adaptiveMorphEvent;
  const scrubMs = Math.round(progress * 1500);
  const currentSample = result.executionTimeline.samples[
    Math.min(19, Math.max(0, Math.round(progress * 19)))
  ];

  const guided = useMemo(() => {
    switch (stage) {
      case 2:
        return (
          <>
            <b>{result.logicalRewrite.movements.length} predicates</b> slid below their joins and{' '}
            <b>{result.logicalRewrite.projection.length} projections</b> pruned{' '}
            {result.logicalRewrite.projection.reduce((total, entry) => total + entry.pruned.length, 0)} columns. The
            pipeline drops <b>{fmtRows(result.logicalRewrite.rowsEliminated)}</b> tuples (
            {result.logicalRewrite.selectivityLiftPct}% fewer) and the pipe radius shrinks from{' '}
            {result.logicalRewrite.pipeRadiusBefore} to {result.logicalRewrite.pipeRadiusAfter}.
          </>
        );
      case 3:
        return (
          <>
            Independence predicts <b>{fmtRows(result.cardinality.naiveEstimateRows)}</b> rows; warped histograms + MCV
            lists + fanout say <b>{fmtRows(result.cardinality.forgedEstimateRows)}</b>. That is a{' '}
            <b>{result.cardinality.qError}x q-error</b> the naive planner never sees. Hot buckets carry{' '}
            {(result.cardinality.hotBucketShare * 100).toFixed(0)}% of the mass.
          </>
        );
      case 4:
        return (
          <>
            DP pruned <b>{result.dpAndTerrain.plansPruned}</b> alternatives across{' '}
            {result.dpAndTerrain.dpStatesExplored} subset states and chose{' '}
            <b>{result.dpAndTerrain.chosenPlan.joinOrder.join(' → ')}</b>. <b>{result.dpAndTerrain.cliffCount}</b>{' '}
            selectivity cells are cliffs; the robust plan holds work_mem in{' '}
            {result.dpAndTerrain.adaptiveMargin.safeZonePct}% of the plane.
          </>
        );
      case 5:
        return (
          <>
            The replay streams {fmtRows(result.executionTimeline.totals.rows)} tuples. At{' '}
            <b>{morph.atMs} ms</b> the runtime detects {morph.driftFactor}x cardinality drift and hot-swaps{' '}
            {morph.fromOperator} → {morph.toOperator}, avoiding an estimated{' '}
            <b>{fmtMs(morph.costAvoidedMs)}</b> of spill-thrashing work.
          </>
        );
      default:
        return (
          <>
            Parsed <b>{result.ast.relations.length} relations</b>, {result.ast.joins.length} joins and{' '}
            {result.ast.predicates.length} predicates into a left-deep algebra tree. Keyword blocks fly along the
            splines and weld onto their operators; every node is positioned in 3D for the next stage.
          </>
        );
    }
  }, [stage, result, morph]);

  const planDetails = result.dpAndTerrain.chosenPlan;
  const costModel = result.dpAndTerrain.costModel;
  const memory = result.dpAndTerrain.memory;

  return (
    <div className="qf-app">
      {/* ------------------------------- top bar ------------------------------ */}
      <header className="qf-topbar">
        <div className="qf-brand">
          <div className="qf-brand-mark">QF</div>
          <div className="qf-brand-text">
            <span className="qf-brand-title">QUERYFORGE // CBO WORKBENCH</span>
            <span className="qf-brand-sub">Adversarial plan studio</span>
          </div>
        </div>

        <div className="qf-presets" role="tablist" aria-label="Preset scenarios">
          {PRESET_QUERIES.map((preset) => (
            <button
              key={preset.id}
              type="button"
              role="tab"
              aria-selected={activePreset === preset.id}
              className="qf-pill"
              data-active={activePreset === preset.id}
              title={`${preset.name} — ${preset.showcase}`}
              onClick={() => applyPreset(preset.id)}
            >
              <span className="qf-pill-dot" style={{ background: activePreset === preset.id ? '#fff' : '#2563EB' }} />
              {preset.name.replace(/ — .*$/, '')}
            </button>
          ))}
        </div>

        <div className="qf-topbar-spacer" />

        <button
          type="button"
          className="qf-pill qf-drawer-toggle"
          data-for="controls"
          onClick={() => setControlsOpen((open) => !open)}
        >
          SQL
        </button>
        <button
          type="button"
          className="qf-pill qf-drawer-toggle"
          data-for="inspector"
          onClick={() => setInspectorOpen((open) => !open)}
        >
          X-Ray
        </button>

        <div className="qf-toggle" role="group" aria-label="Plan view mode">
          {(
            [
              { id: 'naive', label: 'Naive', tone: 'naive' },
              { id: 'split', label: 'Split Battle', tone: 'split' },
              { id: 'forged', label: 'QueryForge', tone: 'forged' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              data-active={viewMode === mode.id}
              data-tone={mode.tone}
              onClick={() => setViewMode(mode.id)}
            >
              {mode.label}
            </button>
          ))}
        </div>

        <button type="button" className="qf-cta" data-copied={copied} onClick={() => void share()}>
          <span aria-hidden>{copied ? '✓' : '↗'}</span>
          <span>{copied ? 'Link copied' : 'Share session'}</span>
        </button>
      </header>

      <div className="qf-backdrop" data-open={controlsOpen || inspectorOpen} onClick={closeDrawers} />

      {/* --------------------------------- body ------------------------------- */}
      <div className="qf-body">
        {/* left: controls */}
        <aside className="qf-panel qf-panel--controls" data-open={controlsOpen}>
          <div className="qf-panel-head">
            <span className="qf-panel-title">Query &amp; Knobs</span>
            <button
              type="button"
              className="qf-pill qf-drawer-toggle"
              data-for="controls"
              onClick={closeDrawers}
              style={{ height: 26, padding: '0 9px' }}
            >
              Close
            </button>
          </div>
          <div className="qf-panel-body">
            <div className="qf-field">
              <div className="qf-label">
                <span>SQL editor</span>
                <b>{(deferredSql.match(/\b(select|from|join|where|group)\b/gi) ?? []).length} clauses</b>
              </div>
              <textarea
                className="qf-editor"
                data-invalid={computed.error !== null}
                spellCheck={false}
                value={sql}
                onChange={(event) => {
                  setSql(event.target.value);
                  setActivePreset(null);
                }}
                aria-label="SQL query"
              />
              {computed.error ? (
                <div className="qf-warning" style={{ marginTop: 8 }}>
                  <span>!</span>
                  <span>{computed.error}</span>
                </div>
              ) : null}
            </div>

            <div className="qf-field">
              <div className="qf-label">
                <span>Schema</span>
                <b>{result.ast.relations.length} tables in scope</b>
              </div>
              <select
                className="qf-select"
                value={schemaName}
                onChange={(event) => {
                  setSchemaName(event.target.value);
                  setActivePreset(null);
                }}
                aria-label="Catalog schema"
              >
                {CATALOG_SCHEMAS.map((schema) => (
                  <option key={schema.key} value={schema.name}>
                    {schema.name}
                  </option>
                ))}
              </select>
              <p className="qf-hint" style={{ marginTop: 6 }}>
                {result.schema.benchmark} · {result.schema.description.slice(0, 116)}…
              </p>
            </div>

            <div className="qf-divider" />

            <div className="qf-field">
              <div className="qf-label">
                <span>work_mem</span>
                <b>{workMem} MB</b>
              </div>
              <input
                className="qf-range"
                type="range"
                min={4}
                max={512}
                step={4}
                value={workMem}
                onChange={(event) => setWorkMem(Number(event.target.value))}
                style={{ '--fill': `${memPct}%` } as CSSProperties}
                aria-label="work_mem megabytes"
              />
              <div className="qf-range-scale">
                <span>4 MB</span>
                <span>512 MB</span>
              </div>
              <p className="qf-hint">
                Peak hash build {memory.peakHashMb.toFixed(2)} MB · {memory.batches} batch
                {memory.batches === 1 ? '' : 'es'} · {memory.utilPct}% utilised.
              </p>
            </div>

            <div className="qf-field">
              <div className="qf-label">
                <span>Data skew (Zipf α)</span>
                <b>{zipf.toFixed(1)}</b>
              </div>
              <input
                className="qf-range"
                type="range"
                min={0}
                max={2}
                step={0.1}
                value={zipf}
                onChange={(event) => setZipf(Number(event.target.value))}
                style={{ '--fill': `${zipfPct}%` } as CSSProperties}
                aria-label="Zipf skew alpha"
              />
              <div className="qf-range-scale">
                <span>α 0.0 · uniform</span>
                <span>α 2.0 · hostile</span>
              </div>
              <p className="qf-hint">
                Warps every histogram bucket by base^(1+α) before selectivity integration.
              </p>
            </div>

            <div className="qf-field">
              <div className="qf-label">
                <span>Objective</span>
                <b>{result.dpAndTerrain.weights.label}</b>
              </div>
              <div className="qf-seg" role="group" aria-label="Optimization objective">
                {OBJECTIVES.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    data-active={objective === option.id}
                    onClick={() => setObjective(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <p className="qf-hint">
                Weights · latency {result.dpAndTerrain.weights.latency}× · energy{' '}
                {result.dpAndTerrain.weights.energy}× · spill {result.dpAndTerrain.weights.spill}×.
              </p>
            </div>

            <div className="qf-divider" />

            <div className="qf-field">
              <div className="qf-label">
                <span>Engine</span>
                <b>v{result.engineVersion}</b>
              </div>
              <p className="qf-hint">
                Deterministic simulation · {result.ast.nodeCount} algebra nodes · {result.dpAndTerrain.dpSubsetsConsidered}{' '}
                DP subsets retained · 5-stage pipeline.
              </p>
            </div>

            {result.diagnostics.length > 0 ? (
              <div className="qf-warning">
                <span>!</span>
                <span>
                  {result.diagnostics.length} advisory note{result.diagnostics.length === 1 ? '' : 's'}:{' '}
                  {result.diagnostics[0]?.message}
                </span>
              </div>
            ) : null}
          </div>
        </aside>

        {/* center: canvas */}
        <section className="qf-canvas-card" aria-label="3D plan studio">
          <div className="qf-canvas">
            <ForgeCanvas
              result={result}
              activeStage={stage}
              timelineProgress={stage === 5 ? progress : 0.18}
              viewMode={viewMode}
            />
            <div className="qf-canvas-overlay">
              <div className="qf-canvas-top">
                <div className="qf-stage-chip">
                  <strong>0{stage}</strong>
                  <span>{STAGES[stage - 1]?.title}</span>
                </div>
                <div className="qf-stage-chip" style={{ gap: 8 }}>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 10, letterSpacing: '0.1em', color: '#475569' }}>
                    {viewMode.toUpperCase()}
                  </span>
                  <span style={{ color: '#CBD5E1' }}>|</span>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: '#0F172A' }}>
                    {fmtMs(result.summary.forgedCostMs)} vs {fmtMs(result.summary.naiveCostMs)}
                  </span>
                </div>
              </div>

              <div className="qf-canvas-legend">
                <span className="qf-legend-item">
                  <i className="qf-legend-dot" style={{ background: '#DC2626' }} /> Naive / spill / cliff
                </span>
                <span className="qf-legend-item">
                  <i className="qf-legend-dot" style={{ background: '#2563EB' }} /> Forged optimal path
                </span>
                <span className="qf-legend-item">
                  <i className="qf-legend-dot" style={{ background: '#EA580C' }} /> Morph / DP search
                </span>
                <span className="qf-legend-item">
                  <i className="qf-legend-dot" style={{ background: '#059669' }} /> Verified safe bounds
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* right: inspector */}
        <aside className="qf-panel qf-panel--inspector" data-open={inspectorOpen}>
          <div className="qf-panel-head">
            <span className="qf-panel-title">X-Ray Inspector</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span
                className="qf-pill"
                style={{
                  height: 24,
                  padding: '0 9px',
                  color: result.summary.verdict === 'forged-dominates' ? '#059669' : '#475569',
                  borderColor: result.summary.verdict === 'forged-dominates' ? '#A7F3D0' : '#CBD5E1',
                }}
              >
                {result.summary.verdict.replace(/-/g, ' ')}
              </span>
              <button
                type="button"
                className="qf-pill qf-drawer-toggle"
                data-for="inspector"
                onClick={closeDrawers}
                style={{ height: 24, padding: '0 9px' }}
              >
                Close
              </button>
            </span>
          </div>
          <div className="qf-panel-body">
            <div className="qf-compare">
              <div className="qf-compare-side">
                <div className="qf-compare-kicker" style={{ color: '#DC2626' }}>
                  Naive
                </div>
                <div className="qf-compare-value" style={{ color: '#DC2626' }}>
                  {fmtMs(result.summary.naiveCostMs)}
                </div>
                <div className="qf-hint">est. {fmtMs(result.summary.naiveEstimatedCostMs)}</div>
              </div>
              <div className="qf-compare-arrow" aria-hidden>
                →
              </div>
              <div className="qf-compare-side" style={{ textAlign: 'right' }}>
                <div className="qf-compare-kicker" style={{ color: '#2563EB' }}>
                  Forged
                </div>
                <div className="qf-compare-value" style={{ color: '#2563EB' }}>
                  {fmtMs(result.summary.forgedCostMs)}
                </div>
                <div className="qf-hint">{result.summary.speedupX.toFixed(2)}× faster</div>
              </div>
            </div>

            <div className="qf-metric-grid">
              <div className="qf-metric" data-tone="orange">
                <div className="qf-metric-label">Q-error (naive)</div>
                <div className="qf-metric-value">
                  {result.summary.qErrorNaive.toFixed(1)}
                  <small>×</small>
                </div>
                <div className="qf-meter">
                  <span
                    style={{
                      width: `${Math.min(100, Math.log10(result.summary.qErrorNaive + 1) * 40)}%`,
                      background: '#EA580C',
                    }}
                  />
                </div>
              </div>

              <div className="qf-metric" data-tone="crimson">
                <div className="qf-metric-label">Disk spill saved</div>
                <div className="qf-metric-value">
                  {result.summary.spillSavedMb.toFixed(1)}
                  <small>MB</small>
                </div>
                <div className="qf-hint">
                  naive {result.executionTimeline.totals.naiveSpillMb.toFixed(1)} · forged{' '}
                  {result.executionTimeline.totals.spillMb.toFixed(1)}
                </div>
              </div>

              <div className="qf-metric" data-tone="cobalt">
                <div className="qf-metric-label">DP states pruned</div>
                <div className="qf-metric-value">
                  {result.dpAndTerrain.plansPruned}
                  <small>plans</small>
                </div>
                <div className="qf-hint">
                  {result.summary.dpStatesExplored} states · {result.dpAndTerrain.joinAlternativesEvaluated} alternatives
                </div>
              </div>

              <div className="qf-metric" data-tone="emerald">
                <div className="qf-metric-label">Q-error reduction</div>
                <div className="qf-metric-value">
                  {result.summary.qErrorReductionPct.toFixed(0)}
                  <small>%</small>
                </div>
                <div className="qf-meter">
                  <span style={{ width: `${result.summary.qErrorReductionPct}%`, background: '#059669' }} />
                </div>
              </div>
            </div>

            <div>
              <div className="qf-subhead" style={{ marginBottom: 6 }}>
                Formula breakdown
              </div>
              <div className="qf-formula">
                <div>
                  <b>cost</b> = Σ child + pages·{costModel.seqPageCost.toFixed(1)} + rows·{costModel.cpuTupleCost.toFixed(2)}
                </div>
                <div>
                  <b>hash</b> = build·0.02 + probe·0.012 + <span className="r">spill</span>
                </div>
                <div>
                  <span className="r">spill</span> = max(0, build_bytes − work_mem)
                </div>
                <div>
                  <span className="r">batches</span> = ⌈build_bytes / work_mem⌉ = <b>{memory.batches}</b>
                </div>
                <div>
                  <span className="o">re-read</span> = (batches−1) · probe_pages · 0.85
                </div>
                <div>
                  <span className="c">q_error</span> = max(est, actual) / min(est, actual) ={' '}
                  <b>{result.summary.qErrorNaive.toFixed(2)}</b>
                </div>
                <div>
                  <span className="e">latency</span> = cost · {costModel.msPerCostUnit} ms
                </div>
              </div>
            </div>

            <div>
              <div className="qf-subhead" style={{ marginBottom: 6 }}>
                Chosen plan
              </div>
              <div className="qf-formula" style={{ whiteSpace: 'pre' }}>{planDetails.planText}</div>
            </div>

            <div>
              <div className="qf-subhead" style={{ marginBottom: 6 }}>
                Why it wins
              </div>
              <ul className="qf-list">
                {result.summary.narrative.map((line, index) => (
                  <li key={`narrative-${index}`}>
                    <span className="qf-list-mark" style={{ background: index === 0 ? '#DC2626' : '#2563EB' }} />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <div className="qf-subhead" style={{ marginBottom: 6 }}>
                Fragility envelope
              </div>
              <div className="qf-formula">
                <div>
                  cliffs detected · <b>{result.dpAndTerrain.cliffCount}</b> / 576 cells
                </div>
                <div>
                  max cliff delta · <b>{fmtMs(result.dpAndTerrain.maxCliffDeltaMs)}</b> (
                  {result.dpAndTerrain.maxCliffRatio.toFixed(2)}×)
                </div>
                <div>
                  work_mem safe zone · <b>{result.dpAndTerrain.adaptiveMargin.safeZonePct}%</b>
                </div>
                <div>
                  peak hash · <b>{fmtBytes(memory.peakHashBytes)}</b> of {workMem} MB
                </div>
              </div>
            </div>

            {result.diagnostics.length > 0 ? (
              <div>
                <div className="qf-subhead" style={{ marginBottom: 6 }}>
                  Diagnostics
                </div>
                <ul className="qf-list">
                  {result.diagnostics.slice(0, 4).map((diagnostic, index) => (
                    <li key={`diag-${index}`}>
                      <span className="qf-list-mark" style={{ background: diagnostic.level === 'warn' ? '#EA580C' : '#2563EB' }} />
                      <span>{diagnostic.message}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </aside>
      </div>

      {/* --------------------------------- dock ------------------------------- */}
      <footer className="qf-dock">
        <div className="qf-dock-row">
          <div className="qf-stepper" role="tablist" aria-label="Pipeline stage">
            {STAGES.map((item, index) => (
              <div key={item.index} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                {index > 0 ? <span className="qf-step-sep" aria-hidden /> : null}
                <button
                  type="button"
                  role="tab"
                  aria-selected={stage === item.index}
                  className="qf-step"
                  data-active={stage === item.index}
                  data-complete={stage > item.index}
                  onClick={() => selectStage(item.index)}
                  title={item.title}
                >
                  <span className="qf-step-index">{`0${item.index}`}</span>
                  <span className="qf-step-label">{item.label}</span>
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            className="qf-play"
            data-active={autoplay}
            onClick={() => {
              setStage(5);
              setAutoplay((value) => !value);
            }}
            aria-pressed={autoplay}
          >
            <span aria-hidden>{autoplay ? '❚❚' : '▶'}</span>
            {autoplay ? 'Pause replay' : 'Auto-play'}
          </button>

          <div className="qf-scrub">
            <span className="qf-scrub-meta">t {scrubMs} ms</span>
            <div className="qf-scrub-track">
              <input
                className="qf-range"
                type="range"
                min={0}
                max={1500}
                step={25}
                value={scrubMs}
                onChange={(event) => {
                  setAutoplay(false);
                  setStage(5);
                  setProgress(Number(event.target.value) / 1500);
                }}
                style={{ '--fill': `${progress * 100}%` } as CSSProperties}
                aria-label="Execution timeline"
              />
              <span
                className="qf-scrub-markerline"
                style={{ left: `${morph.progress * 100}%` }}
                title={`Morph at ${morph.atMs} ms`}
              />
            </div>
            <span className="qf-scrub-meta" style={{ textAlign: 'right' }}>
              morph {morph.atMs} ms
            </span>
          </div>

          <span
            className="qf-pill"
            style={{
              height: 30,
              cursor: 'default',
              borderColor: currentSample?.spilled ? '#FECACA' : '#A7F3D0',
              color: currentSample?.spilled ? '#DC2626' : '#059669',
            }}
          >
            <i
              className="qf-legend-dot"
              style={{ background: currentSample?.spilled ? '#DC2626' : '#059669' }}
            />
            {currentSample?.activeOperator ?? 'Seq Scan'} · {Math.round(currentSample?.memoryFillPct ?? 0)}% mem
          </span>
        </div>

        <div className="qf-guide">
          <span className="qf-guide-tag">GUIDED</span>
          <p>{guided}</p>
        </div>
      </footer>
    </div>
  );
}
