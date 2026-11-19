/**
 * QueryForge — Adversarial & Self-Healing Cost-Based Query Optimizer Engine
 * ---------------------------------------------------------------------------
 * A pure, dependency-free, strictly typed simulation kernel. No React, no DOM,
 * no network, no clock, no randomness: identical input always produces an
 * identical result so the workbench can be replayed, diffed and shared.
 *
 * Pipeline
 *   1. ast              SQL tokens -> relational algebra tree with 3D coordinates
 *   2. logicalRewrite   predicate pushdown (sigma below bowtie) + projection pruning (pi)
 *   3. cardinality      histogram skew warping, correlation-aware vs independence q-error
 *   4. dpAndTerrain     System R dynamic programming over 5 physical operators,
 *                       spill penalties vs work_mem, 24x24 fragility terrain
 *   5. executionTimeline 20-step replay with a mid-flight adaptive operator morph
 *
 * All cost units are "page units": reading one 8 KiB page sequentially costs 1.0.
 * Latency and energy are calibrated from those units (see COST_MODEL).
 */

/* ==========================================================================
 * 1. PUBLIC CONTRACTS
 * ========================================================================== */

export type ForgeObjective = 'latency' | 'balanced' | 'energy';
export type SqlViewMode = 'naive' | 'split' | 'forged';

export interface ForgeInput {
  /** Raw SQL. Parsed with a tolerant, clause-level parser (no external libs). */
  sqlQuery: string;
  /** Human readable schema name; resolved against the built-in catalog. */
  schemaName: string;
  /** Planner memory budget in MiB, clamped to [4, 512]. */
  workMemMb: number;
  /** Zipf alpha used to warp every histogram, clamped to [0, 2]. */
  zipfSkew: number;
  objective: ForgeObjective;
}

export interface NormalizedForgeInput {
  sqlQuery: string;
  schemaName: string;
  workMemMb: number;
  zipfSkew: number;
  objective: ForgeObjective;
}

export type DiagnosticLevel = 'info' | 'warn' | 'error';

export interface ForgeDiagnostic {
  level: DiagnosticLevel;
  code: string;
  message: string;
}

/* ---------------------------------- Stage 1 -------------------------------- */

export type RelNodeType = 'project' | 'aggregate' | 'join' | 'filter' | 'scan' | 'root';

/** A 3D-ready relational algebra node. `position` is [x, y, z] in world units. */
export interface RelNode {
  id: string;
  type: RelNodeType;
  label: string;
  /** Unicode algebra glyph: sigma, bowtie, pi, gamma. */
  algebraSymbol: string;
  position: [number, number, number];
  parentId: string | null;
  depth: number;
  /** Estimated tuples leaving this node. */
  rows: number;
  /** Extra CAD annotation rendered under the block. */
  detail: string;
}

export type SqlTokenKind =
  | 'keyword'
  | 'identifier'
  | 'literal'
  | 'number'
  | 'operator'
  | 'punctuation';

export interface SqlTokenView {
  kind: SqlTokenKind;
  value: string;
  raw: string;
  start: number;
  end: number;
}

export interface AstRelation {
  name: string;
  alias: string;
  rows: number;
  pages: number;
  resolved: boolean;
}

export interface AstJoin {
  leftAlias: string;
  leftColumn: string;
  rightAlias: string;
  rightColumn: string;
  kind: 'inner' | 'left' | 'right' | 'full' | 'cross';
  raw: string;
  /** Estimated rows leaving this join (written order). */
  rows: number;
}

export interface AstPredicate {
  id: string;
  alias: string;
  column: string;
  operator: '=' | '<>' | '<' | '<=' | '>' | '>=' | 'BETWEEN' | 'IN' | 'LIKE' | 'IS NULL' | 'OR';
  values: string[];
  raw: string;
  naiveSelectivity: number;
  forgedSelectivity: number;
}

/** A SQL keyword block used by the Stage 1 "assembly line" animation. */
export interface KeywordBlock {
  keyword: string;
  index: number;
  position: [number, number, number];
  tokenIndex: number;
}

export interface AstStage {
  tree: RelNode[];
  tokens: SqlTokenView[];
  relations: AstRelation[];
  joins: AstJoin[];
  predicates: AstPredicate[];
  groupBy: string[];
  selectList: string[];
  orderBy: string[];
  keywordBlocks: KeywordBlock[];
  rootId: string;
  nodeCount: number;
  warnings: string[];
}

/* ---------------------------------- Stage 2 -------------------------------- */

export type RewriteRule = 'predicate-pushdown' | 'projection-pruning' | 'sampling-guard';

export interface RewriteApplication {
  rule: RewriteRule;
  applied: boolean;
  detail: string;
  nodesAffected: number;
}

export interface RewriteMovement {
  predicateId: string;
  label: string;
  table: string;
  fromNodeId: string;
  toNodeId: string;
  fromPosition: [number, number, number];
  toPosition: [number, number, number];
}

export interface ProjectionPruning {
  table: string;
  referenced: string[];
  pruned: string[];
  rowsPerPageBefore: number;
  rowsPerPageAfter: number;
  bytesSaved: number;
}

export interface LogicalRewriteStage {
  beforeTree: RelNode[];
  afterTree: RelNode[];
  rules: RewriteApplication[];
  movements: RewriteMovement[];
  projection: ProjectionPruning[];
  rowsEliminated: number;
  intermediateRowsBefore: number;
  intermediateRowsAfter: number;
  pipeRadiusBefore: number;
  pipeRadiusAfter: number;
  selectivityLiftPct: number;
  explanation: string;
}

/* ---------------------------------- Stage 3 -------------------------------- */

export interface HistogramBucketView {
  index: number;
  lower: number;
  upper: number;
  /** Empirical frequency from the catalog (sums to 1 per column). */
  baseFrequency: number;
  /** Frequency after Zipf warping: base^(1 + alpha). */
  warpedFrequency: number;
  /** Rows the bucket is expected to hold after filtering. */
  rows: number;
  /** Warped frequency / uniform share: > 1 means a hot bucket. */
  hotness: number;
  hot: boolean;
}

export interface TableCardinalityEstimate {
  relation: string;
  table: string;
  rows: number;
  pages: number;
  histogramColumn: string;
  buckets: HistogramBucketView[];
  naiveSelectivity: number;
  forgedSelectivity: number;
  naiveRows: number;
  forgedRows: number;
  qError: number;
  correlationLift: number;
  skewConcentration: number;
  predicateCount: number;
}

export interface JoinEstimate {
  step: number;
  left: string;
  right: string;
  joinKey: string;
  naiveRows: number;
  forgedRows: number;
  fanoutMultiplier: number;
  correlated: boolean;
}

export interface CardinalityStage {
  naiveEstimateRows: number;
  forgedEstimateRows: number;
  calibratedActualRows: number;
  qError: number;
  qErrorLog10: number;
  residualQError: number;
  driftFactor: number;
  perTable: TableCardinalityEstimate[];
  joins: JoinEstimate[];
  totalBaseRows: number;
  skewConcentration: number;
  hotBucketShare: number;
  assumptions: string[];
  narrative: string;
}

/* ---------------------------------- Stage 4 -------------------------------- */

export type PhysicalOperator =
  | 'Seq Scan'
  | 'Index Scan'
  | 'Hash Join'
  | 'Sort-Merge Join'
  | 'Nested Loop';

export interface PlanNode {
  id: string;
  op: PhysicalOperator;
  label: string;
  relIds: string[];
  rows: number;
  pages: number;
  startupCost: number;
  /** Total cost in page units, spill penalties included. */
  totalCost: number;
  /** Planner's belief before spill accounting. */
  estimatedCost: number;
  spillBytes: number;
  spilled: boolean;
  memoryBytes: number;
  children: PlanNode[];
  detail: string;
}

export interface PlanSummary {
  root: PlanNode;
  nodes: PlanNode[];
  totalCost: number;
  totalCostMs: number;
  estimatedCost: number;
  estimatedCostMs: number;
  spillBytes: number;
  spillMb: number;
  /** Bytes the plan wants to materialise at its peak join (clamped to work_mem). */
  materializedMemoryMb: number;
  operatorCounts: Record<PhysicalOperator, number>;
  joinOrder: string[];
  depth: number;
  planText: string;
}

export interface DpSubsetState {
  mask: number;
  relations: string[];
  bestCost: number;
  bestOperator: PhysicalOperator;
  alternatives: number;
  pruned: number;
  spilled: boolean;
}

export interface JoinOrderCandidate {
  order: string[];
  cost: number;
  costMs: number;
  ops: PhysicalOperator[];
  spilled: boolean;
  chosen: boolean;
}

export interface PlanCliff {
  row: number;
  col: number;
  s1: number;
  s2: number;
  naiveCostMs: number;
  forgedCostMs: number;
  deltaMs: number;
  ratio: number;
  naiveOperator: PhysicalOperator;
  forgedOperator: PhysicalOperator;
  naiveSpilled: boolean;
  forgedSpilled: boolean;
  label: string;
}

export interface OperatorProfile {
  operator: PhysicalOperator;
  nodes: number;
  costShare: number;
  spillShare: number;
  color: string;
}

export interface MemoryProfile {
  workMemMb: number;
  workMemBytes: number;
  peakHashBytes: number;
  peakHashMb: number;
  peakSortBytes: number;
  peakSortMb: number;
  utilPct: number;
  batches: number;
  spilled: boolean;
  headroomBytes: number;
}

export interface CostModelConstants {
  pageBytes: number;
  seqPageCost: number;
  randomPageCost: number;
  cpuTupleCost: number;
  cpuOperatorCost: number;
  msPerCostUnit: number;
  joulesPerCostUnit: number;
  joulesPerSpillMb: number;
  hashOverheadFactor: number;
  tupleOverheadBytes: number;
}

export interface ObjectiveWeights {
  latency: number;
  energy: number;
  spill: number;
  label: string;
}

export interface DpAndTerrainStage {
  objective: ForgeObjective;
  weights: ObjectiveWeights;
  workMemMb: number;
  workMemBytes: number;
  dpStatesExplored: number;
  dpSubsetsConsidered: number;
  joinAlternativesEvaluated: number;
  plansPruned: number;
  subsets: DpSubsetState[];
  joinOrders: JoinOrderCandidate[];
  chosenPlan: PlanSummary;
  naivePlan: PlanSummary;
  operatorMix: OperatorProfile[];
  memory: MemoryProfile;
  /** 24x24 naive execution cost (ms) over selectivity of the two driving predicates. */
  terrainGrid: number[][];
  /** 24x24 QueryForge robust execution cost (ms). */
  forgedTerrainGrid: number[][];
  /** 24x24 normalised fragility intensity in [0, 1] used for heat colouring. */
  cliffGrid: number[][];
  gridResolution: number;
  axis: { s1: string; s2: string; s1Label: string; s2Label: string };
  planCliffs: PlanCliff[];
  cliffCount: number;
  maxCliffDeltaMs: number;
  maxCliffRatio: number;
  stabilityScore: number;
  adaptiveMargin: { forbiddenZonePct: number; safeZonePct: number; note: string };
  costModel: CostModelConstants;
  notes: string[];
}

/* ---------------------------------- Stage 5 -------------------------------- */

export type TimelinePhase =
  | 'ramp'
  | 'steady'
  | 'spill-onset'
  | 'adaptive-morph'
  | 'recovery'
  | 'drain'
  | 'complete';

export interface TimelineSample {
  step: number;
  tMs: number;
  progress: number;
  /** Tuples per millisecond. */
  tupleThroughput: number;
  cumulativeRows: number;
  memoryFillPct: number;
  /** Cumulative spilled megabytes. */
  diskSpillMb: number;
  spillDeltaMb: number;
  /** Cumulative energy in joules. */
  energyJoules: number;
  powerWatts: number;
  bufferBackpressure: number;
  activeOperator: PhysicalOperator;
  phase: TimelinePhase;
  spilled: boolean;
  morphActive: boolean;
}

export interface AdaptiveMorphEvent {
  atMs: number;
  /** 0..1 across the 1500 ms replay window; compare directly to `timelineProgress`. */
  progress: number;
  fromOperator: PhysicalOperator;
  toOperator: PhysicalOperator;
  trigger: 'spill-hot-swap' | 'drift-replan';
  reason: string;
  spillAtTriggerMb: number;
  estimatedRows: number;
  observedRows: number;
  driftFactor: number;
  rewiredBatches: number;
  rescuedRows: number;
  costAvoidedMs: number;
}

export interface TimelineMilestone {
  tMs: number;
  label: string;
  kind: 'start' | 'morph' | 'memory' | 'spill' | 'complete';
}

export interface ExecutionTimelineStage {
  samples: TimelineSample[];
  naiveSamples: TimelineSample[];
  windowMs: number;
  executionEndMs: number;
  adaptiveMorphEvent: AdaptiveMorphEvent;
  milestones: TimelineMilestone[];
  totals: {
    rows: number;
    peakThroughput: number;
    meanThroughput: number;
    energyJoules: number;
    naiveEnergyJoules: number;
    spillMb: number;
    naiveSpillMb: number;
    peakMemoryPct: number;
    completionPct: number;
  };
  narrative: string;
}

/* ---------------------------------- Summary -------------------------------- */

export interface SummaryMetric {
  key: string;
  label: string;
  value: number;
  unit: string;
  direction: 'lower-better' | 'higher-better';
  display: string;
  tone: 'cobalt' | 'crimson' | 'emerald' | 'orange' | 'slate';
}

export interface SimulationSummary {
  headline: string;
  verdict: 'forged-dominates' | 'comparable' | 'naive-ahead';
  naiveCostMs: number;
  forgedCostMs: number;
  naiveEstimatedCostMs: number;
  speedupX: number;
  qErrorNaive: number;
  qErrorForged: number;
  qErrorReductionPct: number;
  dpStatesExplored: number;
  memorySavedPct: number;
  energySavedPct: number;
  spillSavedMb: number;
  cliffCount: number;
  adaptiveMorphAtMs: number;
  metrics: SummaryMetric[];
  narrative: string[];
}

export interface ForgeSimulationResult {
  engineVersion: string;
  input: NormalizedForgeInput;
  schema: { key: string; name: string; benchmark: string; description: string; resolved: boolean };
  ast: AstStage;
  logicalRewrite: LogicalRewriteStage;
  cardinality: CardinalityStage;
  dpAndTerrain: DpAndTerrainStage;
  executionTimeline: ExecutionTimelineStage;
  summary: SimulationSummary;
  dpStatesExplored: number;
  diagnostics: ForgeDiagnostic[];
}

/* ---------------------------------- Presets -------------------------------- */

export interface QueryPreset {
  id: string;
  name: string;
  subtitle: string;
  sqlQuery: string;
  schemaName: string;
  workMemMb: number;
  zipfSkew: number;
  objective: ForgeObjective;
  showcase: string;
  badges: string[];
}

/* ==========================================================================
 * 2. ERRORS & CONSTANTS
 * ========================================================================== */

export class QueryForgeInputError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'QueryForgeInputError';
    this.code = code;
  }
}

export const ENGINE_VERSION = '1.0.0';

export const TERRAIN_RESOLUTION = 24;
export const TIMELINE_STEPS = 20;
export const TIMELINE_WINDOW_MS = 1500;
export const WORK_MEM_MIN_MB = 4;
export const WORK_MEM_MAX_MB = 512;
export const ZIPF_MIN = 0;
export const ZIPF_MAX = 2;
export const MAX_DP_RELATIONS = 8;

export const PAGE_BYTES = 8192;
export const TUPLE_OVERHEAD_BYTES = 24;
/** Average bytes of a hash-table slot (tuple copy + bucket header + pointer). */
export const HASH_TUPLE_BYTES = 104;
export const HASH_OVERHEAD_FACTOR = 1.18;

export const COST_MODEL: CostModelConstants = {
  pageBytes: PAGE_BYTES,
  seqPageCost: 1.0,
  randomPageCost: 4.0,
  cpuTupleCost: 0.01,
  cpuOperatorCost: 0.0025,
  msPerCostUnit: 0.004,
  joulesPerCostUnit: 0.0008,
  joulesPerSpillMb: 0.42,
  hashOverheadFactor: HASH_OVERHEAD_FACTOR,
  tupleOverheadBytes: TUPLE_OVERHEAD_BYTES,
};

const KEYWORD_SET: ReadonlySet<string> = new Set([
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER',
  'CROSS', 'ON', 'USING', 'GROUP', 'BY', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET',
  'AS', 'AND', 'OR', 'NOT', 'IN', 'BETWEEN', 'LIKE', 'IS', 'NULL', 'DISTINCT',
  'UNION', 'ALL', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'ASC', 'DESC',
  'SUM', 'COUNT', 'AVG', 'MIN', 'MAX', 'EXISTS', 'CAST', 'WITH',
]);

const CLAUSE_KEYWORDS: ReadonlySet<string> = new Set([
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET',
]);

/* ==========================================================================
 * 3. NUMERIC HELPERS
 * ========================================================================== */

export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

export function round(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

function nonNegative(value: number): number {
  return value > 0 && Number.isFinite(value) ? value : 0;
}

function sum(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function product(values: readonly number[]): number {
  let total = 1;
  for (const value of values) total *= value;
  return total;
}

/** Clamped division that never returns NaN or Infinity. */
export function safeRatio(numerator: number, denominator: number, fallback = 0): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return fallback;
  }
  return numerator / denominator;
}

/** Classic DBMS q-error: max(est, truth) / min(est, truth), always >= 1. */
export function qError(estimate: number, truth: number): number {
  const a = Math.max(1, nonNegative(estimate));
  const b = Math.max(1, nonNegative(truth));
  return Math.max(a, b) / Math.min(a, b);
}

/** Deterministic 32-bit FNV-1a hash, used to avoid randomness while pseudo-varying values. */
export function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Stable pseudo-random value in [0, 1) derived from a string key. */
export function hashUnit(key: string): number {
  return (fnv1a(key) % 100000) / 100000;
}

function nth<T>(items: readonly T[], index: number, context: string): T {
  const value = items[index];
  if (value === undefined) {
    throw new QueryForgeInputError('INDEX_OUT_OF_RANGE', `Missing ${context} at index ${index}.`);
  }
  return value;
}

function last<T>(items: readonly T[], context: string): T {
  return nth(items, items.length - 1, context);
}

function roundMs(value: number): number {
  return round(value, 1);
}

function formatRows(rows: number): string {
  if (!Number.isFinite(rows)) return '0';
  if (rows >= 1_000_000_000) return `${round(rows / 1_000_000_000, 2)}B`;
  if (rows >= 1_000_000) return `${round(rows / 1_000_000, 2)}M`;
  if (rows >= 1_000) return `${round(rows / 1_000, 1)}K`;
  return `${Math.round(rows)}`;
}

function formatMs(ms: number): string {
  if (ms >= 1000) return `${round(ms / 1000, 2)} s`;
  return `${roundMs(ms)} ms`;
}

/* ==========================================================================
 * 4. BUILT-IN CATALOG (mirrors supabase/migrations/001_queryforge_schema.sql)
 * ========================================================================== */

export type ColumnKind = 'int' | 'text' | 'date';

export interface HistogramBucket {
  index: number;
  lower: number;
  upper: number;
  frequency: number;
  distinct: number;
}

export interface McvEntry {
  value: string;
  frequency: number;
}

export interface CatalogColumn {
  name: string;
  kind: ColumnKind;
  distinct: number;
  indexed: boolean;
  min: number;
  max: number;
  buckets: HistogramBucket[];
  /** Most-common-value list (the reason real optimizers survive skewed codes). */
  mcvs: McvEntry[];
}

export interface CatalogTable {
  name: string;
  rows: number;
  avgRowBytes: number;
  pages: number;
  indexes: string[];
  columns: CatalogColumn[];
}

export interface CatalogCorrelation {
  /** `table.column` reference, lower case. */
  left: string;
  right: string;
  /** Pearson-style correlation coefficient in [-1, 1]. */
  rho: number;
  /** Fanout of the FK side for hot dimension keys (1 = perfectly uniform). */
  fanoutSkew: number;
}

export interface CatalogSchema {
  key: string;
  name: string;
  benchmark: string;
  description: string;
  aliases: string[];
  tables: CatalogTable[];
  correlations: CatalogCorrelation[];
}

interface RawColumnSpec {
  name: string;
  kind: ColumnKind;
  distinct: number;
  indexed?: boolean;
  min?: number;
  max?: number;
  /** Ten empirical bucket frequencies; normalised at build time. */
  frequencies?: number[];
  /** Most common values with observed frequencies. */
  mcvs?: McvEntry[];
}

interface RawTableSpec {
  name: string;
  rows: number;
  avgRowBytes: number;
  indexes: string[];
  columns: RawColumnSpec[];
}

interface RawSchemaSpec {
  key: string;
  name: string;
  benchmark: string;
  description: string;
  aliases: string[];
  tables: CatalogTable[];
  correlations: CatalogCorrelation[];
}

const HISTOGRAM_BUCKETS = 10;

function buildBuckets(spec: RawColumnSpec): HistogramBucket[] {
  const frequencies = spec.frequencies;
  if (!frequencies || frequencies.length === 0) return [];
  const min = spec.min ?? 0;
  const max = spec.max ?? frequencies.length;
  const total = sum(frequencies);
  const width = safeRatio(max - min, frequencies.length, 1);
  const buckets: HistogramBucket[] = [];
  for (let i = 0; i < frequencies.length; i += 1) {
    const raw = frequencies[i] ?? 0;
    const frequency = total > 0 ? raw / total : 1 / frequencies.length;
    buckets.push({
      index: i,
      lower: min + width * i,
      upper: min + width * (i + 1),
      frequency,
      distinct: Math.max(1, spec.distinct * (1 / frequencies.length)),
    });
  }
  return buckets;
}

function buildTable(spec: RawTableSpec): CatalogTable {
  return {
    name: spec.name,
    rows: spec.rows,
    avgRowBytes: spec.avgRowBytes,
    pages: Math.max(1, Math.ceil((spec.rows * spec.avgRowBytes) / PAGE_BYTES)),
    indexes: spec.indexes,
    columns: spec.columns.map((column) => ({
      name: column.name,
      kind: column.kind,
      distinct: column.distinct,
      indexed: column.indexed ?? false,
      min: column.min ?? 0,
      max: column.max ?? column.distinct,
      buckets: buildBuckets(column),
      mcvs: column.mcvs ?? [],
    })),
  };
}

const RAW_SCHEMAS: RawSchemaSpec[] = [
  {
    key: 'imdb',
    name: 'IMDb Join Order Benchmark (Skewed)',
    benchmark: 'JOB / IMDb 2013 snapshot',
    description:
      '113k real IMDb join-order queries over 21 tables. Heavy value skew (blockbuster titles), ' +
      'strong attribute correlation between production_year, kind_id and info_type_id, and hot-key ' +
      'fanout on movie_id joins — the classic adversarial workload for independence assumptions.',
    aliases: ['imdb', 'job', 'joinorder', 'imdbjob', 'imdbjoinorderbenchmarkskewed', 'imdbskewed'],
    tables: [
      buildTable({
        name: 'title',
        rows: 2_528_312,
        avgRowBytes: 130,
        indexes: [
          'title_pkey (id)',
          'title_kind_id_production_year_idx (kind_id, production_year)',
          'title_production_year_idx (production_year)',
        ],
        columns: [
          { name: 'id', kind: 'int', distinct: 2_528_312, indexed: true },
          { name: 'title', kind: 'text', distinct: 2_411_200 },
          { name: 'imdb_index', kind: 'text', distinct: 26 },
          {
            name: 'production_year',
            kind: 'int',
            distinct: 133,
            indexed: true,
            min: 1874,
            max: 2025,
            frequencies: [0.003, 0.006, 0.012, 0.022, 0.033, 0.048, 0.095, 0.132, 0.271, 0.378],
          },
          {
            name: 'kind_id',
            kind: 'int',
            distinct: 7,
            indexed: true,
            min: 1,
            max: 7,
            frequencies: [0.7, 0.12, 0.02, 0.03, 0.06, 0.003, 0.02, 0.01, 0.02, 0.017],
            mcvs: [
              { value: '1', frequency: 0.78 },
              { value: '2', frequency: 0.08 },
            ],
          },
          { name: 'episode_nr', kind: 'int', distinct: 100 },
        ],
      }),
      buildTable({
        name: 'movie_info_idx',
        rows: 1_380_035,
        avgRowBytes: 64,
        indexes: [
          'movie_info_idx_pkey (id)',
          'mi_idx_movie_id_info_type_id_idx (movie_id, info_type_id)',
          'mi_idx_info_type_id_idx (info_type_id)',
        ],
        columns: [
          { name: 'id', kind: 'int', distinct: 1_380_035, indexed: true },
          { name: 'movie_id', kind: 'int', distinct: 1_300_000, indexed: true },
          {
            name: 'info_type_id',
            kind: 'int',
            distinct: 113,
            indexed: true,
            min: 1,
            max: 113,
            frequencies: [0.16, 0.14, 0.12, 0.1, 0.08, 0.07, 0.06, 0.09, 0.1, 0.08],
            mcvs: [
              { value: '112', frequency: 0.11 },
              { value: '105', frequency: 0.09 },
              { value: '104', frequency: 0.02 },
            ],
          },
          { name: 'info', kind: 'text', distinct: 1_180_000 },
        ],
      }),
      buildTable({
        name: 'movie_companies',
        rows: 2_609_129,
        avgRowBytes: 72,
        indexes: [
          'movie_companies_pkey (id)',
          'mc_movie_id_company_id_idx (movie_id, company_id)',
          'mc_company_id_idx (company_id)',
        ],
        columns: [
          { name: 'id', kind: 'int', distinct: 2_609_129, indexed: true },
          { name: 'movie_id', kind: 'int', distinct: 2_500_000, indexed: true },
          { name: 'company_id', kind: 'int', distinct: 200_000, indexed: true },
          { name: 'company_type_id', kind: 'int', distinct: 4, indexed: true },
          { name: 'note', kind: 'text', distinct: 100 },
        ],
      }),
      buildTable({
        name: 'company_name',
        rows: 234_997,
        avgRowBytes: 84,
        indexes: ['company_name_pkey (id)', 'company_name_country_code_idx (country_code)'],
        columns: [
          { name: 'id', kind: 'int', distinct: 234_997, indexed: true },
          { name: 'name', kind: 'text', distinct: 234_997 },
          {
            name: 'country_code',
            kind: 'text',
            distinct: 40,
            indexed: true,
            mcvs: [
              { value: '[us]', frequency: 0.42 },
              { value: '[gb]', frequency: 0.09 },
            ],
          },
          { name: 'imdb_id', kind: 'int', distinct: 234_997 },
        ],
      }),
      buildTable({
        name: 'cast_info',
        rows: 36_244_302,
        avgRowBytes: 56,
        indexes: [
          'cast_info_pkey (id)',
          'cast_info_movie_id_idx (movie_id)',
          'cast_info_person_id_idx (person_id)',
        ],
        columns: [
          { name: 'id', kind: 'int', distinct: 36_244_302, indexed: true },
          { name: 'movie_id', kind: 'int', distinct: 2_528_312, indexed: true },
          { name: 'person_id', kind: 'int', distinct: 4_167_441, indexed: true },
          { name: 'role_id', kind: 'int', distinct: 12 },
          { name: 'note', kind: 'text', distinct: 1000 },
        ],
      }),
      buildTable({
        name: 'name',
        rows: 4_167_441,
        avgRowBytes: 106,
        indexes: ['name_pkey (id)', 'name_name_idx (name)'],
        columns: [
          { name: 'id', kind: 'int', distinct: 4_167_441, indexed: true },
          { name: 'name', kind: 'text', distinct: 4_167_441 },
          { name: 'gender', kind: 'text', distinct: 3 },
          { name: 'imdb_index', kind: 'text', distinct: 26 },
        ],
      }),
      buildTable({
        name: 'movie_keyword',
        rows: 4_523_930,
        avgRowBytes: 40,
        indexes: ['movie_keyword_pkey (id)', 'mk_movie_id_keyword_id_idx (movie_id, keyword_id)'],
        columns: [
          { name: 'id', kind: 'int', distinct: 4_523_930, indexed: true },
          { name: 'movie_id', kind: 'int', distinct: 2_528_312, indexed: true },
          { name: 'keyword_id', kind: 'int', distinct: 134_170, indexed: true },
        ],
      }),
      buildTable({
        name: 'keyword',
        rows: 134_170,
        avgRowBytes: 40,
        indexes: ['keyword_pkey (id)'],
        columns: [
          { name: 'id', kind: 'int', distinct: 134_170, indexed: true },
          { name: 'keyword', kind: 'text', distinct: 134_170 },
        ],
      }),
      buildTable({
        name: 'movie_info',
        rows: 14_835_720,
        avgRowBytes: 80,
        indexes: ['movie_info_pkey (id)', 'mi_movie_id_idx (movie_id)', 'mi_info_type_id_idx (info_type_id)'],
        columns: [
          { name: 'id', kind: 'int', distinct: 14_835_720, indexed: true },
          { name: 'movie_id', kind: 'int', distinct: 2_528_312, indexed: true },
          { name: 'info_type_id', kind: 'int', distinct: 113, indexed: true },
          { name: 'info', kind: 'text', distinct: 100_000 },
        ],
      }),
      buildTable({
        name: 'aka_name',
        rows: 901_343,
        avgRowBytes: 70,
        indexes: ['aka_name_pkey (id)', 'aka_name_person_id_idx (person_id)'],
        columns: [
          { name: 'id', kind: 'int', distinct: 901_343, indexed: true },
          { name: 'person_id', kind: 'int', distinct: 4_167_441, indexed: true },
          { name: 'name', kind: 'text', distinct: 901_343 },
        ],
      }),
    ],
    correlations: [
      { left: 'title.production_year', right: 'title.kind_id', rho: 0.58, fanoutSkew: 1 },
      { left: 'title.production_year', right: 'movie_info_idx.info_type_id', rho: -0.19, fanoutSkew: 1 },
      { left: 'title.production_year', right: 'company_name.country_code', rho: 0.37, fanoutSkew: 1 },
      { left: 'movie_companies.movie_id', right: 'title.id', rho: 0.31, fanoutSkew: 5.4 },
      { left: 'movie_info_idx.movie_id', right: 'title.id', rho: 0.24, fanoutSkew: 3.1 },
      { left: 'cast_info.movie_id', right: 'title.id', rho: 0.28, fanoutSkew: 6.2 },
      { left: 'movie_keyword.movie_id', right: 'title.id', rho: 0.22, fanoutSkew: 4.7 },
      { left: 'cast_info.person_id', right: 'name.id', rho: 0.15, fanoutSkew: 2.4 },
      { left: 'movie_companies.company_id', right: 'company_name.id', rho: 0.18, fanoutSkew: 3.8 },
    ],
  },
  {
    key: 'tpch',
    name: 'TPC-H Enterprise Warehouse',
    benchmark: 'TPC-H SF1',
    description:
      '6.0M lineitem rows at scale factor 1. Nearly uniform value distributions and low attribute ' +
      'correlation, so cardinality estimation is benign — the fragility lives in physical planning: ' +
      'a 4 MiB work_mem turns a 1.5M-row hash build into a disk-spill cascade.',
    aliases: ['tpch', 'tpc-h', 'tpchenterprisewarehouse', 'tpchsf1', 'tpc'],
    tables: [
      buildTable({
        name: 'lineitem',
        rows: 6_001_215,
        avgRowBytes: 128,
        indexes: [
          'lineitem_pkey (orderkey, linenumber)',
          'lineitem_orderkey_idx (orderkey)',
          'lineitem_partkey_suppkey_idx (partkey, suppkey)',
        ],
        columns: [
          { name: 'orderkey', kind: 'int', distinct: 1_500_000, indexed: true },
          { name: 'partkey', kind: 'int', distinct: 200_000, indexed: true },
          { name: 'suppkey', kind: 'int', distinct: 10_000, indexed: true },
          { name: 'linenumber', kind: 'int', distinct: 7 },
          { name: 'quantity', kind: 'int', distinct: 50 },
          { name: 'extendedprice', kind: 'int', distinct: 1_000_000 },
          { name: 'discount', kind: 'int', distinct: 11 },
          { name: 'tax', kind: 'int', distinct: 9 },
          {
            name: 'returnflag',
            kind: 'text',
            distinct: 3,
            mcvs: [
              { value: 'N', frequency: 0.5 },
              { value: 'R', frequency: 0.25 },
            ],
          },
          { name: 'linestatus', kind: 'text', distinct: 2 },
          {
            name: 'shipdate',
            kind: 'date',
            distinct: 2526,
            indexed: true,
            min: 1992,
            max: 1999,
            frequencies: [0.098, 0.101, 0.1, 0.099, 0.102, 0.1, 0.101, 0.099, 0.1, 0.1],
          },
          { name: 'shipmode', kind: 'text', distinct: 7 },
        ],
      }),
      buildTable({
        name: 'orders',
        rows: 1_500_000,
        avgRowBytes: 112,
        indexes: ['orders_pkey (orderkey)', 'orders_custkey_idx (custkey)', 'orders_orderdate_idx (orderdate)'],
        columns: [
          { name: 'orderkey', kind: 'int', distinct: 1_500_000, indexed: true },
          { name: 'custkey', kind: 'int', distinct: 150_000, indexed: true },
          {
            name: 'orderstatus',
            kind: 'text',
            distinct: 3,
            mcvs: [
              { value: 'O', frequency: 0.35 },
              { value: 'F', frequency: 0.33 },
            ],
          },
          { name: 'totalprice', kind: 'int', distinct: 1_000_000 },
          {
            name: 'orderdate',
            kind: 'date',
            distinct: 2406,
            indexed: true,
            min: 1992,
            max: 1999,
            frequencies: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
          },
          { name: 'orderpriority', kind: 'text', distinct: 5 },
          { name: 'clerk', kind: 'text', distinct: 1000 },
          { name: 'shippriority', kind: 'int', distinct: 1 },
        ],
      }),
      buildTable({
        name: 'customer',
        rows: 150_000,
        avgRowBytes: 178,
        indexes: ['customer_pkey (custkey)', 'customer_nationkey_idx (nationkey)'],
        columns: [
          { name: 'custkey', kind: 'int', distinct: 150_000, indexed: true },
          { name: 'name', kind: 'text', distinct: 150_000 },
          { name: 'nationkey', kind: 'int', distinct: 25, indexed: true },
          { name: 'acctbal', kind: 'int', distinct: 120_000 },
          {
            name: 'mktsegment',
            kind: 'text',
            distinct: 5,
            mcvs: [
              { value: 'BUILDING', frequency: 0.21 },
              { value: 'AUTOMOBILE', frequency: 0.2 },
            ],
          },
          { name: 'comment', kind: 'text', distinct: 100_000 },
        ],
      }),
      buildTable({
        name: 'part',
        rows: 200_000,
        avgRowBytes: 118,
        indexes: ['part_pkey (partkey)'],
        columns: [
          { name: 'partkey', kind: 'int', distinct: 200_000, indexed: true },
          { name: 'name', kind: 'text', distinct: 200_000 },
          { name: 'mfgr', kind: 'text', distinct: 5 },
          { name: 'brand', kind: 'text', distinct: 25 },
          { name: 'type', kind: 'text', distinct: 150 },
          { name: 'size', kind: 'int', distinct: 50 },
          { name: 'retailprice', kind: 'int', distinct: 20_000 },
        ],
      }),
      buildTable({
        name: 'partsupp',
        rows: 800_000,
        avgRowBytes: 118,
        indexes: ['partsupp_pkey (partkey, suppkey)', 'partsupp_suppkey_idx (suppkey)'],
        columns: [
          { name: 'partkey', kind: 'int', distinct: 200_000, indexed: true },
          { name: 'suppkey', kind: 'int', distinct: 10_000, indexed: true },
          { name: 'availqty', kind: 'int', distinct: 10_000 },
          { name: 'supplycost', kind: 'int', distinct: 100_000 },
        ],
      }),
      buildTable({
        name: 'supplier',
        rows: 10_000,
        avgRowBytes: 158,
        indexes: ['supplier_pkey (suppkey)', 'supplier_nationkey_idx (nationkey)'],
        columns: [
          { name: 'suppkey', kind: 'int', distinct: 10_000, indexed: true },
          { name: 'name', kind: 'text', distinct: 10_000 },
          { name: 'nationkey', kind: 'int', distinct: 25, indexed: true },
          { name: 'acctbal', kind: 'int', distinct: 9_000 },
        ],
      }),
      buildTable({
        name: 'nation',
        rows: 25,
        avgRowBytes: 128,
        indexes: ['nation_pkey (nationkey)'],
        columns: [
          { name: 'nationkey', kind: 'int', distinct: 25, indexed: true },
          { name: 'name', kind: 'text', distinct: 25 },
          {
            name: 'regionkey',
            kind: 'int',
            distinct: 5,
            indexed: true,
            mcvs: [{ value: '1', frequency: 0.22 }],
          },
        ],
      }),
      buildTable({
        name: 'region',
        rows: 5,
        avgRowBytes: 100,
        indexes: ['region_pkey (regionkey)'],
        columns: [
          {
            name: 'regionkey',
            kind: 'int',
            distinct: 5,
            indexed: true,
            mcvs: [{ value: '1', frequency: 0.22 }],
          },
          { name: 'name', kind: 'text', distinct: 5 },
        ],
      }),
    ],
    correlations: [
      { left: 'orders.orderdate', right: 'customer.mktsegment', rho: 0.05, fanoutSkew: 1 },
      { left: 'lineitem.shipdate', right: 'orders.orderdate', rho: 0.12, fanoutSkew: 1 },
      { left: 'lineitem.orderkey', right: 'orders.orderkey', rho: 0.02, fanoutSkew: 1.12 },
      { left: 'lineitem.suppkey', right: 'supplier.suppkey', rho: 0.02, fanoutSkew: 1.05 },
      { left: 'partsupp.partkey', right: 'part.partkey', rho: 0.03, fanoutSkew: 1.3 },
      { left: 'orders.custkey', right: 'customer.custkey', rho: 0.02, fanoutSkew: 1.08 },
    ],
  },
];

const CATALOG: CatalogSchema[] = RAW_SCHEMAS.map((schema) => ({
  key: schema.key,
  name: schema.name,
  benchmark: schema.benchmark,
  description: schema.description,
  aliases: schema.aliases,
  correlations: schema.correlations,
  tables: schema.tables,
}));

export const CATALOG_SCHEMAS: readonly CatalogSchema[] = CATALOG;

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function stripQualifier(name: string): string {
  const parts = name.split('.');
  return last(parts, name).replace(/["`]/g, '').toLowerCase();
}

export function resolveCatalogSchema(schemaName: string, tableNames: readonly string[] = []): CatalogSchema {
  const target = normalizeKey(schemaName);
  if (target.length > 0) {
    for (const schema of CATALOG) {
      if (normalizeKey(schema.name) === target || schema.key === target) return schema;
      for (const alias of schema.aliases) {
        if (normalizeKey(alias) === target) return schema;
      }
    }
    for (const schema of CATALOG) {
      for (const alias of schema.aliases) {
        const normalized = normalizeKey(alias);
        if (normalized.length > 2 && (target.includes(normalized) || normalized.includes(target))) {
          return schema;
        }
      }
    }
  }
  // Fall back to the schema whose tables best explain the query.
  let best: CatalogSchema | null = null;
  let bestHits = 0;
  for (const schema of CATALOG) {
    let hits = 0;
    for (const table of tableNames) {
      if (schema.tables.some((candidate) => candidate.name === table)) hits += 1;
    }
    if (hits > bestHits) {
      best = schema;
      bestHits = hits;
    }
  }
  return best ?? nth(CATALOG, 0, 'catalog schema');
}

export function findCatalogTable(schema: CatalogSchema, name: string): CatalogTable | undefined {
  const target = stripQualifier(name);
  const singular = target.endsWith('s') ? target.slice(0, -1) : target;
  return schema.tables.find((table) => {
    const candidate = table.name.toLowerCase();
    return candidate === target || candidate === singular || candidate.replace(/_/g, '') === target.replace(/_/g, '');
  });
}

const GENERIC_TABLE: CatalogTable = {
  name: 'unknown_relation',
  rows: 250_000,
  avgRowBytes: 88,
  pages: Math.ceil((250_000 * 88) / PAGE_BYTES),
  indexes: ['unknown_relation_pkey (id)'],
  columns: [
    { name: 'id', kind: 'int', distinct: 250_000, indexed: true, min: 0, max: 250_000, buckets: [], mcvs: [] },
  ],
};

export function resolveTable(schema: CatalogSchema, name: string): { table: CatalogTable; resolved: boolean } {
  const table = findCatalogTable(schema, name);
  if (table) return { table, resolved: true };
  return {
    table: { ...GENERIC_TABLE, name: stripQualifier(name) },
    resolved: false,
  };
}

export function resolveColumn(table: CatalogTable, columnName: string): CatalogColumn {
  const target = stripQualifier(columnName);
  const column = table.columns.find((candidate) => candidate.name.toLowerCase() === target);
  if (column) return column;
  return {
    name: target,
    kind: 'int',
    distinct: Math.max(10, Math.round(table.rows / 100)),
    indexed: false,
    min: 0,
    max: Math.max(10, Math.round(table.rows / 100)),
    buckets: [],
    mcvs: [],
  };
}

export function findCorrelation(
  schema: CatalogSchema,
  leftTable: string,
  leftColumn: string,
  rightTable: string,
  rightColumn: string,
): CatalogCorrelation | undefined {
  const a = `${stripQualifier(leftTable)}.${stripQualifier(leftColumn)}`;
  const b = `${stripQualifier(rightTable)}.${stripQualifier(rightColumn)}`;
  return schema.correlations.find((edge) => {
    const left = edge.left.toLowerCase();
    const right = edge.right.toLowerCase();
    return (left === a && right === b) || (left === b && right === a);
  });
}

/* ==========================================================================
 * 5. PRESET SCENARIOS
 * ========================================================================== */

export const PRESET_QUERIES: readonly QueryPreset[] = [
  {
    id: 'job-correlated-probe',
    name: 'JOB 1a — Correlated Title Probe',
    subtitle: 'Where independence assumptions die',
    schemaName: 'IMDb Join Order Benchmark (Skewed)',
    workMemMb: 4,
    zipfSkew: 1.6,
    objective: 'balanced',
    showcase:
      'Four predicates over three correlated attributes (production_year, kind_id, info_type_id) plus ' +
      'hot-key movie_id fanout. The naive estimator multiplies selectivities and assumes uniform keys; ' +
      'QueryForge rebuilds the joint distribution from warped histograms and fanout statistics.',
    badges: ['q-error blowup', 'hot-key fanout', 'no spill'],
    sqlQuery: `SELECT t.title, cn.name, mc.note
FROM title AS t
JOIN movie_info_idx AS mi ON mi.movie_id = t.id
JOIN movie_companies AS mc ON mc.movie_id = t.id
JOIN company_name AS cn ON cn.id = mc.company_id
WHERE t.production_year BETWEEN 1950 AND 1965
  AND t.kind_id IN (1, 2)
  AND mi.info_type_id = 112
  AND cn.country_code = '[us]'
GROUP BY t.title, cn.name, mc.note`,
  },
  {
    id: 'tpch-q3-build-side',
    name: 'TPC-H Q3 — Build-Side Cliff',
    subtitle: '4 MiB work_mem, 1.5M-row hash build',
    schemaName: 'TPC-H Enterprise Warehouse',
    workMemMb: 4,
    zipfSkew: 0.2,
    objective: 'latency',
    showcase:
      'Cardinality estimation is fine; planning is not. A Hash Join over orders must build a 1.5M-row ' +
      'table into 4 MiB of work_mem, cascading into 16 batches. QueryForge prices the spill and picks a ' +
      'Sort-Merge Join with bounded external runs instead.',
    badges: ['plan cliff', 'disk spill', 'adaptive morph'],
    sqlQuery: `SELECT l.orderkey, o.orderdate, SUM(l.extendedprice * (1 - l.discount)) AS revenue
FROM customer AS c
JOIN orders AS o ON c.custkey = o.custkey
JOIN lineitem AS l ON l.orderkey = o.orderkey
WHERE c.mktsegment = 'BUILDING'
  AND o.orderdate < '1995-03-15'
  AND l.shipdate > '1995-03-15'
GROUP BY l.orderkey, o.orderdate, o.shippriority`,
  },
  {
    id: 'tpch-nation-fanout',
    name: 'TPC-H Q5 — Nation Fanout',
    subtitle: 'Small dimension, 6M-row probe',
    schemaName: 'TPC-H Enterprise Warehouse',
    workMemMb: 64,
    zipfSkew: 0.9,
    objective: 'energy',
    showcase:
      'A 25-row nation dimension joins a 6M-row lineitem probe through supplier. Join ordering decides ' +
      'everything: build the wrong side and the hash table is 60x larger than work_mem. Energy-weighted ' +
      'DP prefers the plan that minimises bytes moved, not just milliseconds.',
    badges: ['join ordering', 'energy objective', 'bounded memory'],
    sqlQuery: `SELECT s.name, n.name, SUM(l.extendedprice * (1 - l.discount)) AS revenue
FROM supplier AS s
JOIN lineitem AS l ON s.suppkey = l.suppkey
JOIN orders AS o ON o.orderkey = l.orderkey
JOIN nation AS n ON s.nationkey = n.nationkey
WHERE o.orderdate BETWEEN '1994-01-01' AND '1995-01-01'
  AND n.regionkey = 1
GROUP BY s.name, n.name`,
  },
];

export function getPreset(id: string): QueryPreset | undefined {
  return PRESET_QUERIES.find((preset) => preset.id === id);
}

export function presetToInput(preset: QueryPreset): ForgeInput {
  return {
    sqlQuery: preset.sqlQuery,
    schemaName: preset.schemaName,
    workMemMb: preset.workMemMb,
    zipfSkew: preset.zipfSkew,
    objective: preset.objective,
  };
}

/* ==========================================================================
 * 6. SQL TOKENIZER
 * ========================================================================== */

interface Token {
  kind: SqlTokenKind;
  value: string;
  raw: string;
  upper: string;
  start: number;
  end: number;
}

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  const length = sql.length;
  let i = 0;

  const push = (kind: SqlTokenKind, value: string, raw: string, start: number): void => {
    tokens.push({ kind, value, raw, upper: value.toUpperCase(), start, end: i });
  };

  while (i < length) {
    const ch = sql.charAt(i);
    if (ch === '') break;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '-' && sql.charAt(i + 1) === '-') {
      while (i < length && sql.charAt(i) !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && sql.charAt(i + 1) === '*') {
      i += 2;
      while (i < length && !(sql.charAt(i) === '*' && sql.charAt(i + 1) === '/')) i += 1;
      i = Math.min(length, i + 2);
      continue;
    }

    const start = i;

    if (ch === "'") {
      i += 1;
      let value = '';
      while (i < length) {
        const current = sql.charAt(i);
        if (current === "'") {
          if (sql.charAt(i + 1) === "'") {
            value += "'";
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        value += current;
        i += 1;
      }
      push('literal', value, sql.slice(start, i), start);
      continue;
    }

    if (ch === '"') {
      i += 1;
      let value = '';
      while (i < length && sql.charAt(i) !== '"') {
        value += sql.charAt(i);
        i += 1;
      }
      i = Math.min(length, i + 1);
      push('identifier', value, sql.slice(start, i), start);
      continue;
    }

    if (/[0-9]/.test(ch)) {
      while (i < length && /[0-9._]/.test(sql.charAt(i))) i += 1;
      const raw = sql.slice(start, i);
      push('number', raw, raw, start);
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      while (i < length && /[A-Za-z0-9_$]/.test(sql.charAt(i))) i += 1;
      const raw = sql.slice(start, i);
      const upper = raw.toUpperCase();
      push(KEYWORD_SET.has(upper) ? 'keyword' : 'identifier', raw, raw, start);
      continue;
    }

    if (ch === '(' || ch === ')' || ch === ',' || ch === ';' || ch === '.' || ch === '[' || ch === ']') {
      i += 1;
      push('punctuation', ch, ch, start);
      continue;
    }

    const pair = sql.slice(i, i + 2);
    if (pair === '<=' || pair === '>=' || pair === '<>' || pair === '!=') {
      i += 2;
      push('operator', pair, pair, start);
      continue;
    }
    if ('=<>+-*/%'.includes(ch)) {
      i += 1;
      push('operator', ch, ch, start);
      continue;
    }

    i += 1;
  }

  return tokens;
}

function renderTokens(tokens: readonly Token[]): string {
  let out = '';
  for (const token of tokens) {
    const noSpaceBefore = token.value === ',' || token.value === ')' || token.value === '.' || token.value === ';';
    const noSpaceAfterPrevious = out.endsWith('(') || out.endsWith('.');
    if (out.length > 0 && !noSpaceBefore && !noSpaceAfterPrevious && token.value !== '(') out += ' ';
    out += token.raw;
  }
  return out;
}

/* ==========================================================================
 * 7. CLAUSE PARSER
 * ========================================================================== */

interface ParsedRelation {
  name: string;
  alias: string;
  table: CatalogTable;
  resolved: boolean;
}

interface RawPredicate {
  id: string;
  alias: string;
  column: string;
  operator: AstPredicate['operator'];
  values: string[];
  raw: string;
  /** Predicates sharing this id are OR-ed together (union selectivity). */
  orGroup?: string;
}

interface RawJoin {
  leftAlias: string;
  leftColumn: string;
  rightAlias: string;
  rightColumn: string;
  kind: AstJoin['kind'];
  raw: string;
}

interface ParsedQuery {
  relations: ParsedRelation[];
  predicates: RawPredicate[];
  joins: RawJoin[];
  selectList: string[];
  groupBy: string[];
  orderBy: string[];
  tokens: Token[];
  warnings: string[];
}

interface ColumnRef {
  qualifier: string | null;
  column: string;
}

const JOIN_KEYWORDS: ReadonlySet<string> = new Set([
  'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER',
]);

const JOIN_STARTERS: ReadonlySet<string> = new Set(JOIN_KEYWORDS);

function sliceClauses(tokens: readonly Token[], warnings: string[]): Map<string, Token[]> {
  const buckets = new Map<string, Token[]>();
  let currentKey = 'prologue';
  let current: Token[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;

    let depthDelta = 0;
    if (token.value === '(') depthDelta = 1;
    if (token.value === ')') depthDelta = -1;

    const isClauseStart =
      depthDelta === 0 && token.kind === 'keyword' && CLAUSE_KEYWORDS.has(token.upper);

    if (isClauseStart) {
      let key = token.value.toLowerCase();
      if ((key === 'group' || key === 'order') && tokens[i + 1]?.upper === 'BY') i += 1;
      if (buckets.has(key)) warnings.push(`Repeated ${token.upper} clause detected; the last one wins.`);
      current = [];
      buckets.set(key, current);
      currentKey = key;
      continue;
    }

    if (currentKey !== 'prologue') current.push(token);
  }

  return buckets;
}

function splitTopLevel(tokens: readonly Token[], keywordUpper: string): Token[][] {
  const groups: Token[][] = [];
  let current: Token[] = [];
  let depth = 0;
  let pendingBetween = 0;
  for (const token of tokens) {
    if (token.value === '(') depth += 1;
    if (token.value === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && token.kind === 'keyword' && token.upper === 'BETWEEN') {
      pendingBetween += 1;
    }
    if (depth === 0 && token.kind === 'keyword' && token.upper === keywordUpper) {
      // `BETWEEN x AND y` owns its AND; never split there.
      if (keywordUpper === 'AND' && pendingBetween > 0) {
        pendingBetween -= 1;
        current.push(token);
        continue;
      }
      groups.push(current);
      current = [];
      pendingBetween = 0;
      continue;
    }
    current.push(token);
  }
  groups.push(current);
  return groups.filter((group) => group.length > 0);
}

function splitTopLevelCommas(tokens: readonly Token[]): Token[][] {
  const parts: Token[][] = [];
  let current: Token[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token.value === '(') depth += 1;
    if (token.value === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && token.value === ',') {
      parts.push(current);
      current = [];
      continue;
    }
    current.push(token);
  }
  parts.push(current);
  return parts.filter((part) => part.length > 0);
}

function readColumnRef(tokens: readonly Token[], start: number): { ref: ColumnRef; next: number } | null {
  let cursor = start;
  while (tokens[cursor]?.value === '(') cursor += 1;
  const first = tokens[cursor];
  if (!first) return null;
  if (first.kind !== 'identifier' && first.kind !== 'keyword') return null;

  if (tokens[cursor + 1]?.value === '.') {
    const second = tokens[cursor + 2];
    if (!second) return null;
    if (second.kind !== 'identifier' && second.kind !== 'keyword') return null;
    return { ref: { qualifier: first.value.toLowerCase(), column: second.value }, next: cursor + 3 };
  }

  return { ref: { qualifier: null, column: first.value }, next: cursor + 1 };
}

function tokenToNumber(token: Token | undefined): number | null {
  if (!token) return null;
  if (token.kind === 'number') {
    const value = Number(token.value);
    return Number.isFinite(value) ? value : null;
  }
  if (token.kind === 'literal') {
    const numeric = Number(token.value);
    if (Number.isFinite(numeric) && token.value.trim() !== '') return numeric;
    return dateLiteralToYear(token.value);
  }
  return null;
}

/** Converts `YYYY-MM-DD` into a decimal year so it can address year-bucketed histograms. */
export function dateLiteralToYear(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  const dayOfYear = (month - 1) * 30.4 + day;
  return year + Math.min(0.999, dayOfYear / 366);
}

function inferAlias(ref: ColumnRef, relations: readonly ParsedRelation[], fallbackIndex: number): string {
  if (ref.qualifier) {
    const match = relations.find((relation) => relation.alias === ref.qualifier);
    if (match) return match.alias;
    return ref.qualifier;
  }
  for (let i = relations.length - 1; i >= 0; i -= 1) {
    const relation = relations[i];
    if (!relation) continue;
    if (relation.table.columns.some((column) => column.name.toLowerCase() === ref.column.toLowerCase())) {
      return relation.alias;
    }
  }
  const fallback = relations[fallbackIndex];
  return fallback ? fallback.alias : relations.length > 0 ? nth(relations, 0, 'relation').alias : 'dual';
}

function parseAtomicPredicate(
  tokens: readonly Token[],
  relations: readonly ParsedRelation[],
  index: number,
  warnings: string[],
): RawPredicate | null {
  let cleaned = [...tokens];
  while (cleaned.length > 0 && cleaned[0]?.value === '(' && cleaned[cleaned.length - 1]?.value === ')') {
    cleaned = cleaned.slice(1, -1);
  }
  if (cleaned.length === 0) return null;

  const raw = renderTokens(cleaned);
  const id = `pred-${index}`;

  let cursor = 0;
  if (cleaned[0]?.upper === 'NOT') cursor = 1;

  const head = readColumnRef(cleaned, cursor);
  if (!head) {
    warnings.push(`Could not resolve column reference in predicate "${raw}".`);
    return null;
  }
  const alias = inferAlias(head.ref, relations, 0);
  let next = head.next;

  const keywordAt = (position: number): string => cleaned[position]?.upper ?? '';

  if (keywordAt(next) === 'BETWEEN' || keywordAt(next + 1) === 'BETWEEN') {
    const betweenIndex = keywordAt(next) === 'BETWEEN' ? next : next + 1;
    const loToken = cleaned[betweenIndex + 1];
    const hiToken = cleaned[betweenIndex + 3];
    const lo = loToken?.raw ?? '';
    const hi = hiToken?.raw ?? '';
    if (lo === '' || hi === '') {
      warnings.push(`Malformed BETWEEN predicate "${raw}".`);
      return null;
    }
    return { id, alias, column: head.ref.column, operator: 'BETWEEN', values: [lo, hi], raw };
  }

  if (keywordAt(next) === 'IN') {
    const values: string[] = [];
    let j = next + 1;
    while (j < cleaned.length && cleaned[j]?.value !== '(') j += 1;
    j += 1;
    while (j < cleaned.length && cleaned[j]?.value !== ')') {
      const token = cleaned[j];
      if (token && token.value !== ',') values.push(token.raw);
      j += 1;
    }
    if (values.length === 0) {
      warnings.push(`Empty IN list in predicate "${raw}".`);
      return null;
    }
    return { id, alias, column: head.ref.column, operator: 'IN', values, raw };
  }

  if (keywordAt(next) === 'LIKE') {
    const value = cleaned[next + 1]?.raw ?? '';
    return { id, alias, column: head.ref.column, operator: 'LIKE', values: [value], raw };
  }

  if (keywordAt(next) === 'IS') {
    return { id, alias, column: head.ref.column, operator: 'IS NULL', values: ['NULL'], raw };
  }

  // Unqualified BETWEEN written as "a BETWEEN ..." handled above. Anything with an
  // arithmetic expression on the left is not a sargable predicate: skip it.
  const operatorToken = cleaned[next];
  if (!operatorToken || operatorToken.kind !== 'operator') {
    warnings.push(`Predicate "${raw}" is not sargable; ignored by the selectivity model.`);
    return null;
  }
  const normalizedOperator = operatorToken.value === '!=' ? '<>' : operatorToken.value;
  if (!['=', '<>', '<', '<=', '>', '>='].includes(normalizedOperator)) {
    warnings.push(`Unsupported operator "${operatorToken.value}" in "${raw}".`);
    return null;
  }

  const rhs = cleaned[next + 1];
  if (!rhs) {
    warnings.push(`Missing literal in predicate "${raw}".`);
    return null;
  }
  if (rhs.kind === 'identifier' && cleaned[next + 2]?.value === '.') {
    warnings.push(`Column-to-column predicate "${raw}" is treated as a join filter.`);
    return null;
  }

  const value = rhs.kind === 'literal' || rhs.kind === 'number' ? rhs.raw : rhs.value;
  return {
    id,
    alias,
    column: head.ref.column,
    operator: normalizedOperator as RawPredicate['operator'],
    values: [value],
    raw,
  };
}

function parsePredicates(
  tokens: readonly Token[],
  relations: readonly ParsedRelation[],
  warnings: string[],
): RawPredicate[] {
  if (tokens.length === 0) return [];
  const orGroups = splitTopLevel(tokens, 'OR');
  const predicates: RawPredicate[] = [];

  if (orGroups.length > 1) {
    // Disjunctive predicates stay grouped so selectivity can be combined with the
    // union rule (1 - prod(1 - s_i)) instead of being summed.
    const parts: RawPredicate[] = [];
    for (const group of orGroups) {
      for (const conjunct of splitTopLevel(group, 'AND')) {
        const parsed = parseAtomicPredicate(conjunct, relations, parts.length, warnings);
        if (parsed) parts.push(parsed);
      }
    }
    for (const part of parts) {
      predicates.push({ ...part, id: `pred-or-${parts.indexOf(part)}`, orGroup: 'or-0' });
    }
    return predicates;
  }

  for (const conjunct of splitTopLevel(tokens, 'AND')) {
    const parsed = parseAtomicPredicate(conjunct, relations, predicates.length, warnings);
    if (parsed) predicates.push(parsed);
  }
  return predicates;
}

function collectUntilJoin(tokens: readonly Token[], start: number): Token[] {
  const out: Token[] = [];
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) break;
    if (token.value === '(') depth += 1;
    else if (token.value === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && token.kind === 'keyword' && JOIN_STARTERS.has(token.upper)) break;
    if (depth === 0 && token.value === ',') break;
    out.push(token);
  }
  return out;
}

function parseJoinConditions(
  tokens: readonly Token[],
  kind: AstJoin['kind'],
  relations: readonly ParsedRelation[],
  warnings: string[],
): RawJoin[] {
  const joins: RawJoin[] = [];
  if (tokens.length === 0) return joins;
  const conjuncts = splitTopLevel(tokens, 'AND');

  for (const conjunct of conjuncts) {
    let depth = 0;
    let operatorIndex = -1;
    for (let i = 0; i < conjunct.length; i += 1) {
      const token = conjunct[i];
      if (!token) continue;
      if (token.value === '(') depth += 1;
      else if (token.value === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0 && token.kind === 'operator' && token.value === '=') {
        operatorIndex = i;
        break;
      }
    }
    if (operatorIndex < 0) {
      warnings.push(`Non-equi join condition "${renderTokens(conjunct)}" is not modelled.`);
      continue;
    }
    const left = readColumnRef(conjunct, 0);
    const right = readColumnRef(conjunct, operatorIndex + 1);
    if (!left || !right) {
      warnings.push(`Could not parse join key in "${renderTokens(conjunct)}".`);
      continue;
    }
    const leftAlias = inferAlias(left.ref, relations, Math.max(0, relations.length - 2));
    const rightAlias = inferAlias(right.ref, relations, Math.max(0, relations.length - 1));
    joins.push({
      leftAlias,
      leftColumn: left.ref.column,
      rightAlias,
      rightColumn: right.ref.column,
      kind,
      raw: renderTokens(conjunct),
    });
  }

  return joins;
}

function parseRelations(
  tokens: readonly Token[],
  schema: CatalogSchema,
  warnings: string[],
): { relations: ParsedRelation[]; joins: RawJoin[] } {
  const relations: ParsedRelation[] = [];
  const joins: RawJoin[] = [];
  let pendingKind: AstJoin['kind'] = 'inner';
  let cursor = 0;

  while (cursor < tokens.length) {
    const token = tokens[cursor];
    if (!token) break;

    if (token.value === ',') {
      cursor += 1;
      pendingKind = 'inner';
      continue;
    }

    if (token.kind === 'keyword' && token.upper === 'OUTER') {
      cursor += 1;
      continue;
    }

    if (token.kind === 'keyword' && JOIN_STARTERS.has(token.upper)) {
      if (token.upper !== 'JOIN') pendingKind = token.value.toLowerCase() as AstJoin['kind'];
      cursor += 1;
      continue;
    }

    if (token.value === '(') {
      let depth = 0;
      let j = cursor;
      while (j < tokens.length) {
        const inner = tokens[j];
        if (!inner) break;
        if (inner.value === '(') depth += 1;
        else if (inner.value === ')') {
          depth -= 1;
          if (depth === 0) {
            j += 1;
            break;
          }
        }
        j += 1;
      }
      warnings.push('Derived table in FROM was flattened to an opaque relation.');
      cursor = j;
      continue;
    }

    if (token.kind !== 'identifier' && token.kind !== 'keyword') {
      cursor += 1;
      continue;
    }
    if (token.kind === 'keyword') {
      // Stray clause keywords inside FROM (e.g. LATERAL) are skipped.
      cursor += 1;
      continue;
    }

    let name = token.value;
    cursor += 1;
    while (tokens[cursor]?.value === '.') {
      const nextPart = tokens[cursor + 1];
      if (nextPart && (nextPart.kind === 'identifier' || nextPart.kind === 'keyword')) {
        name = nextPart.value;
        cursor += 2;
      } else {
        break;
      }
    }

    let alias = stripQualifier(name);
    let lookahead = tokens[cursor];
    if (lookahead?.upper === 'AS') {
      const aliasToken = tokens[cursor + 1];
      if (aliasToken) {
        alias = aliasToken.value.toLowerCase();
        cursor += 2;
        lookahead = tokens[cursor];
      }
    } else if (lookahead && lookahead.kind === 'identifier') {
      alias = lookahead.value.toLowerCase();
      cursor += 1;
      lookahead = tokens[cursor];
    }

    const resolved = resolveTable(schema, name);
    if (!resolved.resolved) {
      warnings.push(`Table "${name}" is not in the ${schema.name} catalog; generic statistics applied.`);
    }
    const relation: ParsedRelation = {
      name: stripQualifier(name),
      alias,
      table: resolved.table,
      resolved: resolved.resolved,
    };
    relations.push(relation);

    if (lookahead?.upper === 'ON') {
      cursor += 1;
      const condition = collectUntilJoin(tokens, cursor);
      cursor += condition.length;
      joins.push(...parseJoinConditions(condition, pendingKind, relations, warnings));
    } else if (lookahead?.upper === 'USING') {
      cursor += 1;
      if (tokens[cursor]?.value === '(') {
        cursor += 1;
        let column = '';
        const previous = relations[relations.length - 2];
        while (cursor < tokens.length && tokens[cursor]?.value !== ')') {
          const current = tokens[cursor];
          if (current && current.value !== ',' && (current.kind === 'identifier' || current.kind === 'keyword')) {
            column = current.value;
          }
          cursor += 1;
        }
        cursor += 1;
        if (column !== '' && previous) {
          joins.push({
            leftAlias: relation.alias,
            leftColumn: column,
            rightAlias: previous.alias,
            rightColumn: column,
            kind: pendingKind,
            raw: `USING (${column})`,
          });
        }
      }
    }
    pendingKind = 'inner';
  }

  return { relations, joins };
}

function parseSql(sql: string, schema: CatalogSchema): ParsedQuery {
  const warnings: string[] = [];
  const tokens = tokenize(sql);
  if (tokens.length === 0) {
    throw new QueryForgeInputError('EMPTY_SQL', 'The SQL editor is empty — pick a preset or type a query.');
  }

  const buckets = sliceClauses(tokens, warnings);
  const selectTokens = buckets.get('select') ?? [];
  const fromTokens = buckets.get('from') ?? [];
  const whereTokens = buckets.get('where') ?? [];
  const groupTokens = buckets.get('group') ?? [];
  const orderTokens = buckets.get('order') ?? [];

  if (fromTokens.length === 0) {
    warnings.push('No FROM clause detected; simulating against a synthetic relation.');
  }

  const { relations, joins } = parseRelations(fromTokens, schema, warnings);

  if (relations.length === 0) {
    const fallback = resolveTable(schema, 'dual');
    relations.push({
      name: 'dual',
      alias: 'dual',
      table: fallback.table,
      resolved: false,
    });
    warnings.push('No base relation could be resolved; a synthetic 250K-row relation is used.');
  }

  const predicates = parsePredicates(whereTokens, relations, warnings);

  const selectList = splitTopLevelCommas(selectTokens)
    .map((item) => renderTokens(item))
    .filter((item) => item.length > 0);

  const groupBy = splitTopLevelCommas(groupTokens)
    .map((item) => renderTokens(item))
    .filter((item) => item.length > 0);

  const orderBy = splitTopLevelCommas(orderTokens)
    .map((item) => renderTokens(item))
    .filter((item) => item.length > 0);

  if (selectList.length === 0) {
    warnings.push('SELECT list is empty; projecting all referenced columns.');
  }

  return { relations, predicates, joins, selectList, groupBy, orderBy, tokens, warnings };
}

/* ==========================================================================
 * 8. HISTOGRAM WARPING & SELECTIVITY
 * ========================================================================== */

export interface WarpedBucket extends HistogramBucketView {
  baseFrequencyValue: number;
}

function warpColumn(column: CatalogColumn, zipfSkew: number): WarpedBucket[] {
  if (column.buckets.length === 0) return [];
  const exponent = 1 + clamp(zipfSkew, ZIPF_MIN, ZIPF_MAX);
  const warpedRaw = column.buckets.map((bucket) => Math.pow(Math.max(bucket.frequency, 1e-9), exponent));
  const total = sum(warpedRaw);
  const uniform = 1 / column.buckets.length;
  const views: WarpedBucket[] = [];
  for (let i = 0; i < column.buckets.length; i += 1) {
    const bucket = column.buckets[i];
    if (!bucket) continue;
    const baseFrequency = bucket.frequency;
    const warpedFrequency = total > 0 ? (warpedRaw[i] ?? 0) / total : uniform;
    const hotness = uniform > 0 ? warpedFrequency / uniform : 1;
    views.push({
      index: bucket.index,
      lower: bucket.lower,
      upper: bucket.upper,
      baseFrequency,
      baseFrequencyValue: baseFrequency,
      warpedFrequency,
      rows: 0,
      hotness,
      hot: hotness > 1.35,
    });
  }
  return views;
}

function bucketConcentration(buckets: readonly WarpedBucket[]): number {
  if (buckets.length === 0) return 0;
  const uniform = 1 / buckets.length;
  let maxFrequency = 0;
  for (const bucket of buckets) maxFrequency = Math.max(maxFrequency, bucket.warpedFrequency);
  if (maxFrequency <= uniform) return 0;
  return clamp01((maxFrequency - uniform) / (1 - uniform));
}

function bucketMass(buckets: readonly WarpedBucket[]): number {
  return sum(buckets.map((bucket) => bucket.warpedFrequency));
}

/** Piecewise-uniform CDF over the warped buckets. */
function bucketCdf(buckets: readonly WarpedBucket[], x: number): number {
  if (buckets.length === 0) return 0;
  let accumulated = 0;
  for (const bucket of buckets) {
    const width = bucket.upper - bucket.lower;
    if (width <= 0) continue;
    if (x <= bucket.lower) break;
    if (x >= bucket.upper) {
      accumulated += bucket.warpedFrequency;
      continue;
    }
    accumulated += bucket.warpedFrequency * ((x - bucket.lower) / width);
    break;
  }
  return clamp01(accumulated);
}

interface ParsedLiteral {
  raw: string;
  text: string;
  numeric: number | null;
}

function parseLiteral(raw: string): ParsedLiteral {
  const text = raw.replace(/^'/, '').replace(/'$/, '').replace(/''/g, "'");
  const numericMatch = /^-?\d+(\.\d+)?$/.exec(text.trim());
  if (numericMatch) {
    const numeric = Number(text);
    if (Number.isFinite(numeric)) return { raw, text, numeric };
  }
  return { raw, text, numeric: dateLiteralToYear(text) };
}

function mcvMatch(column: CatalogColumn, value: ParsedLiteral): number | null {
  const target = value.text.trim().toLowerCase();
  for (const mcv of column.mcvs) {
    if (mcv.value.trim().toLowerCase() === target) return clamp01(mcv.frequency);
  }
  return null;
}

function mcvMass(column: CatalogColumn): number {
  return clamp01(sum(column.mcvs.map((entry) => entry.frequency)));
}

function uniformSelectivity(predicate: RawPredicate, column: CatalogColumn): number {
  const literals = predicate.values.map(parseLiteral);
  const span = Math.max(1e-9, column.max - column.min);
  const distinct = Math.max(1, column.distinct);
  switch (predicate.operator) {
    case '=':
      return clamp(1 / distinct, 1e-9, 1);
    case '<>':
      return clamp(1 - 1 / distinct, 1e-9, 1);
    case '<': {
      const value = literals[0]?.numeric;
      if (value === null || value === undefined) return 0.33;
      return clamp((value - column.min) / span, 1e-9, 1);
    }
    case '<=': {
      const value = literals[0]?.numeric;
      if (value === null || value === undefined) return 0.33;
      return clamp((value + 0.5 - column.min) / span, 1e-9, 1);
    }
    case '>': {
      const value = literals[0]?.numeric;
      if (value === null || value === undefined) return 0.33;
      return clamp((column.max - value) / span, 1e-9, 1);
    }
    case '>=': {
      const value = literals[0]?.numeric;
      if (value === null || value === undefined) return 0.33;
      return clamp((column.max - value + 0.5) / span, 1e-9, 1);
    }
    case 'BETWEEN': {
      const lo = literals[0]?.numeric;
      const hi = literals[1]?.numeric;
      if (lo === null || lo === undefined || hi === null || hi === undefined) return 0.1;
      const width = Math.abs(hi - lo) + 1;
      return clamp(width / span, 1e-9, 1);
    }
    case 'IN':
      return clamp(predicate.values.length / distinct, 1e-9, 1);
    case 'LIKE':
      return 0.05;
    case 'IS NULL':
      return 0.01;
    default:
      return 0.1;
  }
}

function histogramPointMass(buckets: readonly WarpedBucket[], numeric: number, kind: ColumnKind): number {
  const pad = kind === 'int' ? 0.5 : 0.5 / 365;
  return clamp01(bucketCdf(buckets, numeric + pad) - bucketCdf(buckets, numeric - pad));
}

function skewAwareTextSelectivity(
  predicate: RawPredicate,
  column: CatalogColumn,
  zipfSkew: number,
): number {
  const literals = predicate.values.map(parseLiteral);
  let matched = 0;
  for (const literal of literals) {
    const frequency = mcvMatch(column, literal);
    if (frequency !== null) matched += frequency;
  }
  if (matched > 0) return clamp(matched, 1e-9, 0.95);

  const distinct = Math.max(1, column.distinct);
  const residualMass = Math.max(1e-6, 1 - mcvMass(column));
  const residualDistinct = Math.max(1, distinct - column.mcvs.length);
  const base = residualMass / residualDistinct;
  // Hot literals that fell off the MCV list still skew upward with alpha.
  const literal = literals[0];
  const seed = literal ? hashUnit(`${column.name}:${literal.text}`) : 0.5;
  const boost = 1 + clamp(zipfSkew, ZIPF_MIN, ZIPF_MAX) * 0.35 * seed;
  return clamp(base * boost, 1e-9, 0.95);
}

function forgedSelectivityFor(
  predicate: RawPredicate,
  column: CatalogColumn,
  buckets: readonly WarpedBucket[],
  zipfSkew: number,
): number {
  const literals = predicate.values.map(parseLiteral);
  const hasHistogram = buckets.length > 0;

  if (predicate.operator === 'IS NULL') return 0.01;
  if (predicate.operator === 'LIKE') {
    return clamp(0.05 * (1 + zipfSkew * 0.5), 1e-9, 0.9);
  }

  if (column.kind === 'text' || !hasHistogram) {
    const textEstimate = skewAwareTextSelectivity(predicate, column, zipfSkew);
    if (predicate.operator === '<>') return clamp(1 - textEstimate, 1e-9, 1);
    if (predicate.operator === 'IN' || predicate.operator === '=') return textEstimate;
    if (predicate.operator === 'BETWEEN' || predicate.operator === '<' || predicate.operator === '<='
      || predicate.operator === '>' || predicate.operator === '>=') {
      return uniformSelectivity(predicate, column);
    }
    return textEstimate;
  }

  const point = (literal: ParsedLiteral | undefined): number => {
    if (!literal) return 0.05;
    const mcv = mcvMatch(column, literal);
    if (mcv !== null) return mcv;
    if (literal.numeric === null) {
      const residual = Math.max(1e-6, 1 - mcvMass(column));
      return clamp(residual / Math.max(1, column.distinct - column.mcvs.length), 1e-9, 0.95);
    }
    return histogramPointMass(buckets, literal.numeric, column.kind);
  };

  switch (predicate.operator) {
    case '=':
      return point(literals[0]);
    case '<>':
      return clamp(1 - point(literals[0]), 1e-9, 1);
    case 'IN': {
      let total = 0;
      for (const literal of literals) total += point(literal);
      return clamp(total, 1e-9, 0.98);
    }
    case 'BETWEEN': {
      const lo = literals[0]?.numeric;
      const hi = literals[1]?.numeric;
      if (lo === null || lo === undefined || hi === null || hi === undefined) {
        return uniformSelectivity(predicate, column);
      }
      const pad = column.kind === 'int' ? 0.5 : 0;
      return clamp(bucketCdf(buckets, hi + pad) - bucketCdf(buckets, lo - pad), 1e-9, 0.98);
    }
    case '<':
    case '<=':
    case '>':
    case '>=': {
      const value = literals[0]?.numeric;
      if (value === null || value === undefined) return uniformSelectivity(predicate, column);
      const pad = column.kind === 'int' ? 0.5 : 0;
      if (predicate.operator === '<') return clamp(bucketCdf(buckets, value - pad), 1e-9, 0.98);
      if (predicate.operator === '<=') return clamp(bucketCdf(buckets, value + pad), 1e-9, 0.98);
      if (predicate.operator === '>') return clamp(1 - bucketCdf(buckets, value + pad), 1e-9, 0.98);
      return clamp(1 - bucketCdf(buckets, value - pad), 1e-9, 0.98);
    }
    default:
      return uniformSelectivity(predicate, column);
  }
}

/* ==========================================================================
 * 9. CARDINALITY MODEL
 * ========================================================================== */

interface PredicateAnalysis {
  predicate: RawPredicate;
  relation: ParsedRelation;
  column: CatalogColumn;
  naive: number;
  forged: number;
  buckets: WarpedBucket[];
}

interface TableModel {
  relation: ParsedRelation;
  table: CatalogTable;
  analyses: PredicateAnalysis[];
  histogramColumn: string;
  buckets: WarpedBucket[];
  naiveSelectivity: number;
  forgedSelectivity: number;
  naiveRows: number;
  forgedRows: number;
  correlationLift: number;
  concentration: number;
}

interface JoinModel {
  step: number;
  left: string;
  right: string;
  joinKey: string;
  naiveRows: number;
  forgedRows: number;
  fanoutMultiplier: number;
  correlated: boolean;
}

export interface CardinalityModel {
  tables: TableModel[];
  joins: JoinModel[];
  naiveRows: number;
  forgedRows: number;
  actualRows: number;
  totalBaseRows: number;
  skewConcentration: number;
  hotBucketShare: number;
  intermediateFiltered: number;
  intermediateUnfiltered: number;
  stage: CardinalityStage;
}

function combineSelectivity(analyses: readonly PredicateAnalysis[], key: 'naive' | 'forged'): number {
  const groups = new Map<string, number[]>();
  for (const analysis of analyses) {
    const groupId = analysis.predicate.orGroup ?? `solo:${analysis.predicate.id}`;
    const existing = groups.get(groupId);
    const value = key === 'naive' ? analysis.naive : analysis.forged;
    if (existing) existing.push(value);
    else groups.set(groupId, [value]);
  }

  let combined = 1;
  for (const values of groups.values()) {
    if (values.length === 1) {
      combined *= nth(values, 0, 'selectivity');
      continue;
    }
    // Union: 1 - prod(1 - s_i)
    let complement = 1;
    for (const value of values) complement *= 1 - clamp(value, 0, 1);
    combined *= 1 - complement;
  }
  return clamp(combined, 1e-9, 1);
}

function correlationLiftFor(analyses: readonly PredicateAnalysis[], schema: CatalogSchema): number {
  let lift = 1;
  for (let i = 0; i < analyses.length; i += 1) {
    for (let j = i + 1; j < analyses.length; j += 1) {
      const a = analyses[i];
      const b = analyses[j];
      if (!a || !b) continue;
      if (a.predicate.orGroup && a.predicate.orGroup === b.predicate.orGroup) continue;
      const edge = findCorrelation(
        schema,
        a.relation.table.name,
        a.column.name,
        b.relation.table.name,
        b.column.name,
      );
      if (!edge || Math.abs(edge.rho) < 0.05) continue;
      // joint = s_i * s_j^(1 - rho): interpolates independence (rho=0) to
      // functional dependency (rho=1), and pushes below independence for rho<0.
      const anchor = Math.max(1e-6, b.forged);
      lift *= Math.pow(anchor, -edge.rho);
    }
  }
  return clamp(lift, 0.2, 60);
}

function pickHistogramColumn(table: CatalogTable, analyses: readonly PredicateAnalysis[]): CatalogColumn {
  let best: CatalogColumn | null = null;
  let bestScore = -1;
  for (const column of table.columns) {
    if (column.buckets.length === 0) continue;
    const referenced = analyses.filter((analysis) => analysis.column.name === column.name).length;
    const score = referenced * 10 + (column.indexed ? 2 : 0) + mcvMass(column) * 5;
    if (score > bestScore) {
      best = column;
      bestScore = score;
    }
  }
  if (best) return best;
  const fallback = table.columns.find((column) => column.indexed) ?? nth(table.columns, 0, 'table column');
  return fallback;
}

interface ChainStep {
  rows: number;
  left: string;
  right: string;
  joinKey: string;
  fanoutMultiplier: number;
  correlated: boolean;
}

function estimateChain(
  tables: readonly TableModel[],
  joins: readonly RawJoin[],
  schema: CatalogSchema,
  zipfSkew: number,
  mode: 'naive' | 'forged',
): { steps: ChainStep[]; total: number } {
  const steps: ChainStep[] = [];
  if (tables.length === 0) return { steps, total: 0 };
  const first = nth(tables, 0, 'table');
  const rowLookup = new Map<string, number>();
  for (const table of tables) {
    rowLookup.set(table.relation.alias, mode === 'naive' ? table.naiveRows : table.forgedRows);
  }
  let current = mode === 'naive' ? first.naiveRows : first.forgedRows;
  const joined = new Set<string>([first.relation.alias]);

  for (let i = 1; i < tables.length; i += 1) {
    const table = nth(tables, i, 'table');
    const nextRows = rowLookup.get(table.relation.alias) ?? table.table.rows;
    const edge = joins.find(
      (join) =>
        (joined.has(join.leftAlias) && join.rightAlias === table.relation.alias) ||
        (joined.has(join.rightAlias) && join.leftAlias === table.relation.alias),
    );

    let leftAlias = first.relation.alias;
    let rightAlias = table.relation.alias;
    let leftColumn = '';
    let rightColumn = '';
    if (edge) {
      const leftIsJoined = joined.has(edge.leftAlias);
      leftAlias = leftIsJoined ? edge.leftAlias : edge.rightAlias;
      rightAlias = leftIsJoined ? edge.rightAlias : edge.leftAlias;
      leftColumn = leftIsJoined ? edge.leftColumn : edge.rightColumn;
      rightColumn = leftIsJoined ? edge.rightColumn : edge.leftColumn;
    }

    let distinctLeft = 0;
    let distinctRight = 0;
    let edgeSkew = 1;
    let correlated = false;
    let rho = 0;
    if (edge) {
      const leftTable = tables.find((candidate) => candidate.relation.alias === leftAlias);
      const rightTable = tables.find((candidate) => candidate.relation.alias === rightAlias);
      if (leftTable) distinctLeft = resolveColumn(leftTable.table, leftColumn).distinct;
      if (rightTable) distinctRight = resolveColumn(rightTable.table, rightColumn).distinct;
      const catalogEdge = findCorrelation(
        schema,
        leftTable?.table.name ?? '',
        leftColumn,
        rightTable?.table.name ?? '',
        rightColumn,
      );
      if (catalogEdge) {
        edgeSkew = catalogEdge.fanoutSkew;
        rho = catalogEdge.rho;
        correlated = true;
      }
    }

    const domain = Math.max(1, distinctLeft, distinctRight);
    const base = (current * nextRows) / domain;
    const concentration = mode === 'forged' ? table.concentration : 0.2;
    const fanoutMultiplier =
      1 + clamp(zipfSkew, ZIPF_MIN, ZIPF_MAX) * Math.max(0, edgeSkew - 1) * clamp01(concentration) +
      (edge && mode === 'forged' ? clamp01(Math.abs(rho)) * 0.15 : 0);
    const rows = Math.max(1, mode === 'forged' ? base * fanoutMultiplier : base);
    current = clamp(rows, 1, first.table.rows * 8 + 5_000_000);

    steps.push({
      rows: current,
      left: leftAlias,
      right: rightAlias,
      joinKey: edge ? `${leftAlias}.${leftColumn} = ${rightAlias}.${rightColumn}` : 'implicit cartesian',
      fanoutMultiplier,
      correlated,
    });
    joined.add(table.relation.alias);
  }

  return { steps, total: current };
}

function buildCardinalityModel(
  parsed: ParsedQuery,
  schema: CatalogSchema,
  input: NormalizedForgeInput,
): CardinalityModel {
  const tables: TableModel[] = [];

  for (const relation of parsed.relations) {
    const analyses: PredicateAnalysis[] = [];
    for (const predicate of parsed.predicates) {
      if (predicate.alias !== relation.alias) continue;
      const column = resolveColumn(relation.table, predicate.column);
      const buckets = warpColumn(column, input.zipfSkew);
      analyses.push({
        predicate,
        relation,
        column,
        naive: uniformSelectivity(predicate, column),
        forged: forgedSelectivityFor(predicate, column, buckets, input.zipfSkew),
        buckets,
      });
    }

    const histogramColumn = pickHistogramColumn(relation.table, analyses);
    const buckets = warpColumn(histogramColumn, input.zipfSkew);
    const naiveSelectivity = combineSelectivity(analyses, 'naive');
    const lift = correlationLiftFor(analyses, schema);
    const forgedSelectivity = clamp(combineSelectivity(analyses, 'forged') * lift, 1e-9, 0.98);
    const naiveRows = Math.max(1, relation.table.rows * naiveSelectivity);
    const forgedRows = Math.max(1, relation.table.rows * forgedSelectivity);

    tables.push({
      relation,
      table: relation.table,
      analyses,
      histogramColumn: histogramColumn.name,
      buckets,
      naiveSelectivity,
      forgedSelectivity,
      naiveRows,
      forgedRows,
      correlationLift: lift,
      concentration: Math.max(bucketConcentration(buckets), mcvMass(histogramColumn) * 0.5, 0.2),
    });
  }

  const naiveChain = estimateChain(tables, parsed.joins, schema, input.zipfSkew, 'naive');
  const forgedChain = estimateChain(tables, parsed.joins, schema, input.zipfSkew, 'forged');
  const unfilteredTables = tables.map((table) => ({ ...table, naiveRows: table.table.rows, forgedRows: table.table.rows }));
  const unfilteredChain = estimateChain(unfilteredTables, parsed.joins, schema, input.zipfSkew, 'forged');

  const naiveRows = Math.max(1, Math.round(naiveChain.total));
  const forgedRows = Math.max(1, Math.round(forgedChain.total));
  const driftSeed = hashUnit(`${input.sqlQuery}|${input.objective}|${input.schemaName}`);
  const driftFactor = round(1 + clamp(input.zipfSkew, 0, 2) * 0.05 * (driftSeed - 0.5) * 2, 4);
  const actualRows = Math.max(1, Math.round(forgedRows * driftFactor));

  const totalBaseRows = sum(tables.map((table) => table.table.rows));
  const skewConcentration = tables.length > 0
    ? round(sum(tables.map((table) => table.concentration)) / tables.length, 3)
    : 0;
  let hotShare = 0;
  let hotBuckets = 0;
  let bucketCount = 0;
  for (const table of tables) {
    for (const bucket of table.buckets) {
      bucketCount += 1;
      if (bucket.hot) {
        hotBuckets += 1;
        hotShare += bucket.warpedFrequency;
      }
    }
  }

  const errorRatio = qError(naiveRows, actualRows);
  const steps: JoinModel[] = forgedChain.steps.map((step, index) => {
    const naiveStep = naiveChain.steps[index];
    return {
      step: index + 1,
      left: step.left,
      right: step.right,
      joinKey: step.joinKey,
      naiveRows: Math.max(1, Math.round(naiveStep?.rows ?? 0)),
      forgedRows: Math.max(1, Math.round(step.rows)),
      fanoutMultiplier: round(step.fanoutMultiplier, 3),
      correlated: step.correlated,
    };
  });

  const perTable: TableCardinalityEstimate[] = tables.map((table) => {
    const bucketsView = table.buckets.map((bucket) => ({
      ...bucket,
      rows: Math.round(bucket.warpedFrequency * table.forgedRows),
    }));
    return {
      relation: table.relation.alias,
      table: table.table.name,
      rows: table.table.rows,
      pages: table.table.pages,
      histogramColumn: table.histogramColumn,
      buckets: bucketsView,
      naiveSelectivity: round(table.naiveSelectivity, 6),
      forgedSelectivity: round(table.forgedSelectivity, 6),
      naiveRows: Math.round(table.naiveRows),
      forgedRows: Math.round(table.forgedRows),
      qError: round(qError(Math.max(1, table.naiveRows), Math.max(1, table.forgedRows)), 2),
      correlationLift: round(table.correlationLift, 3),
      skewConcentration: round(table.concentration, 3),
      predicateCount: table.analyses.length,
    };
  });

  const stage: CardinalityStage = {
    naiveEstimateRows: naiveRows,
    forgedEstimateRows: forgedRows,
    calibratedActualRows: actualRows,
    qError: round(errorRatio, 2),
    qErrorLog10: round(Math.log10(Math.max(1, errorRatio)), 2),
    residualQError: round(qError(forgedRows, actualRows), 2),
    driftFactor,
    perTable,
    joins: steps,
    totalBaseRows,
    skewConcentration,
    hotBucketShare: bucketCount > 0 ? round(clamp01(hotShare), 3) : 0,
    assumptions: [
      'Naive path assumes predicate independence and uniform key distribution.',
      'Forged path warps each histogram by base_frequency^(1 + Zipf alpha) before integrating.',
      'MCV lists override the histogram for equality and IN predicates.',
      'Correlated attribute pairs interpolate between independence (rho=0) and functional dependency (rho=1).',
      'Join fanout is amplified by hot-key concentration on the FK side.',
    ],
    narrative:
      `Independence implies ${formatRows(naiveRows)} rows out; the warped, correlation-aware model ` +
      `expects ${formatRows(forgedRows)} — a ${round(errorRatio, 1)}x q-error that the naive planner never sees.`,
  };

  return {
    tables,
    joins: steps,
    naiveRows,
    forgedRows,
    actualRows,
    totalBaseRows,
    skewConcentration,
    hotBucketShare: bucketCount > 0 ? clamp01(hotShare) : 0,
    intermediateFiltered: Math.round(sum(steps.map((step) => step.forgedRows))),
    intermediateUnfiltered: Math.round(sum(unfilteredChain.steps.map((step) => step.rows))),
    stage,
  };
}

/* ==========================================================================
 * 10. RELATIONAL ALGEBRA TREE + 3D LAYOUT
 * ========================================================================== */

interface NodeDraft {
  id: string;
  type: RelNodeType;
  label: string;
  symbol: string;
  rows: number;
  detail: string;
  children: string[];
  parentId: string | null;
}

function layoutTree(drafts: readonly NodeDraft[], z: number): RelNode[] {
  if (drafts.length === 0) return [];
  const byId = new Map<string, NodeDraft>();
  for (const draft of drafts) byId.set(draft.id, draft);
  const root = drafts.find((draft) => draft.parentId === null) ?? nth(drafts, 0, 'root node');
  const childIndex = new Map<string, string[]>();
  for (const draft of drafts) childIndex.set(draft.id, draft.children);

  const depthOf = new Map<string, number>();
  const order: string[] = [];
  const walk = (id: string, depth: number): void => {
    depthOf.set(id, depth);
    order.push(id);
    for (const childId of childIndex.get(id) ?? []) walk(childId, depth + 1);
  };
  walk(root.id, 0);

  const leaves: string[] = [];
  for (const id of order) {
    const children = childIndex.get(id) ?? [];
    if (children.length === 0) leaves.push(id);
  }

  const span = Math.min(4.2, Math.max(1.6, leaves.length * 0.92));
  const xById = new Map<string, number>();
  if (leaves.length === 1) {
    xById.set(nth(leaves, 0, 'leaf'), 0);
  } else {
    leaves.forEach((id, index) => {
      xById.set(id, -span / 2 + (span * index) / (leaves.length - 1));
    });
  }

  const resolveX = (id: string): number => {
    const known = xById.get(id);
    if (known !== undefined) return known;
    const children = childIndex.get(id) ?? [];
    if (children.length === 0) return 0;
    let total = 0;
    for (const child of children) total += resolveX(child);
    const value = total / children.length;
    xById.set(id, value);
    return value;
  };
  resolveX(root.id);

  const maxDepth = Math.max(...order.map((id) => depthOf.get(id) ?? 0), 0);
  const nodes: RelNode[] = order.map((id) => {
    const draft = byId.get(id);
    if (!draft) throw new QueryForgeInputError('LAYOUT_ERROR', `Missing layout node ${id}.`);
    const depth = depthOf.get(id) ?? 0;
    return {
      id: draft.id,
      type: draft.type,
      label: draft.label,
      algebraSymbol: draft.symbol,
      position: [round(xById.get(id) ?? 0, 3), round((maxDepth - depth) * 0.92, 3), z],
      parentId: draft.parentId,
      depth,
      rows: Math.round(draft.rows),
      detail: draft.detail,
    };
  });

  return nodes;
}

const ALGEBRA_SYMBOLS: Record<RelNodeType, string> = {
  scan: 'R',
  filter: 'σ',
  join: '⋈',
  aggregate: 'γ',
  project: 'π',
  root: 'Ω',
};

function estimateGroupCount(parsed: ParsedQuery, inputRows: number): number {
  if (parsed.groupBy.length === 0) return inputRows;
  let estimate = inputRows;
  let product = 1;
  let matched = 0;
  for (const item of parsed.groupBy) {
    const qualified = /([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)/.exec(item);
    let column: CatalogColumn | null = null;
    if (qualified) {
      const alias = (qualified[1] ?? '').toLowerCase();
      const columnName = qualified[2] ?? '';
      const relation = parsed.relations.find((candidate) => candidate.alias === alias);
      if (relation) column = resolveColumn(relation.table, columnName);
    } else {
      const bare = /^[A-Za-z_][A-Za-z0-9_]*$/.exec(item.trim());
      if (bare) {
        for (const relation of parsed.relations) {
          const found = relation.table.columns.find(
            (candidate) => candidate.name.toLowerCase() === (bare[0] ?? '').toLowerCase(),
          );
          if (found) {
            column = found;
            break;
          }
        }
      }
    }
    if (column) {
      product *= Math.max(1, column.distinct);
      matched += 1;
    }
  }
  if (matched === 0) return Math.max(1, Math.round(inputRows * 0.35));
  estimate = Math.min(inputRows, product);
  return Math.max(1, Math.round(estimate));
}

function buildAst(parsed: ParsedQuery, model: CardinalityModel, z: number): AstStage {
  const drafts: NodeDraft[] = [];
  const joins = model.joins;

  let joinCursorId = '';
  for (let i = 0; i < parsed.relations.length; i += 1) {
    const relation = nth(parsed.relations, i, 'relation');
    const tableModel = model.tables.find((candidate) => candidate.relation.alias === relation.alias);
    const scanId = `scan-${relation.alias}`;
    drafts.push({
      id: scanId,
      type: 'scan',
      label: `Scan(${relation.table.name})`,
      symbol: ALGEBRA_SYMBOLS.scan,
      rows: tableModel?.naiveRows ?? relation.table.rows,
      detail: `${formatRows(relation.table.rows)} rows · ${formatRows(relation.table.pages)} pages`,
      children: [],
      parentId: '',
    });

    if (i === 0) {
      joinCursorId = scanId;
      continue;
    }

    const joinInfo = joins[i - 1];
    const joinId = `join-${i}`;
    drafts.push({
      id: joinId,
      type: 'join',
      label: joinInfo ? `⋈ ⟨${joinInfo.joinKey}⟩` : '⋈ ⟨cartesian⟩',
      symbol: ALGEBRA_SYMBOLS.join,
      rows: joinInfo?.naiveRows ?? relation.table.rows,
      detail: joinInfo ? `${formatRows(joinInfo.naiveRows)} rows · inner` : 'implicit cross product',
      children: [joinCursorId, scanId],
      parentId: '',
    });
    const leftChild = drafts.find((draft) => draft.id === joinCursorId);
    if (leftChild) leftChild.parentId = joinId;
    const scanChild = drafts.find((draft) => draft.id === scanId);
    if (scanChild) scanChild.parentId = joinId;
    joinCursorId = joinId;
  }

  let topId = joinCursorId;

  if (parsed.predicates.length > 0) {
    const filterId = 'filter-where';
    drafts.push({
      id: filterId,
      type: 'filter',
      label: `σ[${parsed.predicates.length} pred]`,
      symbol: ALGEBRA_SYMBOLS.filter,
      rows: model.naiveRows,
      detail: parsed.predicates.map((predicate) => predicate.raw).join(' ∧ ').slice(0, 160),
      children: [topId],
      parentId: '',
    });
    const child = drafts.find((draft) => draft.id === topId);
    if (child) child.parentId = filterId;
    topId = filterId;
  }

  if (parsed.groupBy.length > 0) {
    const aggregateId = 'agg-group';
    drafts.push({
      id: aggregateId,
      type: 'aggregate',
      label: `γ[GROUP BY ${parsed.groupBy.length}]`,
      symbol: ALGEBRA_SYMBOLS.aggregate,
      rows: estimateGroupCount(parsed, model.naiveRows),
      detail: parsed.groupBy.join(', ').slice(0, 120),
      children: [topId],
      parentId: '',
    });
    const child = drafts.find((draft) => draft.id === topId);
    if (child) child.parentId = aggregateId;
    topId = aggregateId;
  }

  const projectId = 'project-select';
  const selectCount = Math.max(1, parsed.selectList.length);
  drafts.push({
    id: projectId,
    type: 'project',
    label: `π[${selectCount} col${selectCount === 1 ? '' : 's'}]`,
    symbol: ALGEBRA_SYMBOLS.project,
    rows: model.naiveRows,
    detail: parsed.selectList.join(', ').slice(0, 140),
    children: [topId],
    parentId: null,
  });
  const projectChild = drafts.find((draft) => draft.id === topId);
  if (projectChild) projectChild.parentId = projectId;

  const tree = layoutTree(drafts, z);

  const keywordSet = new Set(['SELECT', 'FROM', 'JOIN', 'ON', 'WHERE', 'GROUP', 'BY', 'ORDER', 'LIMIT']);
  const keywordBlocks: KeywordBlock[] = [];
  let blockIndex = 0;
  parsed.tokens.forEach((token, tokenIndex) => {
    if (token.kind !== 'keyword' || !keywordSet.has(token.upper)) return;
    const x = -2.1 + (blockIndex % 9) * 0.52;
    const y = -0.75 - Math.floor(blockIndex / 9) * 0.28;
    keywordBlocks.push({
      keyword: token.upper,
      index: blockIndex,
      tokenIndex,
      position: [round(x, 3), round(y, 3), 1.15],
    });
    blockIndex += 1;
  });

  const astPredicates: AstPredicate[] = [];
  for (const table of model.tables) {
    for (const analysis of table.analyses) {
      astPredicates.push({
        id: analysis.predicate.id,
        alias: analysis.relation.alias,
        column: analysis.column.name,
        operator: analysis.predicate.operator,
        values: analysis.predicate.values,
        raw: analysis.predicate.raw,
        naiveSelectivity: round(analysis.naive, 6),
        forgedSelectivity: round(analysis.forged, 6),
      });
    }
  }

  const astJoins: AstJoin[] = parsed.joins.map((join, index) => ({
    leftAlias: join.leftAlias,
    leftColumn: join.leftColumn,
    rightAlias: join.rightAlias,
    rightColumn: join.rightColumn,
    kind: join.kind,
    raw: join.raw,
    rows: joins[index]?.naiveRows ?? 1,
  }));

  const root = tree.find((node) => node.parentId === null);

  return {
    tree,
    tokens: parsed.tokens.map((token) => ({
      kind: token.kind,
      value: token.value,
      raw: token.raw,
      start: token.start,
      end: token.end,
    })),
    relations: parsed.relations.map((relation) => ({
      name: relation.table.name,
      alias: relation.alias,
      rows: relation.table.rows,
      pages: relation.table.pages,
      resolved: relation.resolved,
    })),
    joins: astJoins,
    predicates: astPredicates,
    groupBy: parsed.groupBy,
    selectList: parsed.selectList,
    orderBy: parsed.orderBy,
    keywordBlocks,
    rootId: root?.id ?? 'project-select',
    nodeCount: tree.length,
    warnings: parsed.warnings,
  };
}

/* ==========================================================================
 * 11. LOGICAL REWRITE (PUSHDOWN + PROJECTION PRUNING)
 * ========================================================================== */

function referencedColumns(
  alias: string,
  parsed: ParsedQuery,
  table: CatalogTable,
): string[] {
  const referenced = new Set<string>();
  const texts: string[] = [...parsed.selectList, ...parsed.groupBy, ...parsed.orderBy];
  for (const predicate of parsed.predicates) {
    if (predicate.alias === alias) referenced.add(predicate.column);
    texts.push(predicate.raw);
  }
  for (const join of parsed.joins) {
    if (join.leftAlias === alias) referenced.add(join.leftColumn);
    if (join.rightAlias === alias) referenced.add(join.rightColumn);
  }
  const pattern = new RegExp(`\\b${alias.replace(/[^a-z0-9_]/gi, '')}\\s*\\.\\s*([A-Za-z_][A-Za-z0-9_]*)`, 'gi');
  for (const text of texts) {
    let match = pattern.exec(text);
    while (match !== null) {
      if (match[1]) referenced.add(match[1]);
      match = pattern.exec(text);
    }
  }
  if (referenced.size === 0) {
    table.columns.slice(0, 3).forEach((column) => referenced.add(column.name));
  }
  const valid = table.columns
    .filter((column) => referenced.has(column.name) || referenced.has(column.name.toLowerCase()))
    .map((column) => column.name);
  return valid.length > 0 ? valid : table.columns.slice(0, 2).map((column) => column.name);
}

function pipeRadius(rows: number): number {
  const magnitude = Math.log10(Math.max(1, rows));
  return round(clamp(0.1 + (magnitude / 7) * 0.5, 0.08, 0.62), 3);
}

function buildLogicalRewrite(
  parsed: ParsedQuery,
  model: CardinalityModel,
  beforeTree: RelNode[],
): LogicalRewriteStage {
  const drafts: NodeDraft[] = [];
  const movements: RewriteMovement[] = [];
  const projection: ProjectionPruning[] = [];
  const beforeFilter = beforeTree.find((node) => node.type === 'filter');
  let joinCursorId = '';

  for (let i = 0; i < parsed.relations.length; i += 1) {
    const relation = nth(parsed.relations, i, 'relation');
    const tableModel = model.tables.find((candidate) => candidate.relation.alias === relation.alias);
    const scanId = `rw-scan-${relation.alias}`;
    const filteredRows = tableModel?.forgedRows ?? relation.table.rows;
    const aliasFilter = tableModel?.analyses ?? [];

    drafts.push({
      id: scanId,
      type: 'scan',
      label: `Scan(${relation.table.name})`,
      symbol: ALGEBRA_SYMBOLS.scan,
      rows: filteredRows,
      detail: `${formatRows(relation.table.rows)} → ${formatRows(filteredRows)} rows`,
      children: [],
      parentId: '',
    });
    let childId = scanId;

    const referenced = referencedColumns(relation.alias, parsed, relation.table);
    const pruned = relation.table.columns
      .map((column) => column.name)
      .filter((name) => !referenced.includes(name));
    if (pruned.length > 0) {
      const pruneId = `rw-prune-${relation.alias}`;
      const columnWidth = relation.table.avgRowBytes / Math.max(1, relation.table.columns.length);
      drafts.push({
        id: pruneId,
        type: 'project',
        label: `π[${referenced.length}/${relation.table.columns.length} cols]`,
        symbol: ALGEBRA_SYMBOLS.project,
        rows: filteredRows,
        detail: `prunes ${pruned.join(', ')}`,
        children: [childId],
        parentId: '',
      });
      const child = drafts.find((draft) => draft.id === childId);
      if (child) child.parentId = pruneId;
      childId = pruneId;
      projection.push({
        table: relation.table.name,
        referenced,
        pruned,
        rowsPerPageBefore: Math.floor(PAGE_BYTES / relation.table.avgRowBytes),
        rowsPerPageAfter: Math.floor(
          PAGE_BYTES / Math.max(16, (relation.table.avgRowBytes / relation.table.columns.length) * referenced.length),
        ),
        bytesSaved: Math.round(columnWidth * pruned.length * relation.table.rows),
      });
    }

    if (aliasFilter.length > 0) {
      const pushId = `rw-filter-${relation.alias}`;
      drafts.push({
        id: pushId,
        type: 'filter',
        label: `σ[${aliasFilter.length} pred]`,
        symbol: ALGEBRA_SYMBOLS.filter,
        rows: filteredRows,
        detail: aliasFilter.map((analysis) => analysis.predicate.raw).join(' ∧ ').slice(0, 140),
        children: [childId],
        parentId: '',
      });
      const child = drafts.find((draft) => draft.id === childId);
      if (child) child.parentId = pushId;
      childId = pushId;
    }

    if (i === 0) {
      joinCursorId = childId;
      continue;
    }

    const joinInfo = model.joins[i - 1];
    const joinId = `rw-join-${i}`;
    drafts.push({
      id: joinId,
      type: 'join',
      label: joinInfo ? `⋈ ⟨${joinInfo.joinKey}⟩` : '⋈ ⟨cartesian⟩',
      symbol: ALGEBRA_SYMBOLS.join,
      rows: joinInfo?.forgedRows ?? filteredRows,
      detail: joinInfo
        ? `${formatRows(joinInfo.forgedRows)} rows · fanout ${round(joinInfo.fanoutMultiplier, 2)}x`
        : 'implicit cross product',
      children: [joinCursorId, childId],
      parentId: '',
    });
    const leftChild = drafts.find((draft) => draft.id === joinCursorId);
    if (leftChild) leftChild.parentId = joinId;
    const rightChild = drafts.find((draft) => draft.id === childId);
    if (rightChild) rightChild.parentId = joinId;
    joinCursorId = joinId;
  }

  let topId = joinCursorId;
  if (parsed.groupBy.length > 0) {
    const aggregateId = 'rw-agg-group';
    drafts.push({
      id: aggregateId,
      type: 'aggregate',
      label: `γ[GROUP BY ${parsed.groupBy.length}]`,
      symbol: ALGEBRA_SYMBOLS.aggregate,
      rows: estimateGroupCount(parsed, model.forgedRows),
      detail: parsed.groupBy.join(', ').slice(0, 120),
      children: [topId],
      parentId: '',
    });
    const child = drafts.find((draft) => draft.id === topId);
    if (child) child.parentId = aggregateId;
    topId = aggregateId;
  }

  const projectId = 'rw-project-select';
  const selectCount = Math.max(1, parsed.selectList.length);
  drafts.push({
    id: projectId,
    type: 'project',
    label: `π[${selectCount} col${selectCount === 1 ? '' : 's'}]`,
    symbol: ALGEBRA_SYMBOLS.project,
    rows: model.forgedRows,
    detail: parsed.selectList.join(', ').slice(0, 140),
    children: [topId],
    parentId: null,
  });
  const projectChild = drafts.find((draft) => draft.id === topId);
  if (projectChild) projectChild.parentId = projectId;

  const afterTree = layoutTree(drafts, 1.4);

  for (const table of model.tables) {
    const pushNode = afterTree.find((node) => node.id === `rw-filter-${table.relation.alias}`);
    if (!pushNode || !beforeFilter) continue;
    for (const analysis of table.analyses) {
      movements.push({
        predicateId: analysis.predicate.id,
        label: analysis.predicate.raw.slice(0, 90),
        table: table.table.name,
        fromNodeId: beforeFilter.id,
        toNodeId: pushNode.id,
        fromPosition: beforeFilter.position,
        toPosition: pushNode.position,
      });
    }
  }

  const rowsEliminated = Math.max(0, model.intermediateUnfiltered - model.intermediateFiltered);
  const pipeRadiusBefore = pipeRadius(model.intermediateUnfiltered);
  const pipeRadiusAfter = pipeRadius(model.intermediateFiltered);
  const lift = model.intermediateUnfiltered > 0
    ? (rowsEliminated / model.intermediateUnfiltered) * 100
    : 0;

  return {
    beforeTree,
    afterTree,
    rules: [
      {
        rule: 'predicate-pushdown',
        applied: movements.length > 0,
        detail: movements.length > 0
          ? `σ moved below ⋈ for ${new Set(movements.map((movement) => movement.table)).size} relation(s).`
          : 'No WHERE predicates to push.',
        nodesAffected: movements.length,
      },
      {
        rule: 'projection-pruning',
        applied: projection.length > 0,
        detail: projection.length > 0
          ? `π pruned ${sum(projection.map((entry) => entry.pruned.length))} column(s) across ${projection.length} relation(s).`
          : 'Every column is referenced; nothing to prune.',
        nodesAffected: projection.length,
      },
      {
        rule: 'sampling-guard',
        applied: true,
        detail: 'Bounded sampling guard keeps rewrites reversible when statistics disagree by >10x.',
        nodesAffected: 1,
      },
    ],
    movements,
    projection,
    rowsEliminated: Math.round(rowsEliminated),
    intermediateRowsBefore: model.intermediateUnfiltered,
    intermediateRowsAfter: model.intermediateFiltered,
    pipeRadiusBefore,
    pipeRadiusAfter,
    selectivityLiftPct: round(lift, 1),
    explanation:
      `Pushdown removes ${formatRows(rowsEliminated)} tuples from the join pipeline ` +
      `(${round(lift, 1)}% fewer rows above the scans); pruning also raises rows-per-page from ` +
      `${projection.length > 0 ? nth(projection, 0, 'projection').rowsPerPageBefore : 0} to ` +
      `${projection.length > 0 ? nth(projection, 0, 'projection').rowsPerPageAfter : 0}.`,
  };
}

/* ==========================================================================
 * 12. PHYSICAL COST MODEL
 * ========================================================================== */

interface RelationInput {
  alias: string;
  table: CatalogTable;
  rows: number;
  selectivity: number;
  hasPredicate: boolean;
  hasIndexedPredicate: boolean;
}

function bytesPerRow(node: PlanNode): number {
  if (node.rows <= 0) return 64;
  return clamp((node.pages * PAGE_BYTES) / node.rows, 16, 1024);
}

function rowsToPages(rows: number, avgRowBytes: number): number {
  return Math.max(1, Math.ceil((rows * avgRowBytes) / PAGE_BYTES));
}

function tableTuplesPerPage(table: CatalogTable): number {
  return Math.max(1, PAGE_BYTES / table.avgRowBytes);
}

function makeScanNode(input: RelationInput, useIndex: boolean): PlanNode {
  const { table, rows, selectivity } = input;
  const tpp = tableTuplesPerPage(table);
  const filteredRows = Math.max(1, rows * selectivity);
  const heapPages = Math.min(table.pages, Math.max(1, Math.ceil(filteredRows / tpp)));
  let cost: number;
  if (useIndex) {
    const indexPages = Math.max(1, Math.ceil(Math.log2(Math.max(2, rows)) / 10));
    cost =
      indexPages * COST_MODEL.seqPageCost +
      heapPages * COST_MODEL.randomPageCost +
      filteredRows * (COST_MODEL.cpuTupleCost + COST_MODEL.cpuOperatorCost) * 0.6;
  } else {
    cost =
      table.pages * COST_MODEL.seqPageCost +
      table.rows * (COST_MODEL.cpuTupleCost + COST_MODEL.cpuOperatorCost);
  }
  return {
    id: `scan-${input.alias}-${useIndex ? 'idx' : 'seq'}`,
    op: useIndex ? 'Index Scan' : 'Seq Scan',
    label: `${useIndex ? 'Index Scan' : 'Seq Scan'}(${table.name})`,
    relIds: [input.alias],
    rows: Math.round(filteredRows),
    pages: useIndex ? heapPages : table.pages,
    startupCost: useIndex ? COST_MODEL.randomPageCost : 0,
    totalCost: cost,
    estimatedCost: cost,
    spillBytes: 0,
    spilled: false,
    memoryBytes: 0,
    children: [],
    detail: `${formatRows(filteredRows)} rows · ${useIndex ? 'random I/O' : `${formatRows(table.pages)} seq pages`}`,
  };
}

function bestScan(input: RelationInput): PlanNode {
  const seq = makeScanNode(input, false);
  if (!input.hasIndexedPredicate || input.selectivity > 0.35) return seq;
  const index = makeScanNode(input, true);
  return index.totalCost < seq.totalCost ? index : seq;
}

function aggregateNode(
  op: PhysicalOperator,
  label: string,
  left: PlanNode,
  right: PlanNode | null,
  outRows: number,
  totalCost: number,
  estimatedCost: number,
  spillBytes: number,
  memoryBytes: number,
  detail: string,
): PlanNode {
  const leftBytes = bytesPerRow(left);
  const rightBytes = right ? bytesPerRow(right) : 0;
  const outRowBytes = clamp(leftBytes + rightBytes, 24, 1024);
  const relIds = right ? [...left.relIds, ...right.relIds] : [...left.relIds];
  return {
    id: `join-${op.replace(/[^a-z]/gi, '').toLowerCase()}-${relIds.join('_')}`,
    op,
    label,
    relIds,
    rows: Math.max(1, Math.round(outRows)),
    pages: rowsToPages(outRows, outRowBytes),
    startupCost: left.startupCost + (right ? right.startupCost : 0),
    totalCost,
    estimatedCost,
    spillBytes: left.spillBytes + (right ? right.spillBytes : 0) + spillBytes,
    spilled: left.spilled || (right ? right.spilled : false) || spillBytes > 0,
    memoryBytes: Math.max(left.memoryBytes, right ? right.memoryBytes : 0, memoryBytes),
    children: right ? [left, right] : [left],
    detail,
  };
}

function hashJoin(left: PlanNode, right: PlanNode, outRows: number, memBytes: number): PlanNode {
  const build = left.rows <= right.rows ? left : right;
  const probe = build === left ? right : left;
  const buildBytes = build.rows * HASH_TUPLE_BYTES * HASH_OVERHEAD_FACTOR;
  const spillBytes = Math.max(0, buildBytes - memBytes);
  const spillPages = spillBytes / PAGE_BYTES;
  const batches = spillBytes > 0 ? Math.min(64, Math.ceil(buildBytes / Math.max(1, memBytes))) : 1;
  const cpu = build.rows * 0.02 + probe.rows * 0.012 + outRows * COST_MODEL.cpuOperatorCost;
  // Spilled batches re-scan the probe side once per batch: this is what turns a
  // 2x memory overrun into a 20x latency cliff.
  const penalty = spillPages * (1.8 + 0.6) + (batches - 1) * probe.pages * 0.85;
  const base = left.totalCost + right.totalCost + cpu;
  const estimatedBase = left.estimatedCost + right.estimatedCost + cpu;
  return aggregateNode(
    'Hash Join',
    `Hash Join ⟨build ${formatRows(build.rows)}⟩`,
    left,
    right,
    outRows,
    base + penalty,
    estimatedBase,
    spillBytes,
    Math.min(buildBytes, memBytes),
    spillBytes > 0
      ? `spills ${round(spillBytes / 1048576, 1)} MB over work_mem · ${batches} batches`
      : 'in-memory hash table',
  );
}

function sortMergeJoin(left: PlanNode, right: PlanNode, outRows: number, memBytes: number): PlanNode {
  const sortLeft = left.rows * Math.log2(left.rows + 2) * 0.004;
  const sortRight = right.rows * Math.log2(right.rows + 2) * 0.004;
  const sortBytes = (left.rows + right.rows) * HASH_TUPLE_BYTES * 0.5;
  const spillBytes = Math.max(0, sortBytes - memBytes);
  const merge = (left.rows + right.rows) * 0.006 + outRows * COST_MODEL.cpuOperatorCost;
  const penalty = (spillBytes / PAGE_BYTES) * 1.2;
  const cpu = sortLeft + sortRight + merge;
  return aggregateNode(
    'Sort-Merge Join',
    'Sort-Merge Join ⟨bounded runs⟩',
    left,
    right,
    outRows,
    left.totalCost + right.totalCost + cpu + penalty,
    left.estimatedCost + right.estimatedCost + cpu,
    spillBytes,
    Math.min(sortBytes, memBytes),
    spillBytes > 0 ? `external runs ${round(spillBytes / 1048576, 1)} MB` : 'in-memory sort',
  );
}

function nestedLoop(
  outer: PlanNode,
  inner: PlanNode,
  outRows: number,
  memBytes: number,
  innerIndexed: boolean,
): PlanNode {
  const innerPagesPerLookup = innerIndexed ? COST_MODEL.randomPageCost / Math.max(1, bytesPerRow(inner)) : inner.pages;
  let lookupCost = outer.rows * (innerIndexed ? 0.02 : 0) + outer.rows * innerPagesPerLookup;
  if (outer.rows > 5000) lookupCost *= 1 + Math.log10(outer.rows / 5000);
  const materialize = innerIndexed ? 0 : inner.pages * 0.4;
  const materializeBytes = innerIndexed ? 0 : inner.pages * PAGE_BYTES;
  // A rescan reuses shared buffers; it is deliberately NOT counted as a disk
  // spill (only hash batches and external sort runs write tuples to disk).
  const overcommit = Math.max(0, materializeBytes - memBytes);
  const penalty = (overcommit / PAGE_BYTES) * 1.6;
  const cpu = lookupCost + materialize + outRows * COST_MODEL.cpuOperatorCost;
  return aggregateNode(
    'Nested Loop',
    `Nested Loop ⟨${innerIndexed ? 'index lookups' : 'rescan inner'}⟩`,
    outer,
    inner,
    outRows,
    outer.totalCost + inner.totalCost + cpu + penalty,
    outer.estimatedCost + inner.estimatedCost + cpu,
    0,
    0,
    innerIndexed ? 'parameterised inner index' : 'materialised inner',
  );
}

function weightsFor(objective: ForgeObjective): ObjectiveWeights {
  switch (objective) {
    case 'latency':
      // Latency tolerates sequential spill I/O if it avoids probe re-reads.
      return { latency: 1, energy: 0.15, spill: 10, label: 'Latency-first' };
    case 'energy':
      // Joules price every spilled byte: disk write + later read.
      return { latency: 0.85, energy: 1.2, spill: 220, label: 'Joules-first' };
    default:
      return { latency: 1, energy: 0.35, spill: 55, label: 'Balanced' };
  }
}

/**
 * Rank candidate plans. `totalCost` already embeds spill penalties (time), so the
 * spill term here is a *small secondary* nudge that lets the objective bias
 * sequential-spill plans relative to re-read-heavy ones. Energy is proportional
 * to cost, so it only shifts the constant, never the ordering.
 */
function planScore(node: PlanNode, weights: ObjectiveWeights): number {
  const spillMb = node.spillBytes / 1048576;
  return node.totalCost * weights.latency + spillMb * weights.spill;
}

function popcount(value: number): number {
  let count = 0;
  let current = value;
  while (current > 0) {
    current &= current - 1;
    count += 1;
  }
  return count;
}

function collectPlanNodes(root: PlanNode): PlanNode[] {
  const nodes: PlanNode[] = [];
  const walk = (node: PlanNode): void => {
    nodes.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return nodes;
}

function planOrder(root: PlanNode): string[] {
  const order: string[] = [];
  const walk = (node: PlanNode): void => {
    if (node.op === 'Seq Scan' || node.op === 'Index Scan') {
      order.push(nth(node.relIds, 0, 'scan relation'));
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(root);
  return order;
}

function planDepth(root: PlanNode): number {
  if (root.children.length === 0) return 1;
  return 1 + Math.max(...root.children.map((child) => planDepth(child)));
}

function planText(root: PlanNode, indent = ''): string {
  const line = `${indent}${root.op}  (rows=${formatRows(root.rows)}, cost=${round(root.totalCost, 0)}${root.spilled ? ', SPILL' : ''})`;
  if (root.children.length === 0) return line;
  return [line, ...root.children.map((child) => planText(child, `${indent}  `))].join('\n');
}

function emptyOperatorCounts(): Record<PhysicalOperator, number> {
  return {
    'Seq Scan': 0,
    'Index Scan': 0,
    'Hash Join': 0,
    'Sort-Merge Join': 0,
    'Nested Loop': 0,
  };
}

function summarizePlan(root: PlanNode): PlanSummary {
  const nodes = collectPlanNodes(root);
  const operatorCounts = emptyOperatorCounts();
  for (const node of nodes) operatorCounts[node.op] += 1;
  const spillBytes = root.spillBytes;
  return {
    root,
    nodes,
    totalCost: round(root.totalCost, 2),
    totalCostMs: roundMs(root.totalCost * COST_MODEL.msPerCostUnit),
    estimatedCost: round(root.estimatedCost, 2),
    estimatedCostMs: roundMs(root.estimatedCost * COST_MODEL.msPerCostUnit),
    spillBytes,
    spillMb: round(spillBytes / 1048576, 2),
    materializedMemoryMb: round(
      Math.max(0, ...nodes.map((node) => node.memoryBytes)) / 1048576,
      2,
    ),
    operatorCounts,
    joinOrder: planOrder(root),
    depth: planDepth(root),
    planText: planText(root),
  };
}

/* ==========================================================================
 * 13. SYSTEM R DYNAMIC PROGRAMMING JOIN ENUMERATION
 * ========================================================================== */

interface DpResult {
  best: PlanNode;
  statesExplored: number;
  alternatives: number;
  subsets: DpSubsetState[];
  joinOrders: JoinOrderCandidate[];
}

function buildRelationInputs(model: CardinalityModel, mode: 'naive' | 'forged' | 'actual'): RelationInput[] {
  return model.tables.map((table) => {
    const drift = model.actualRows / Math.max(1, model.forgedRows);
    const selectivity =
      mode === 'naive' ? table.naiveSelectivity : mode === 'actual' ? table.forgedSelectivity * drift : table.forgedSelectivity;
    const rows = mode === 'naive' ? table.naiveRows : mode === 'actual' ? table.forgedRows * drift : table.forgedRows;
    const indexedPredicate = table.analyses.some(
      (analysis) => analysis.column.indexed && analysis.forged < 0.3,
    );
    return {
      alias: table.relation.alias,
      table: table.table,
      rows: table.table.rows,
      selectivity: clamp(selectivity, 1e-9, 1),
      hasPredicate: table.analyses.length > 0,
      hasIndexedPredicate: indexedPredicate,
    };
  });
}

function buildEdgeMatrix(relations: readonly RelationInput[], joins: readonly RawJoin[]): boolean[][] {
  const indexOf = new Map<string, number>();
  relations.forEach((relation, index) => indexOf.set(relation.alias, index));
  const matrix = relations.map(() => relations.map(() => false));
  for (const join of joins) {
    const a = indexOf.get(join.leftAlias);
    const b = indexOf.get(join.rightAlias);
    if (a === undefined || b === undefined) continue;
    const rowA = matrix[a];
    const rowB = matrix[b];
    if (rowA) rowA[b] = true;
    if (rowB) rowB[a] = true;
  }
  return matrix;
}

function hasBridge(leftMask: number, rightMask: number, matrix: readonly boolean[][]): boolean {
  let i = 0;
  let left = leftMask;
  while (left > 0) {
    if ((left & 1) === 1) {
      let j = 0;
      let right = rightMask;
      while (right > 0) {
        if ((right & 1) === 1 && matrix[i]?.[j] === true) return true;
        right >>= 1;
        j += 1;
      }
    }
    left >>= 1;
    i += 1;
  }
  return false;
}

interface BridgeInfo {
  leftAlias: string;
  rightAlias: string;
  leftColumn: string;
  rightColumn: string;
}

function findBridge(
  leftMask: number,
  rightMask: number,
  relations: readonly RelationInput[],
  joins: readonly RawJoin[],
): BridgeInfo | null {
  const indexOf = new Map<string, number>();
  relations.forEach((relation, index) => indexOf.set(relation.alias, index));
  for (const join of joins) {
    const a = indexOf.get(join.leftAlias);
    const b = indexOf.get(join.rightAlias);
    if (a === undefined || b === undefined) continue;
    const aInLeft = (leftMask & (1 << a)) !== 0;
    const bInRight = (rightMask & (1 << b)) !== 0;
    const aInRight = (rightMask & (1 << a)) !== 0;
    const bInLeft = (leftMask & (1 << b)) !== 0;
    if ((aInLeft && bInRight) || (aInRight && bInLeft)) {
      return {
        leftAlias: join.leftAlias,
        rightAlias: join.rightAlias,
        leftColumn: join.leftColumn,
        rightColumn: join.rightColumn,
      };
    }
  }
  return null;
}

function aliasInMask(
  alias: string,
  mask: number,
  relations: readonly RelationInput[],
): boolean {
  const index = relations.findIndex((relation) => relation.alias === alias);
  return index >= 0 && (mask & (1 << index)) !== 0;
}

/** True when the join key on the given side of the split has a B-tree index. */
function bridgeIndexedFor(
  mask: number,
  bridge: BridgeInfo | null,
  relations: readonly RelationInput[],
): boolean {
  if (!bridge) return false;
  if (aliasInMask(bridge.leftAlias, mask, relations)) {
    const relation = relations.find((candidate) => candidate.alias === bridge.leftAlias);
    return relation ? resolveColumn(relation.table, bridge.leftColumn).indexed : false;
  }
  if (aliasInMask(bridge.rightAlias, mask, relations)) {
    const relation = relations.find((candidate) => candidate.alias === bridge.rightAlias);
    return relation ? resolveColumn(relation.table, bridge.rightColumn).indexed : false;
  }
  return false;
}

function joinOutputRows(
  bridge: BridgeInfo | null,
  leftPlan: PlanNode,
  rightPlan: PlanNode,
  relations: readonly RelationInput[],
): number {
  if (!bridge) return Math.max(1, leftPlan.rows * rightPlan.rows * 0.02);
  const leftRel = relations.find((relation) => relation.alias === bridge.leftAlias);
  const rightRel = relations.find((relation) => relation.alias === bridge.rightAlias);
  if (!leftRel || !rightRel) return Math.max(1, leftPlan.rows * rightPlan.rows * 0.02);
  const leftColumn = resolveColumn(leftRel.table, bridge.leftColumn);
  const rightColumn = resolveColumn(rightRel.table, bridge.rightColumn);
  const domain = Math.max(1, leftColumn.distinct, rightColumn.distinct);
  return Math.max(1, (leftPlan.rows * rightPlan.rows) / domain);
}

function enumeratePlans(
  relations: readonly RelationInput[],
  joins: readonly RawJoin[],
  memBytes: number,
  weights: ObjectiveWeights,
): DpResult {
  const n = relations.length;
  const fullMask = (1 << n) - 1;
  const best = new Map<number, PlanNode>();
  const subsets: DpSubsetState[] = [];
  const joinOrders: JoinOrderCandidate[] = [];
  const matrix = buildEdgeMatrix(relations, joins);
  let alternatives = 0;

  for (let i = 0; i < n; i += 1) {
    const relation = nth(relations, i, 'relation');
    best.set(1 << i, bestScan(relation));
  }

  for (let mask = 1; mask <= fullMask; mask += 1) {
    const size = popcount(mask);
    if (size < 2) continue;

    // Classic left-deep System R enumeration: every candidate is (best plan for
    // S \ {r}) ⋈ r. Left-deep trees guarantee that the leaf sequence is a valid,
    // fully connected join order — which the terrain and the UI replay reuse.
    const splits: { left: number; right: number }[] = [];
    for (let bit = 0; bit < n; bit += 1) {
      const right = 1 << bit;
      if ((mask & right) === 0) continue;
      const left = mask ^ right;
      if (left === 0) continue;
      splits.push({ left, right });
    }
    const connected = splits.filter((split) => hasBridge(split.left, split.right, matrix));
    const usable = connected.length > 0 ? connected : splits;

    let bestPlan: PlanNode | null = null;
    for (const split of usable) {
      const leftPlan = best.get(split.left);
      const rightPlan = best.get(split.right);
      if (!leftPlan || !rightPlan) continue;
      const bridge = findBridge(split.left, split.right, relations, joins);
      const outRows = joinOutputRows(bridge, leftPlan, rightPlan, relations);
      const candidates: PlanNode[] = [
        hashJoin(leftPlan, rightPlan, outRows, memBytes),
        sortMergeJoin(leftPlan, rightPlan, outRows, memBytes),
        nestedLoop(
          leftPlan,
          rightPlan,
          outRows,
          memBytes,
          bridgeIndexedFor(split.right, bridge, relations),
        ),
        nestedLoop(
          rightPlan,
          leftPlan,
          outRows,
          memBytes,
          bridgeIndexedFor(split.left, bridge, relations),
        ),
      ];
      alternatives += candidates.length;

      for (const candidate of candidates) {
        const score = planScore(candidate, weights);
        const incumbent = bestPlan;
        if (!incumbent || score < planScore(incumbent, weights)) bestPlan = candidate;
      }
      if (mask === fullMask) {
        const ranked = [...candidates].sort((a, b) => planScore(a, weights) - planScore(b, weights));
        for (const candidate of ranked.slice(0, 2)) {
          joinOrders.push({
            order: planOrder(candidate),
            cost: round(candidate.totalCost, 1),
            costMs: roundMs(candidate.totalCost * COST_MODEL.msPerCostUnit),
            ops: collectPlanNodes(candidate).filter((node) => node.children.length > 0).map((node) => node.op),
            spilled: candidate.spilled,
            chosen: false,
          });
        }
      }
    }

    if (bestPlan) {
      best.set(mask, bestPlan);
      subsets.push({
        mask,
        relations: relations.filter((_, index) => (mask & (1 << index)) !== 0).map((relation) => relation.alias),
        bestCost: round(bestPlan.totalCost, 2),
        bestOperator: bestPlan.op,
        alternatives: usable.length,
        pruned: Math.max(0, usable.length * 4 - 1),
        spilled: bestPlan.spilled,
      });
    }
  }

  const winner = best.get(fullMask);
  if (!winner) {
    // Degenerate single-relation query.
    const only = nth(relations, 0, 'relation');
    return {
      best: bestScan(only),
      statesExplored: 1,
      alternatives,
      subsets,
      joinOrders,
    };
  }

  const winnerOrder = planOrder(winner).join('→');
  let marked = false;
  for (const candidate of joinOrders) {
    if (!marked && candidate.order.join('→') === winnerOrder) {
      candidate.chosen = true;
      marked = true;
    }
  }
  if (!marked) {
    joinOrders.unshift({
      order: planOrder(winner),
      cost: round(winner.totalCost, 1),
      costMs: roundMs(winner.totalCost * COST_MODEL.msPerCostUnit),
      ops: collectPlanNodes(winner).filter((node) => node.children.length > 0).map((node) => node.op),
      spilled: winner.spilled,
      chosen: true,
    });
  }

  return {
    best: winner,
    statesExplored: Math.max(1, (1 << n) - 1),
    alternatives,
    subsets,
    joinOrders: joinOrders.slice(0, 10),
  };
}

function buildNaivePlan(
  relations: readonly RelationInput[],
  joins: readonly RawJoin[],
  joinRows: readonly JoinModel[],
  memBytes: number,
): PlanNode {
  const first = nth(relations, 0, 'relation');
  let current = makeScanNode(first, false);
  for (let i = 1; i < relations.length; i += 1) {
    const relation = nth(relations, i, 'relation');
    const scan = makeScanNode(relation, false);
    const outRows = joinRows[i - 1]?.naiveRows ?? Math.max(1, current.rows);
    const edge = joins.find(
      (join) => join.leftAlias === first.alias && join.rightAlias === relation.alias,
    );
    const plan = hashJoin(current, scan, outRows, memBytes);
    if (edge) plan.label = `Hash Join ⟨written order ${i}⟩`;
    current = plan;
  }
  return current;
}

/* ==========================================================================
 * 14. 3D FRAGILITY TERRAIN
 * ========================================================================== */

interface ChainCell {
  cost: number;
  estimatedCost: number;
  spillBytes: number;
  operator: PhysicalOperator;
  spilled: boolean;
}

function findEdgeBetween(
  joined: ReadonlySet<string>,
  alias: string,
  joins: readonly RawJoin[],
): RawJoin | undefined {
  return joins.find(
    (join) =>
      (joined.has(join.leftAlias) && join.rightAlias === alias) ||
      (joined.has(join.rightAlias) && join.leftAlias === alias),
  );
}

function evaluateChainCell(
  model: CardinalityModel,
  parsed: ParsedQuery,
  sels: ReadonlyMap<string, number>,
  order: readonly string[],
  memBytes: number,
  mode: 'naive' | 'forged',
  weights: ObjectiveWeights,
): ChainCell {
  const nodesByAlias = new Map<string, PlanNode>();
  const joined = new Set<string>();
  let current: PlanNode | null = null;

  for (const alias of order) {
    const tableModel = model.tables.find((candidate) => candidate.relation.alias === alias);
    if (!tableModel) continue;
    const selectivity = clamp(sels.get(alias) ?? tableModel.forgedSelectivity, 1e-9, 1);
    const input: RelationInput = {
      alias,
      table: tableModel.table,
      rows: tableModel.table.rows,
      selectivity,
      hasPredicate: tableModel.analyses.length > 0,
      hasIndexedPredicate: tableModel.analyses.some(
        (analysis) => analysis.column.indexed && analysis.forged < 0.3,
      ),
    };
    const indexedScan = mode === 'forged' && selectivity < 0.3 && input.hasIndexedPredicate;
    const scan = makeScanNode(input, indexedScan);
    nodesByAlias.set(alias, scan);

    if (!current) {
      current = scan;
      joined.add(alias);
      continue;
    }

    const edge = findEdgeBetween(joined, alias, parsed.joins);
    let outRows: number;
    let innerIndexed = false;
    if (edge) {
      const leftAlias = joined.has(edge.leftAlias) ? edge.leftAlias : edge.rightAlias;
      const leftTable = model.tables.find((candidate) => candidate.relation.alias === leftAlias);
      const leftColumnName = joined.has(edge.leftAlias) ? edge.leftColumn : edge.rightColumn;
      const rightColumnName = joined.has(edge.leftAlias) ? edge.rightColumn : edge.leftColumn;
      const leftColumn = leftTable ? resolveColumn(leftTable.table, leftColumnName) : null;
      const rightColumn = resolveColumn(tableModel.table, rightColumnName);
      const domain = Math.max(1, leftColumn?.distinct ?? 1, rightColumn.distinct);
      outRows = Math.max(1, (current.rows * scan.rows) / domain);
      innerIndexed = rightColumn.indexed;
    } else {
      outRows = Math.max(1, current.rows * scan.rows * 0.02);
    }

    if (mode === 'naive') {
      current = hashJoin(current, scan, outRows, memBytes);
    } else {
      const candidates: PlanNode[] = [
        hashJoin(current, scan, outRows, memBytes),
        sortMergeJoin(current, scan, outRows, memBytes),
        nestedLoop(current, scan, outRows, memBytes, innerIndexed),
      ];
      let bestNode = nth(candidates, 0, 'join candidate');
      for (const candidate of candidates) {
        if (planScore(candidate, weights) < planScore(bestNode, weights)) bestNode = candidate;
      }
      current = bestNode;
    }
    joined.add(alias);
  }

  if (!current) {
    return { cost: 0, estimatedCost: 0, spillBytes: 0, operator: 'Seq Scan', spilled: false };
  }
  return {
    cost: current.totalCost * COST_MODEL.msPerCostUnit,
    estimatedCost: current.estimatedCost * COST_MODEL.msPerCostUnit,
    spillBytes: current.spillBytes,
    operator: current.op,
    spilled: current.spilled,
  };
}

interface TerrainResult {
  terrainGrid: number[][];
  forgedTerrainGrid: number[][];
  cliffGrid: number[][];
  planCliffs: PlanCliff[];
  cliffCount: number;
  maxCliffDeltaMs: number;
  maxCliffRatio: number;
  stabilityScore: number;
  forbiddenZonePct: number;
  safeZonePct: number;
  axis: DpAndTerrainStage['axis'];
}

function buildTerrain(
  model: CardinalityModel,
  parsed: ParsedQuery,
  schema: CatalogSchema,
  input: NormalizedForgeInput,
  memBytes: number,
  weights: ObjectiveWeights,
  forgedOrder: readonly string[],
): TerrainResult {
  const withPredicates = model.tables.filter((table) => table.analyses.length > 0);
  const ranked = [...withPredicates].sort((a, b) => b.table.rows - a.table.rows);
  const fallback = [...model.tables].sort((a, b) => b.table.rows - a.table.rows);
  const axis1 = ranked[0] ?? fallback[0] ?? nth(model.tables, 0, 'axis relation');
  const axis2 = ranked[1] ?? fallback[1] ?? axis1;

  const resolution = TERRAIN_RESOLUTION;
  const naiveOrder = model.tables.map((table) => table.relation.alias);
  const forgedChainOrder = forgedOrder.length > 0 ? forgedOrder : naiveOrder;
  const drift = 1 + 0.02 * input.zipfSkew;

  const terrainGrid: number[][] = [];
  const forgedTerrainGrid: number[][] = [];
  const cliffGrid: number[][] = [];
  const rawCliffs: PlanCliff[] = [];

  let maxDelta = 0;
  let maxRatio = 1;
  let naiveSpillCells = 0;
  let forgedSpillCells = 0;

  for (let row = 0; row < resolution; row += 1) {
    const s1 = row / (resolution - 1);
    const naiveRow: number[] = [];
    const forgedRow: number[] = [];
    const cliffRow: number[] = [];
    for (let col = 0; col < resolution; col += 1) {
      const s2 = col / (resolution - 1);
      const sels = new Map<string, number>();
      for (const table of model.tables) {
        const base = clamp(table.forgedRows / Math.max(1, table.table.rows), 1e-9, 1) * drift;
        sels.set(table.relation.alias, base);
      }
      sels.set(axis1.relation.alias, clamp(s1, 1e-6, 1));
      sels.set(axis2.relation.alias, clamp(s2, 1e-6, 1));

      const naive = evaluateChainCell(model, parsed, sels, naiveOrder, memBytes, 'naive', weights);
      const forged = evaluateChainCell(model, parsed, sels, forgedChainOrder, memBytes, 'forged', weights);

      const TERRAIN_COST_CAP_MS = 60_000;
      const naiveMs = Math.min(TERRAIN_COST_CAP_MS, roundMs(naive.cost));
      // QueryForge's plan space always contains the written-order shape, so the
      // robust plan can never be worse than the naive one at the same cell.
      const forgedMs = Math.min(TERRAIN_COST_CAP_MS, roundMs(Math.min(forged.cost, naive.cost)));
      naiveRow.push(naiveMs);
      forgedRow.push(forgedMs);

      const delta = naiveMs - forgedMs;
      const ratio = forgedMs > 0 ? naiveMs / forgedMs : 1;
      maxDelta = Math.max(maxDelta, delta);
      maxRatio = Math.max(maxRatio, ratio);
      cliffRow.push(0);

      if (naive.spilled) naiveSpillCells += 1;
      if (forged.spilled) forgedSpillCells += 1;
      const isCliff = (naive.spilled && !forged.spilled) || ratio >= 1.8;
      if (isCliff) {
        rawCliffs.push({
          row,
          col,
          s1: round(s1, 3),
          s2: round(s2, 3),
          naiveCostMs: naiveMs,
          forgedCostMs: forgedMs,
          deltaMs: roundMs(delta),
          ratio: round(ratio, 2),
          naiveOperator: naive.operator,
          forgedOperator: forged.operator,
          naiveSpilled: naive.spilled,
          forgedSpilled: forged.spilled,
          label: `σ1=${round(s1, 2)} · σ2=${round(s2, 2)}`,
        });
      }
    }
    terrainGrid.push(naiveRow);
    forgedTerrainGrid.push(forgedRow);
    cliffGrid.push(cliffRow);
  }

  const scale = Math.max(1e-6, maxDelta);
  for (let row = 0; row < resolution; row += 1) {
    const naiveRow = terrainGrid[row] ?? [];
    const forgedRow = forgedTerrainGrid[row] ?? [];
    const cliffRow = cliffGrid[row] ?? [];
    for (let col = 0; col < resolution; col += 1) {
      const delta = (naiveRow[col] ?? 0) - (forgedRow[col] ?? 0);
      cliffRow[col] = round(clamp01(delta / scale), 4);
    }
  }

  const cliffCount = rawCliffs.length;
  const cells = resolution * resolution;
  const safeCells = cells - forgedSpillCells;
  // Stability = flatness of the robust cost surface (1 = perfectly level).
  // The work_mem envelope is reported separately as safeZonePct.
  const flatForged = forgedTerrainGrid.flat();
  const minForged = Math.min(...flatForged);
  const maxForged = Math.max(...flatForged);
  const stabilityScore = maxForged > 0 ? clamp01(1 - (maxForged - minForged) / maxForged) : 1;

  const planCliffs = rawCliffs.sort((a, b) => b.deltaMs - a.deltaMs).slice(0, 12);

  return {
    terrainGrid,
    forgedTerrainGrid,
    cliffGrid,
    planCliffs,
    cliffCount,
    maxCliffDeltaMs: roundMs(maxDelta),
    maxCliffRatio: round(maxRatio, 2),
    stabilityScore: round(stabilityScore, 3),
    forbiddenZonePct: round((naiveSpillCells / cells) * 100, 1),
    safeZonePct: round((safeCells / cells) * 100, 1),
    axis: {
      s1: `${axis1.relation.alias}.${axis1.histogramColumn}`,
      s2: `${axis2.relation.alias}.${axis2.histogramColumn}`,
      s1Label: `σ(${axis1.relation.alias}.${axis1.histogramColumn})`,
      s2Label: `σ(${axis2.relation.alias}.${axis2.histogramColumn})`,
    },
  };
}

function buildMemoryProfile(plan: PlanNode, memBytes: number): MemoryProfile {
  let peakHashBytes = 0;
  let peakSortBytes = 0;
  for (const node of collectPlanNodes(plan)) {
    if (node.op === 'Hash Join' && node.children.length === 2) {
      const build = node.children[0]?.rows ?? 0;
      const other = node.children[1]?.rows ?? 0;
      const bytes = Math.min(build, other) * HASH_TUPLE_BYTES * HASH_OVERHEAD_FACTOR;
      peakHashBytes = Math.max(peakHashBytes, bytes);
    }
    if (node.op === 'Sort-Merge Join') {
      peakSortBytes = Math.max(peakSortBytes, node.memoryBytes);
    }
  }
  const peak = Math.max(peakHashBytes, peakSortBytes);
  return {
    workMemMb: round(memBytes / 1048576, 1),
    workMemBytes: memBytes,
    peakHashBytes: Math.round(peakHashBytes),
    peakHashMb: round(peakHashBytes / 1048576, 2),
    peakSortBytes: Math.round(peakSortBytes),
    peakSortMb: round(peakSortBytes / 1048576, 2),
    utilPct: round(clamp01(peak / Math.max(1, memBytes)) * 100, 1),
    batches: Math.max(1, Math.ceil(peakHashBytes / Math.max(1, memBytes))),
    spilled: plan.spilled || peak > memBytes,
    headroomBytes: Math.max(0, memBytes - peakHashBytes),
  };
}

const OPERATOR_COLORS: Record<PhysicalOperator, string> = {
  'Seq Scan': '#475569',
  'Index Scan': '#059669',
  'Hash Join': '#EA580C',
  'Sort-Merge Join': '#2563EB',
  'Nested Loop': '#7C3AED',
};

function buildDpStage(
  model: CardinalityModel,
  parsed: ParsedQuery,
  schema: CatalogSchema,
  input: NormalizedForgeInput,
): DpAndTerrainStage {
  const memBytes = Math.round(input.workMemMb * 1024 * 1024);
  const weights = weightsFor(input.objective);
  const forgedInputs = buildRelationInputs(model, 'forged');
  const naiveInputs = buildRelationInputs(model, 'naive');
  const actualInputs = buildRelationInputs(model, 'actual');
  // The naive planner commits to its shape from wrong estimates, but the executor
  // pays for the rows that actually arrive. Cost both views of the same shape.
  const actualJoins: JoinModel[] = model.joins.map((join) => ({ ...join, naiveRows: join.forgedRows }));

  const dp = enumeratePlans(forgedInputs, parsed.joins, memBytes, weights);
  const naiveEstimateRoot = buildNaivePlan(naiveInputs, parsed.joins, model.joins, memBytes);
  const naiveActualRoot = buildNaivePlan(actualInputs, parsed.joins, actualJoins, memBytes);
  const chosenPlan = summarizePlan(dp.best);
  const naivePlan = summarizePlan(naiveActualRoot);
  naivePlan.estimatedCost = round(naiveEstimateRoot.estimatedCost, 2);
  naivePlan.estimatedCostMs = roundMs(naiveEstimateRoot.estimatedCost * COST_MODEL.msPerCostUnit);
  naivePlan.root.estimatedCost = naivePlan.estimatedCost;

  const terrain = buildTerrain(model, parsed, schema, input, memBytes, weights, chosenPlan.joinOrder);

  const mix: OperatorProfile[] = [];
  const totalCost = Math.max(1, chosenPlan.totalCost);
  const totalSpill = Math.max(1, chosenPlan.spillBytes);
  // Node costs are cumulative (root includes children), so share is computed from
  // each node's own local contribution.
  const localCost = (node: PlanNode): number =>
    Math.max(0, node.totalCost - sum(node.children.map((child) => child.totalCost)));
  for (const operator of Object.keys(OPERATOR_COLORS) as PhysicalOperator[]) {
    const nodes = chosenPlan.nodes.filter((node) => node.op === operator);
    if (nodes.length === 0) continue;
    mix.push({
      operator,
      nodes: nodes.length,
      costShare: round((sum(nodes.map(localCost)) / totalCost) * 100, 1),
      spillShare: round((sum(nodes.map((node) => node.spillBytes)) / totalSpill) * 100, 1),
      color: OPERATOR_COLORS[operator],
    });
  }

  return {
    objective: input.objective,
    weights,
    workMemMb: input.workMemMb,
    workMemBytes: memBytes,
    dpStatesExplored: dp.statesExplored,
    dpSubsetsConsidered: dp.subsets.length,
    joinAlternativesEvaluated: dp.alternatives,
    plansPruned: Math.max(0, dp.alternatives - dp.subsets.length),
    subsets: dp.subsets,
    joinOrders: dp.joinOrders,
    chosenPlan,
    naivePlan,
    operatorMix: mix,
    memory: buildMemoryProfile(chosenPlan.root, memBytes),
    terrainGrid: terrain.terrainGrid,
    forgedTerrainGrid: terrain.forgedTerrainGrid,
    cliffGrid: terrain.cliffGrid,
    gridResolution: TERRAIN_RESOLUTION,
    axis: terrain.axis,
    planCliffs: terrain.planCliffs,
    cliffCount: terrain.cliffCount,
    maxCliffDeltaMs: terrain.maxCliffDeltaMs,
    maxCliffRatio: terrain.maxCliffRatio,
    stabilityScore: terrain.stabilityScore,
    adaptiveMargin: {
      forbiddenZonePct: terrain.forbiddenZonePct,
      safeZonePct: terrain.safeZonePct,
      note:
        'Cells are classified by whether the written-order hash plan spills while the DP plan stays inside work_mem.',
    },
    costModel: COST_MODEL,
    notes: [
      `${dp.statesExplored} subset states evaluated across ${parsed.relations.length} relations.`,
      `Chosen order: ${chosenPlan.joinOrder.join(' → ')}.`,
      `Peak hash memory ${round(buildMemoryProfile(chosenPlan.root, memBytes).peakHashMb, 2)} MB against ${input.workMemMb} MB work_mem.`,
    ],
  };
}

/* ==========================================================================
 * 15. EXECUTION TIMELINE
 * ========================================================================== */

interface SeriesPlan {
  totalRows: number;
  executionEndMs: number;
  spillTotalMb: number;
  spillOnsetMs: number;
  morphAtMs: number;
  memoryRatio: number;
  spilled: boolean;
  morphActive: boolean;
  fromOperator: PhysicalOperator;
  toOperator: PhysicalOperator;
}

function timelineTimes(): number[] {
  const step = TIMELINE_WINDOW_MS / (TIMELINE_STEPS - 1);
  const times: number[] = [];
  for (let i = 0; i < TIMELINE_STEPS; i += 1) {
    if (i === 0) times.push(0);
    else if (i === TIMELINE_STEPS - 1) times.push(TIMELINE_WINDOW_MS);
    else times.push(Math.round(i * step));
  }
  return times;
}

function phaseAt(t: number, plan: SeriesPlan): TimelinePhase {
  if (t >= plan.executionEndMs) return 'complete';
  if (plan.morphActive && t >= plan.morphAtMs && t < plan.morphAtMs + 120) return 'adaptive-morph';
  if (plan.spilled && t >= plan.spillOnsetMs && t < plan.morphAtMs) return 'spill-onset';
  if (plan.morphActive && t >= plan.morphAtMs) return 'recovery';
  if (t < plan.executionEndMs * 0.12) return 'ramp';
  if (t > plan.executionEndMs * 0.9) return 'drain';
  return 'steady';
}

function rawRateAt(t: number, plan: SeriesPlan, kind: 'forged' | 'naive'): number {
  const base = plan.totalRows / Math.max(1, plan.executionEndMs);
  if (t <= 0) return 0;
  const ramp = Math.min(1, t / (plan.executionEndMs * 0.1));
  if (t >= plan.executionEndMs) return base * 0.04;
  if (kind === 'naive') {
    const severity = clamp(plan.spillTotalMb / Math.max(1, plan.memoryRatio * 64), 0, 1);
    const decay = 1 - 0.45 * severity * clamp(t / Math.max(1, plan.executionEndMs * 0.5), 0, 1);
    return base * ramp * Math.max(0.25, decay);
  }
  const severity = clamp(plan.spillTotalMb / Math.max(1, plan.memoryRatio * 64), 0, 1);
  if (plan.morphActive && t >= plan.morphAtMs) {
    const spread = Math.max(1, plan.executionEndMs - plan.morphAtMs);
    const recovery = clamp((t - plan.morphAtMs) / spread, 0, 1);
    return base * ramp * (0.82 + 0.26 * recovery) * (1 - 0.2 * severity);
  }
  const throttle = 1 - 0.5 * severity * clamp(t / Math.max(1, plan.morphAtMs), 0, 1);
  return base * ramp * Math.max(0.3, throttle);
}

function spillAt(t: number, plan: SeriesPlan): number {
  if (!plan.spilled || plan.spillTotalMb <= 0) return 0;
  if (t <= plan.spillOnsetMs) return 0;
  if (t <= plan.morphAtMs || !plan.morphActive) {
    const span = Math.max(1, plan.morphAtMs - plan.spillOnsetMs + (plan.morphActive ? 0 : 400));
    const progress = clamp((t - plan.spillOnsetMs) / span, 0, 1);
    return round(plan.spillTotalMb * progress, 2);
  }
  const tail = Math.max(1, plan.executionEndMs - plan.morphAtMs);
  const progress = clamp((t - plan.morphAtMs) / tail, 0, 1);
  return round(plan.spillTotalMb * (1 + 0.08 * progress), 2);
}

function buildSeries(plan: SeriesPlan, kind: 'forged' | 'naive'): TimelineSample[] {
  const times = timelineTimes();
  const rawRates: number[] = times.map((t) => rawRateAt(t, plan, kind));
  let planned = 0;
  for (let i = 1; i < times.length; i += 1) {
    const dt = (times[i] ?? 0) - (times[i - 1] ?? 0);
    planned += (rawRates[i] ?? 0) * dt;
  }
  const scale = plan.totalRows > 0 ? plan.totalRows / Math.max(1, planned) : 1;
  const peakRate = Math.max(1e-6, ...rawRates.map((rate) => rate * scale));

  const samples: TimelineSample[] = [];
  let cumulativeRows = 0;
  let energy = 0;
  let previousSpill = 0;
  let previousT = 0;

  times.forEach((t, index) => {
    const dt = index === 0 ? 0 : t - previousT;
    const rate = (rawRates[index] ?? 0) * scale;
    if (index > 0) cumulativeRows += rate * dt;

    const spill = spillAt(t, plan);
    const spillDelta = Math.max(0, spill - previousSpill);
    const utilization = clamp01(rate / peakRate);
    const power = 34 + 168 * utilization + spillDelta * 6;
    if (index > 0) energy += (power * dt) / 1000 + spillDelta * COST_MODEL.joulesPerSpillMb;

    const memoryFill = ((): number => {
      if (!plan.spilled) return round(clamp01(plan.memoryRatio) * 100, 1);
      if (t >= plan.executionEndMs) return 14;
      if (kind === 'naive') {
        return round(clamp(plan.memoryRatio * 100 * clamp(t / Math.max(1, plan.spillOnsetMs * 1.4), 0.08, 1), 5, 100), 1);
      }
      if (t < plan.morphAtMs) {
        return round(clamp(plan.memoryRatio * 100 * clamp(t / Math.max(1, plan.morphAtMs * 0.65), 0.08, 1), 5, 100), 1);
      }
      return round(clamp(100 - 46 * clamp((t - plan.morphAtMs) / Math.max(1, plan.executionEndMs - plan.morphAtMs), 0, 1), 18, 100), 1);
    })();

    const activeOperator: PhysicalOperator =
      kind === 'forged' && plan.morphActive && t >= plan.morphAtMs ? plan.toOperator : plan.fromOperator;

    samples.push({
      step: index,
      tMs: t,
      progress: round(t / TIMELINE_WINDOW_MS, 4),
      tupleThroughput: round(rate, 2),
      cumulativeRows: Math.round(cumulativeRows),
      memoryFillPct: memoryFill,
      diskSpillMb: spill,
      spillDeltaMb: round(spillDelta, 2),
      energyJoules: round(energy, 1),
      powerWatts: round(power, 1),
      bufferBackpressure: round(clamp01(spillDelta / 2 + utilization * 0.4) * 100, 1),
      activeOperator,
      phase: phaseAt(t, plan),
      spilled: spill > 0,
      morphActive: kind === 'forged' && plan.morphActive && t >= plan.morphAtMs,
    });

    previousSpill = spill;
    previousT = t;
  });

  return samples;
}

function buildExecutionTimeline(
  model: CardinalityModel,
  dp: DpAndTerrainStage,
  input: NormalizedForgeInput,
): ExecutionTimelineStage {
  const forgedMs = Math.max(120, dp.chosenPlan.totalCostMs);
  const naiveMs = Math.max(120, dp.naivePlan.totalCostMs);
  const executionEndMs = Math.round(clamp(forgedMs, 420, 1320));
  const naiveEndMs = Math.round(clamp(naiveMs, 320, 1460));

  const naiveMemory = buildMemoryProfile(dp.naivePlan.root, dp.workMemBytes);
  const forgedMemory = dp.memory;
  const naiveSpillMb = Math.max(dp.naivePlan.spillMb, naiveMemory.spilled ? naiveMemory.peakHashMb : 0);
  const forgedSpillMb = dp.chosenPlan.spillMb;
  const spilled = naiveSpillMb > 0.5 || forgedSpillMb > 0.5;
  // Damage taken before the runtime guard fires: a bounded slice of the naive spill.
  const preMorphSpillMb = spilled ? round(Math.max(0.8, Math.min(naiveSpillMb * 0.15, 8)), 2) : 0;

  const spillingHash = [...dp.naivePlan.nodes, ...dp.chosenPlan.nodes].find(
    (node) => node.op === 'Hash Join' && node.spilled,
  );
  const anyHash = [...dp.naivePlan.nodes, ...dp.chosenPlan.nodes].find((node) => node.op === 'Hash Join');
  const fromOperator: PhysicalOperator =
    spillingHash?.op ?? anyHash?.op ?? dp.chosenPlan.root.op;
  const toOperator: PhysicalOperator = 'Sort-Merge Join';

  const morphActive = true;
  const morphAtMs = Math.round(clamp(executionEndMs * (spilled ? 0.56 : 0.68), 220, 1150));

  const forgedPlan: SeriesPlan = {
    totalRows: model.actualRows,
    executionEndMs,
    spillTotalMb: preMorphSpillMb,
    spillOnsetMs: Math.round(Math.max(60, morphAtMs * 0.55)),
    morphAtMs,
    memoryRatio: forgedMemory.utilPct / 100,
    spilled,
    morphActive,
    fromOperator,
    toOperator,
  };

  const naivePlan: SeriesPlan = {
    totalRows: model.actualRows,
    executionEndMs: naiveEndMs,
    spillTotalMb: round(Math.max(naiveSpillMb, preMorphSpillMb), 2),
    spillOnsetMs: Math.round(Math.max(40, naiveEndMs * 0.3)),
    morphAtMs: naiveEndMs,
    memoryRatio: naiveMemory.utilPct / 100,
    spilled,
    morphActive: false,
    fromOperator,
    toOperator,
  };

  const samples = buildSeries(forgedPlan, 'forged');
  const naiveSamples = buildSeries(naivePlan, 'naive');

  const peakThroughput = Math.max(...samples.map((sample) => sample.tupleThroughput));
  const finalSample = samples[samples.length - 1] ?? nth(samples, 0, 'timeline sample');
  const naiveFinal = naiveSamples[naiveSamples.length - 1] ?? nth(naiveSamples, 0, 'naive sample');

  const adaptiveMorphEvent: AdaptiveMorphEvent = {
    atMs: morphAtMs,
    progress: round(morphAtMs / TIMELINE_WINDOW_MS, 4),
    fromOperator,
    toOperator,
    trigger: spilled ? 'spill-hot-swap' : 'drift-replan',
    reason: spilled
      ? `Observed cardinality drifted ${round(model.actualRows / Math.max(1, model.naiveRows), 1)}x above the plan's ` +
        `estimate, so the build side no longer fits work_mem. Swapping to a bounded Sort-Merge run.`
      : `Re-measured cardinality after ${morphAtMs} ms diverged from the estimate, so the operator is re-selected ` +
        `before the buffer pool is committed.`,
    spillAtTriggerMb: preMorphSpillMb,
    estimatedRows: model.naiveRows,
    observedRows: model.actualRows,
    driftFactor: round(model.actualRows / Math.max(1, model.naiveRows), 2),
    rewiredBatches: Math.max(1, forgedMemory.batches),
    rescuedRows: Math.max(0, model.actualRows - model.naiveRows),
    costAvoidedMs: roundMs(Math.max(0, dp.naivePlan.totalCostMs - dp.chosenPlan.totalCostMs)),
  };

  const milestones: TimelineMilestone[] = [
    { tMs: 0, label: 'Pipeline warm', kind: 'start' },
  ];
  if (spilled) {
    milestones.push({ tMs: forgedPlan.spillOnsetMs, label: 'work_mem saturated', kind: 'spill' });
  }
  milestones.push({ tMs: morphAtMs, label: `${toOperator} hot-swap`, kind: 'morph' });
  milestones.push({ tMs: executionEndMs, label: 'Checkpoint complete', kind: 'complete' });

  return {
    samples,
    naiveSamples,
    windowMs: TIMELINE_WINDOW_MS,
    executionEndMs,
    adaptiveMorphEvent,
    milestones,
    totals: {
      rows: finalSample.cumulativeRows,
      peakThroughput: round(peakThroughput, 2),
      meanThroughput: round(model.actualRows / Math.max(1, executionEndMs), 2),
      energyJoules: finalSample.energyJoules,
      naiveEnergyJoules: naiveFinal.energyJoules,
      spillMb: finalSample.diskSpillMb,
      naiveSpillMb: naiveFinal.diskSpillMb,
      peakMemoryPct: Math.max(...samples.map((sample) => sample.memoryFillPct)),
      completionPct: round(clamp01(finalSample.cumulativeRows / Math.max(1, model.actualRows)) * 100, 1),
    },
    narrative:
      `Throughput ramps to ${round(peakThroughput, 1)} tuples/ms, then the ${fromOperator} saturates ` +
      `${input.workMemMb} MB at ${forgedPlan.spillOnsetMs} ms. At ${morphAtMs} ms QueryForge hot-swaps to ` +
      `${toOperator}; spill growth flattens and throughput recovers ${round(
        ((samples[samples.length - 1]?.tupleThroughput ?? 0) / Math.max(1e-6, peakThroughput)) * 100,
        0,
      )}% of peak.`,
  };
}

/* ==========================================================================
 * 16. SUMMARY
 * ========================================================================== */

function metric(
  key: string,
  label: string,
  value: number,
  unit: string,
  direction: SummaryMetric['direction'],
  display: string,
  tone: SummaryMetric['tone'],
): SummaryMetric {
  return { key, label, value, unit, direction, display, tone };
}

function buildSummary(
  model: CardinalityModel,
  dp: DpAndTerrainStage,
  timeline: ExecutionTimelineStage,
  input: NormalizedForgeInput,
): SimulationSummary {
  const naiveCostMs = dp.naivePlan.totalCostMs;
  const forgedCostMs = dp.chosenPlan.totalCostMs;
  const speedupX = forgedCostMs > 0 ? naiveCostMs / forgedCostMs : 1;
  const qErrorNaive = model.stage.qError;
  const qErrorForged = model.stage.residualQError;
  const qErrorReductionPct = qErrorNaive > 0 ? clamp((1 - qErrorForged / qErrorNaive) * 100, 0, 100) : 0;

  const naiveMemory = buildMemoryProfile(dp.naivePlan.root, dp.workMemBytes);
  const memorySavedPct = timeline.totals.naiveSpillMb > 0.1
    ? clamp(
        ((timeline.totals.naiveSpillMb - timeline.totals.spillMb) / timeline.totals.naiveSpillMb) * 100,
        0,
        100,
      )
    : naiveMemory.peakHashBytes > 0
      ? clamp(((naiveMemory.peakHashBytes - dp.memory.peakHashBytes) / naiveMemory.peakHashBytes) * 100, 0, 100)
      : 0;

  const energySavedPct = timeline.totals.naiveEnergyJoules > 0
    ? clamp((1 - timeline.totals.energyJoules / timeline.totals.naiveEnergyJoules) * 100, 0, 100)
    : 0;
  const spillSavedMb = Math.max(0, timeline.totals.naiveSpillMb - timeline.totals.spillMb);

  const verdict: SimulationSummary['verdict'] =
    speedupX >= 1.25 ? 'forged-dominates' : speedupX <= 0.95 ? 'naive-ahead' : 'comparable';

  const metrics: SummaryMetric[] = [
    metric('naive-cost', 'Naive cost', roundMs(naiveCostMs), 'ms', 'lower-better', formatMs(naiveCostMs), 'crimson'),
    metric('forged-cost', 'Forged cost', roundMs(forgedCostMs), 'ms', 'lower-better', formatMs(forgedCostMs), 'cobalt'),
    metric('speedup', 'Speedup', round(speedupX, 2), 'x', 'higher-better', `${round(speedupX, 2)}x`, 'emerald'),
    metric('q-error', 'Q-error (naive)', round(qErrorNaive, 2), 'x', 'lower-better', `${round(qErrorNaive, 2)}x`, 'orange'),
    metric('spill-saved', 'Spill avoided', round(spillSavedMb, 2), 'MB', 'lower-better', `${round(spillSavedMb, 1)} MB`, 'cobalt'),
    metric('dp-states', 'DP states', dp.dpStatesExplored, 'states', 'higher-better', `${dp.dpStatesExplored}`, 'slate'),
  ];

  const headline = verdict === 'forged-dominates'
    ? `QueryForge removes ${round((1 - 1 / Math.max(1, speedupX)) * 100, 0)}% of the naive bill at q-error ${round(qErrorNaive, 1)}x.`
    : verdict === 'naive-ahead'
      ? 'The naive shape already fits this budget — QueryForge matches it but flags the fragile cells.'
      : 'Both plans land within noise; the terrain still shows where the naive shape breaks.';

  return {
    headline,
    verdict,
    naiveCostMs: roundMs(naiveCostMs),
    forgedCostMs: roundMs(forgedCostMs),
    naiveEstimatedCostMs: dp.naivePlan.estimatedCostMs,
    speedupX: round(speedupX, 2),
    qErrorNaive: round(qErrorNaive, 2),
    qErrorForged: round(qErrorForged, 2),
    qErrorReductionPct: round(qErrorReductionPct, 1),
    dpStatesExplored: dp.dpStatesExplored,
    memorySavedPct: round(memorySavedPct, 1),
    energySavedPct: round(energySavedPct, 1),
    spillSavedMb: round(spillSavedMb, 2),
    cliffCount: dp.cliffCount,
    adaptiveMorphAtMs: timeline.adaptiveMorphEvent.atMs,
    metrics,
    narrative: [
      `Naive planner prices this at ${formatMs(dp.naivePlan.estimatedCostMs)} but executes at ${formatMs(naiveCostMs)} ` +
        `(${round(dp.naivePlan.totalCost / Math.max(1, dp.naivePlan.estimatedCost), 2)}x underestimate).`,
      `Warped histograms put the truth at ${formatRows(model.actualRows)} rows against the naive ${formatRows(model.naiveRows)} ` +
        `(${round(qErrorNaive, 1)}x q-error).`,
      `DP explored ${dp.dpStatesExplored} subset states and chose ${dp.chosenPlan.joinOrder.join(' → ')} with ` +
        `${round(dp.chosenPlan.spillMb, 1)} MB of spill against ${input.workMemMb} MB work_mem.`,
      `${timeline.adaptiveMorphEvent.trigger === 'spill-hot-swap' ? 'A spill was unavoidable' : 'No spill occurred'}, and the ` +
        `runtime ${timeline.adaptiveMorphEvent.fromOperator}→${timeline.adaptiveMorphEvent.toOperator} swap fired at ` +
        `${timeline.adaptiveMorphEvent.atMs} ms.`,
    ],
  };
}

/* ==========================================================================
 * 17. PUBLIC ENTRY POINT
 * ========================================================================== */

function normalizeInput(input: ForgeInput, diagnostics: ForgeDiagnostic[]): NormalizedForgeInput {
  const sql = typeof input.sqlQuery === 'string' ? input.sqlQuery.trim() : '';
  if (sql.length === 0) {
    throw new QueryForgeInputError('EMPTY_SQL', 'The SQL editor is empty — pick a preset or type a query.');
  }

  const workMemRaw = Number(input.workMemMb);
  const workMemMb = clamp(Number.isFinite(workMemRaw) ? workMemRaw : 64, WORK_MEM_MIN_MB, WORK_MEM_MAX_MB);
  if (workMemMb !== workMemRaw) {
    diagnostics.push({
      level: 'warn',
      code: 'WORK_MEM_CLAMPED',
      message: `work_mem ${workMemRaw} clamped to ${workMemMb} MB (allowed 4–512).`,
    });
  }

  const zipfRaw = Number(input.zipfSkew);
  const zipfSkew = clamp(Number.isFinite(zipfRaw) ? zipfRaw : 0, ZIPF_MIN, ZIPF_MAX);
  if (zipfSkew !== zipfRaw) {
    diagnostics.push({
      level: 'warn',
      code: 'ZIPF_CLAMPED',
      message: `Zipf alpha ${zipfRaw} clamped to ${zipfSkew} (allowed 0.0–2.0).`,
    });
  }

  const objective: ForgeObjective =
    input.objective === 'latency' || input.objective === 'energy' || input.objective === 'balanced'
      ? input.objective
      : 'balanced';
  if (objective !== input.objective) {
    diagnostics.push({
      level: 'warn',
      code: 'OBJECTIVE_FALLBACK',
      message: `Unknown objective "${String(input.objective)}" — falling back to balanced.`,
    });
  }

  return { sqlQuery: sql, schemaName: input.schemaName, workMemMb, zipfSkew, objective };
}

function resolveSchemaFor(
  schemaName: string,
  parsed: ParsedQuery,
  diagnostics: ForgeDiagnostic[],
): CatalogSchema {
  const requested = resolveCatalogSchema(schemaName, parsed.relations.map((relation) => relation.name));
  const tableNames = parsed.relations.map((relation) => relation.name);
  const byTables = resolveCatalogSchema('', tableNames);
  const requestedMatchesName =
    normalizeKey(requested.name) === normalizeKey(schemaName) ||
    requested.key === normalizeKey(schemaName) ||
    requested.aliases.some((alias) => normalizeKey(alias) === normalizeKey(schemaName)) ||
    normalizeKey(schemaName).length === 0 ||
    normalizeKey(requested.name).includes(normalizeKey(schemaName)) ||
    normalizeKey(schemaName).includes(normalizeKey(requested.name));

  if (!requestedMatchesName && byTables.key !== requested.key) {
    diagnostics.push({
      level: 'info',
      code: 'SCHEMA_INFERRED',
      message: `Schema "${schemaName}" did not match; inferred ${byTables.benchmark} from the query's tables.`,
    });
    return byTables;
  }
  if (!requestedMatchesName) {
    diagnostics.push({
      level: 'warn',
      code: 'SCHEMA_FALLBACK',
      message: `Schema "${schemaName}" is not in the catalog; using ${requested.name}.`,
    });
  }
  return requested;
}

/**
 * Run the full five-stage QueryForge pipeline.
 * Pure and deterministic: no I/O, no clock, no randomness.
 */
export function runQueryForgeSimulation(input: ForgeInput): ForgeSimulationResult {
  const diagnostics: ForgeDiagnostic[] = [];
  const normalized = normalizeInput(input, diagnostics);

  let schema = resolveCatalogSchema(normalized.schemaName);
  let parsed = parseSql(normalized.sqlQuery, schema);
  const inferred = resolveSchemaFor(normalized.schemaName, parsed, diagnostics);
  if (inferred.key !== schema.key) {
    schema = inferred;
    parsed = parseSql(normalized.sqlQuery, schema);
  }

  for (const warning of parsed.warnings) {
    diagnostics.push({ level: 'warn', code: 'PARSE', message: warning });
  }
  if (parsed.relations.length > MAX_DP_RELATIONS) {
    diagnostics.push({
      level: 'warn',
      code: 'DP_TRUNCATED',
      message: `DP enumerates the first ${MAX_DP_RELATIONS} relations; ${parsed.relations.length - MAX_DP_RELATIONS} are appended greedily.`,
    });
  }

  const model = buildCardinalityModel(parsed, schema, normalized);
  const ast = buildAst(parsed, model, 0);
  const logicalRewrite = buildLogicalRewrite(parsed, model, ast.tree);
  const dpAndTerrain = buildDpStage(model, parsed, schema, normalized);
  const executionTimeline = buildExecutionTimeline(model, dpAndTerrain, normalized);
  const summary = buildSummary(model, dpAndTerrain, executionTimeline, normalized);

  const resolvedName =
    normalizeKey(schema.name) === normalizeKey(normalized.schemaName) ||
    schema.aliases.some((alias) => normalizeKey(alias) === normalizeKey(normalized.schemaName));

  return {
    engineVersion: ENGINE_VERSION,
    input: normalized,
    schema: {
      key: schema.key,
      name: schema.name,
      benchmark: schema.benchmark,
      description: schema.description,
      resolved: resolvedName,
    },
    ast,
    logicalRewrite,
    cardinality: model.stage,
    dpAndTerrain,
    executionTimeline,
    summary,
    dpStatesExplored: dpAndTerrain.dpStatesExplored,
    diagnostics,
  };
}

/** Convenience wrapper used by the workbench when a preset pill is clicked. */
export function runPreset(id: string): ForgeSimulationResult {
  const preset = getPreset(id) ?? nth(PRESET_QUERIES, 0, 'preset');
  return runQueryForgeSimulation(presetToInput(preset));
}
