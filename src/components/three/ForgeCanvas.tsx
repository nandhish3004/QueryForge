'use client';

/**
 * ForgeCanvas — the 5-stage "Precision CAD Studio" scene.
 *
 * Strictly presentational: every number comes from the pure optimizer engine.
 * Light theme, studio lighting, contact shadows and black CAD edges so each
 * operator reads like a machined part on an off-white drafting table.
 */

import { Canvas, useFrame } from '@react-three/fiber';
import { CameraControls, ContactShadows, Edges, Environment, Grid, Html, Line } from '@react-three/drei';
import {
  Component,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  type ElementRef,
  type ReactNode,
} from 'react';
import * as THREE from 'three';

import type {
  AdaptiveMorphEvent,
  AstStage,
  ForgeSimulationResult,
  LogicalRewriteStage,
  PhysicalOperator,
  PlanNode,
  RelNode,
  TableCardinalityEstimate,
} from '@/lib/optimizer/engine';

/* -------------------------------------------------------------------------- */
/*  Tokens                                                                     */
/* -------------------------------------------------------------------------- */

export interface ForgeCanvasProps {
  result: ForgeSimulationResult;
  activeStage: 1 | 2 | 3 | 4 | 5;
  timelineProgress: number;
  viewMode: 'naive' | 'split' | 'forged';
}

type Vec3 = [number, number, number];

const COLOR = {
  studio: '#F6F8FA',
  paper: '#FFFFFF',
  line: '#CBD5E1',
  grid: '#E2E8F0',
  ink: '#0F172A',
  steel: '#475569',
  cobalt: '#2563EB',
  orange: '#EA580C',
  crimson: '#DC2626',
  emerald: '#059669',
  amber: '#F59E0B',
} as const;

const NODE_COLOR: Record<RelNode['type'], string> = {
  scan: COLOR.steel,
  filter: COLOR.orange,
  join: COLOR.cobalt,
  aggregate: COLOR.emerald,
  project: COLOR.ink,
  root: COLOR.ink,
};

const CAMERA_SHOTS: Record<1 | 2 | 3 | 4 | 5, { pos: Vec3; target: Vec3 }> = {
  1: { pos: [0.2, 0.55, 6.4], target: [0, 0.15, 0] },
  2: { pos: [3.3, 1.5, 5.7], target: [0, -0.1, 0] },
  3: { pos: [0.1, 1.6, 5.6], target: [0, -0.15, 0] },
  4: { pos: [3.1, 3.0, 5.4], target: [0, -0.25, 0] },
  5: { pos: [0.2, 1.1, 6.2], target: [0, -0.35, 0] },
};

const pillStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '3px 7px',
  borderRadius: 5,
  background: 'rgba(255,255,255,0.94)',
  border: '1px solid #CBD5E1',
  color: '#0F172A',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 9,
  fontWeight: 700,
  letterSpacing: '0.02em',
  whiteSpace: 'nowrap',
  boxShadow: '0 1px 4px rgba(15,23,42,0.10)',
  pointerEvents: 'none',
};

const labelStyle: React.CSSProperties = {
  ...pillStyle,
  fontSize: 8,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: '#475569',
  background: 'rgba(255,255,255,0.86)',
};

/* -------------------------------------------------------------------------- */
/*  Small maths helpers                                                        */
/* -------------------------------------------------------------------------- */

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (t: number): number => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};

function hashUnit(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function fmtRows(rows: number): string {
  if (rows >= 1_000_000) return `${(rows / 1_000_000).toFixed(2)}M`;
  if (rows >= 1_000) return `${(rows / 1_000).toFixed(1)}K`;
  return `${Math.round(rows)}`;
}

/* -------------------------------------------------------------------------- */
/*  Boundary (Environment fetch can fail offline)                              */
/* -------------------------------------------------------------------------- */

class SilentBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(): void {
    /* Studio lights below keep the scene readable without the HDRI. */
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/* -------------------------------------------------------------------------- */
/*  Studio rig                                                                 */
/* -------------------------------------------------------------------------- */

function CameraRig({ stage }: { stage: 1 | 2 | 3 | 4 | 5 }) {
  const controls = useRef<ElementRef<typeof CameraControls> | null>(null);

  useEffect(() => {
    const rig = controls.current;
    if (!rig) return;
    const shot = CAMERA_SHOTS[stage];
    void rig.setLookAt(
      shot.pos[0],
      shot.pos[1],
      shot.pos[2],
      shot.target[0],
      shot.target[1],
      shot.target[2],
      true,
    );
  }, [stage]);

  return (
    <CameraControls
      ref={controls}
      makeDefault
      minDistance={3}
      maxDistance={13}
      maxPolarAngle={Math.PI / 2.06}
    />
  );
}

function Studio() {
  return (
    <>
      <ambientLight intensity={0.55} />
      <hemisphereLight args={['#FFFFFF', '#E2E8F0', 0.55]} />
      <directionalLight
        position={[5.5, 8.5, 5]}
        intensity={1.75}
        castShadow
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
        shadow-camera-left={-8}
        shadow-camera-right={8}
        shadow-camera-top={8}
        shadow-camera-bottom={-8}
        shadow-bias={-0.0004}
      />
      <directionalLight position={[-6, 4, -4]} intensity={0.35} color="#DBEAFE" />

      <Suspense fallback={null}>
        <SilentBoundary>
          <Environment preset="studio" />
        </SilentBoundary>
      </Suspense>

      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -1.93, 0]} receiveShadow>
        <planeGeometry args={[60, 60]} />
        <meshStandardMaterial color={COLOR.studio} roughness={1} metalness={0} />
      </mesh>

      <Grid
        position={[0, -1.925, 0]}
        args={[24, 24]}
        cellSize={0.5}
        cellThickness={0.55}
        cellColor={COLOR.grid}
        sectionSize={2.5}
        sectionThickness={1}
        sectionColor={COLOR.line}
        fadeDistance={26}
        fadeStrength={1.2}
        infiniteGrid
      />

      <ContactShadows
        position={[0, -1.9, 0]}
        opacity={0.32}
        scale={16}
        blur={2.6}
        far={4.5}
        resolution={1024}
        color={COLOR.ink}
      />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/*  Shared CAD primitives                                                      */
/* -------------------------------------------------------------------------- */

function CadBlock({
  position,
  scale = 1,
  size,
  color,
  opacity = 1,
  shape = 'box',
  castShadow = true,
}: {
  position: Vec3;
  scale?: number;
  size: Vec3;
  color: string;
  opacity?: number;
  shape?: 'box' | 'octa' | 'cylinder' | 'prism' | 'cone';
  castShadow?: boolean;
}) {
  const [sx, sy] = size;
  const geometry = useMemo(() => {
    switch (shape) {
      case 'octa':
        return <octahedronGeometry args={[Math.max(sx, sy) * 0.62, 0]} />;
      case 'cylinder':
        return <cylinderGeometry args={[sx * 0.55, sx * 0.55, sy, 24]} />;
      case 'prism':
        return <cylinderGeometry args={[sx * 0.62, sx * 0.62, sy, 3]} />;
      case 'cone':
        return <coneGeometry args={[sx * 0.55, sy, 20]} />;
      default:
        return <boxGeometry args={size} />;
    }
  }, [shape, sx, sy, size]);

  return (
    <mesh position={position} scale={scale} castShadow={castShadow} receiveShadow>
      {geometry}
      <meshStandardMaterial
        color={color}
        roughness={0.42}
        metalness={0.06}
        transparent={opacity < 1}
        opacity={opacity}
      />
      {shape !== 'octa' && shape !== 'cone' ? <Edges color={COLOR.ink} lineWidth={1} threshold={12} /> : null}
    </mesh>
  );
}

function Pipe({
  from,
  to,
  radius,
  color,
  opacity = 0.55,
  dashed = false,
}: {
  from: Vec3;
  to: Vec3;
  radius: number;
  color: string;
  opacity?: number;
  dashed?: boolean;
}) {
  const { position, quaternion, length } = useMemo(() => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = Math.max(0.001, dir.length());
    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir.clone().normalize(),
    );
    const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    return {
      position: [mid.x, mid.y, mid.z] as Vec3,
      quaternion: quat,
      length: len,
    };
  }, [from, to]);

  return (
    <mesh position={position} quaternion={quaternion} castShadow={!dashed}>
      <cylinderGeometry args={[radius, radius, length, dashed ? 8 : 14, 1, false]} />
      <meshStandardMaterial
        color={color}
        roughness={0.5}
        metalness={0.1}
        transparent={opacity < 1 || dashed}
        opacity={opacity}
      />
    </mesh>
  );
}

function RelNodeBlock({
  node,
  index,
  opacity = 1,
  showLabel = true,
}: {
  node: RelNode;
  index: number;
  opacity?: number;
  showLabel?: boolean;
}) {
  const group = useRef<THREE.Group>(null);
  const size: Vec3 =
    node.type === 'join'
      ? [0.5, 0.24, 0.3]
      : node.type === 'scan'
        ? [0.44, 0.2, 0.26]
        : node.type === 'project'
          ? [0.4, 0.18, 0.24]
          : [0.3, 0.26, 0.26];
  const color = NODE_COLOR[node.type];

  useFrame((state) => {
    const g = group.current;
    if (!g) return;
    const t = state.clock.getElapsedTime();
    g.position.y = node.position[1] + Math.sin(t * 1.1 + index * 0.7) * 0.012;
  });

  return (
    <group ref={group} position={node.position}>
      <CadBlock
        position={[0, 0, 0]}
        size={size}
        color={color}
        opacity={opacity}
        shape={node.type === 'filter' ? 'octa' : node.type === 'aggregate' ? 'cylinder' : 'box'}
      />
      {showLabel ? (
        <Html center distanceFactor={8.5} position={[0, size[1] * 0.5 + 0.16, 0]} zIndexRange={[20, 0]}>
          <div style={pillStyle}>
            <span style={{ color, fontSize: 10 }}>{node.algebraSymbol}</span>
            <span>{node.label.length > 26 ? `${node.label.slice(0, 26)}…` : node.label}</span>
          </div>
        </Html>
      ) : null}
    </group>
  );
}

function TreeLinks({
  nodes,
  from,
  color,
  radius,
  opacity,
}: {
  nodes: RelNode[];
  from: Vec3;
  color: string;
  radius: number;
  opacity: number;
}) {
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  return (
    <>
      {nodes.map((node) => {
        if (!node.parentId) return null;
        const parent = byId.get(node.parentId);
        if (!parent) return null;
        const a: Vec3 = [node.position[0] + from[0], node.position[1] + from[1], node.position[2] + from[2]];
        const b: Vec3 = [
          parent.position[0] + from[0],
          parent.position[1] + from[1],
          parent.position[2] + from[2],
        ];
        return <Pipe key={`link-${node.id}`} from={a} to={b} radius={radius} color={color} opacity={opacity} />;
      })}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/*  Stage 1 — Parse & AST                                                     */
/* -------------------------------------------------------------------------- */

function StageParse({ ast }: { ast: AstStage }) {
  const blocks = ast.keywordBlocks.slice(0, 14);
  const groups = useRef<Array<THREE.Group | null>>([]);

  const targets = useMemo<Vec3[]>(() => {
    if (ast.tree.length === 0) return [];
    return blocks.map((block, i) => {
      const node = ast.tree[(i * 3) % ast.tree.length] ?? ast.tree[0];
      return node ? [node.position[0], node.position[1] - 1.55, node.position[2] + 0.35] : [0, 0, 0];
    });
  }, [ast, blocks]);

  const splines = useMemo(() => {
    return blocks.map((block, i) => {
      const target = targets[i] ?? [0, 0, 0];
      const start = new THREE.Vector3(...block.position);
      const end = new THREE.Vector3(...target);
      const mid = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5);
      mid.y += 0.65;
      mid.z += 0.5;
      const curve = new THREE.CatmullRomCurve3([start, mid, end]);
      return curve.getPoints(22).map((p) => [p.x, p.y, p.z] as Vec3);
    });
  }, [blocks, targets]);

  useFrame((state) => {
    const elapsed = state.clock.getElapsedTime();
    const assemble = smoothstep(elapsed / 2.1);
    blocks.forEach((block, i) => {
      const g = groups.current[i];
      if (!g) return;
      const target = targets[i] ?? block.position;
      const delay = Math.min(0.5, i * 0.045);
      const local = smoothstep((assemble - delay) / Math.max(0.2, 1 - delay));
      g.position.set(
        lerp(block.position[0], target[0], local),
        lerp(block.position[1], target[1], local),
        lerp(block.position[2], target[2] + 0.42, local),
      );
      g.rotation.y = (1 - local) * 0.7;
      g.scale.setScalar(0.72 + 0.28 * local);
    });
  });

  return (
    <group>
      {blocks.map((block, i) => (
        <group
          key={`kw-${block.keyword}-${block.index}`}
          ref={(el) => {
            groups.current[i] = el;
          }}
          position={block.position}
        >
          <mesh castShadow>
            <boxGeometry args={[0.34, 0.15, 0.12]} />
            <meshStandardMaterial color={COLOR.paper} roughness={0.45} metalness={0.04} />
            <Edges color={COLOR.ink} lineWidth={1.2} />
          </mesh>
          <Html center distanceFactor={9} position={[0, 0.17, 0]} zIndexRange={[20, 0]}>
            <div style={{ ...labelStyle, color: COLOR.cobalt }}>{block.keyword}</div>
          </Html>
        </group>
      ))}

      {splines.map((points, i) => (
        <Line
          key={`spline-${i}`}
          points={points}
          color={COLOR.cobalt}
          lineWidth={1}
          transparent
          opacity={0.24}
          dashed={false}
        />
      ))}

      <group position={[0, -1.55, 0]}>
        <TreeLinks nodes={ast.tree} from={[0, 0, 0]} color={COLOR.cobalt} radius={0.012} opacity={0.5} />
        {ast.tree.map((node, index) => (
          <RelNodeBlock key={node.id} node={node} index={index} />
        ))}
      </group>
    </group>
  );
}

/* -------------------------------------------------------------------------- */
/*  Stage 2 — Logical rewrite                                                 */
/* -------------------------------------------------------------------------- */

function FlyingFilter({
  movement,
  index,
}: {
  movement: LogicalRewriteStage['movements'][number];
  index: number;
}) {
  const group = useRef<THREE.Group>(null);
  useFrame((state) => {
    const g = group.current;
    if (!g) return;
    const cycle = 5.2;
    const phase = (state.clock.getElapsedTime() + index * 0.5) % cycle;
    const travel = smoothstep(clamp01(phase / 2.4));
    g.position.set(
      lerp(movement.fromPosition[0], movement.toPosition[0], travel),
      lerp(movement.fromPosition[1], movement.toPosition[1], travel) + Math.sin(travel * Math.PI) * 0.55,
      lerp(movement.fromPosition[2], movement.toPosition[2], travel),
    );
    g.rotation.z = (1 - travel) * 0.9;
    const s = 0.22 + 0.1 * Math.sin(travel * Math.PI);
    g.scale.setScalar(s / 0.22);
  });

  return (
    <group ref={group}>
      <mesh castShadow>
        <boxGeometry args={[0.2, 0.2, 0.2]} />
        <meshStandardMaterial color={COLOR.orange} roughness={0.35} metalness={0.1} />
        <Edges color={COLOR.ink} lineWidth={1.2} />
      </mesh>
      <Html center distanceFactor={10} position={[0, 0.24, 0]} zIndexRange={[20, 0]}>
        <div style={{ ...pillStyle, borderColor: '#FED7AA', color: COLOR.orange }}>σ ↓</div>
      </Html>
    </group>
  );
}

function StageRewrite({ rewrite }: { rewrite: LogicalRewriteStage }) {
  return (
    <group position={[0, -1.5, 0]}>
      <group>
        {rewrite.beforeTree.map((node, index) => (
          <RelNodeBlock key={`before-${node.id}`} node={node} index={index} opacity={0.22} showLabel={false} />
        ))}
      </group>

      <group>
        <TreeLinks
          nodes={rewrite.afterTree}
          from={[0, 0, 0]}
          color={COLOR.cobalt}
          radius={Math.max(0.012, rewrite.pipeRadiusAfter * 0.1)}
          opacity={0.6}
        />
        {rewrite.afterTree.map((node, index) => (
          <RelNodeBlock key={`after-${node.id}`} node={node} index={index} />
        ))}
        {rewrite.movements.slice(0, 6).map((movement, index) => (
          <FlyingFilter key={`mv-${movement.predicateId}-${index}`} movement={movement} index={index} />
        ))}
      </group>

      <Html center position={[0, 2.35, 0]} distanceFactor={10} zIndexRange={[20, 0]}>
        <div style={{ ...pillStyle, borderColor: '#A7F3D0', color: COLOR.emerald }}>
          σ below ⋈ · {fmtRows(rewrite.rowsEliminated)} rows removed
        </div>
      </Html>
    </group>
  );
}

/* -------------------------------------------------------------------------- */
/*  Stage 3 — Skew & cardinality                                              */
/* -------------------------------------------------------------------------- */

function TableHistogram({
  table,
  x,
  index,
}: {
  table: TableCardinalityEstimate;
  x: number;
  index: number;
}) {
  const bars = useRef<Array<THREE.Mesh | null>>([]);
  const beams = useRef<Array<THREE.Mesh | null>>([]);
  const buckets = table.buckets.slice(0, 10);

  const targetHeights = useMemo(
    () => buckets.map((bucket) => 0.07 + Math.min(1.55, bucket.warpedFrequency * 3.6)),
    [buckets],
  );

  const naiveBeam = 0.16 + Math.min(2.2, (Math.log10(table.naiveRows + 10) / 7) * 2.2);
  const forgedBeam = 0.16 + Math.min(2.2, (Math.log10(table.forgedRows + 10) / 7) * 2.2);

  useFrame((_, delta) => {
    const dt = Math.min(0.05, delta);
    bars.current.forEach((mesh, i) => {
      if (!mesh) return;
      const target = targetHeights[i] ?? 0.07;
      mesh.scale.y = lerp(mesh.scale.y, target, Math.min(1, dt * 8));
      mesh.position.y = 0.05 + mesh.scale.y / 2;
    });
    const naiveMesh = beams.current[0];
    if (naiveMesh) {
      naiveMesh.scale.y = lerp(naiveMesh.scale.y, naiveBeam, Math.min(1, dt * 6));
      naiveMesh.position.y = naiveMesh.scale.y / 2;
    }
    const forgedMesh = beams.current[1];
    if (forgedMesh) {
      forgedMesh.scale.y = lerp(forgedMesh.scale.y, forgedBeam, Math.min(1, dt * 6));
      forgedMesh.position.y = forgedMesh.scale.y / 2;
    }
  });

  const baseY = -1.57;
  return (
    <group position={[x, 0, 0]}>
      <mesh position={[0, -1.62, 0]} receiveShadow castShadow>
        <boxGeometry args={[1.0, 0.06, 0.66]} />
        <meshStandardMaterial color={COLOR.paper} roughness={0.6} />
        <Edges color={COLOR.ink} lineWidth={1} />
      </mesh>

      <group position={[0, baseY, 0]}>
        <mesh ref={(el) => { beams.current[0] = el; }} position={[-0.32, naiveBeam / 2, 0.24]}>
          <boxGeometry args={[0.085, 1, 0.085]} />
          <meshStandardMaterial color={COLOR.crimson} transparent opacity={0.3} roughness={0.4} />
          <Edges color={COLOR.crimson} lineWidth={0.6} />
        </mesh>
        <mesh ref={(el) => { beams.current[1] = el; }} position={[0.06, forgedBeam / 2, 0.24]}>
          <boxGeometry args={[0.085, 1, 0.085]} />
          <meshStandardMaterial color={COLOR.cobalt} transparent opacity={0.45} roughness={0.4} />
          <Edges color={COLOR.cobalt} lineWidth={0.6} />
        </mesh>

        {buckets.map((bucket, i) => (
          <mesh
            key={`${table.table}-bucket-${bucket.index}`}
            ref={(el) => {
              bars.current[i] = el;
            }}
            position={[-0.34 + bucket.index * 0.075, 0.05, -0.12]}
            castShadow
          >
            <boxGeometry args={[0.05, 1, 0.16]} />
            <meshStandardMaterial
              color={bucket.hot ? COLOR.orange : COLOR.emerald}
              roughness={0.4}
              metalness={0.04}
              emissive={bucket.hot ? COLOR.orange : COLOR.emerald}
              emissiveIntensity={0.08}
            />
          </mesh>
        ))}

        <Html center position={[-0.32, naiveBeam + 0.13, 0.24]} distanceFactor={11} zIndexRange={[20, 0]}>
          <div style={{ ...labelStyle, color: COLOR.crimson }}>naive {fmtRows(table.naiveRows)}</div>
        </Html>
        <Html center position={[0.06, forgedBeam + 0.13, 0.24]} distanceFactor={11} zIndexRange={[20, 0]}>
          <div style={{ ...labelStyle, color: COLOR.cobalt }}>forged {fmtRows(table.forgedRows)}</div>
        </Html>
      </group>

      <Html center position={[0, -1.76, 0.36]} distanceFactor={9} zIndexRange={[20, 0]}>
        <div style={{ ...pillStyle, color: COLOR.ink }}>
          {table.table} <span style={{ color: COLOR.steel, fontWeight: 600 }}>q {table.qError}x</span>
        </div>
      </Html>
    </group>
  );
}

function StageCardinality({ tables }: { tables: TableCardinalityEstimate[] }) {
  const shown = tables.slice(0, 4);
  const spacing = 1.28;
  return (
    <group position={[0, 0, 0]}>
      {shown.map((table, index) => (
        <TableHistogram
          key={`${table.table}-${table.relation}`}
          table={table}
          index={index}
          x={(index - (shown.length - 1) / 2) * spacing}
        />
      ))}
      <Html center position={[0, 1.95, 0]} distanceFactor={11} zIndexRange={[20, 0]}>
        <div style={{ ...pillStyle, borderColor: '#FED7AA', color: COLOR.orange }}>
          base_freq ^ (1 + α) · {shown.length} relation pads
        </div>
      </Html>
    </group>
  );
}

/* -------------------------------------------------------------------------- */
/*  Stage 4 — DP & fragility terrain                                          */
/* -------------------------------------------------------------------------- */

function buildTerrainGeometry(grid: number[][]): THREE.BufferGeometry {
  const size = 4.3;
  const res = grid.length;
  const geometry = new THREE.PlaneGeometry(size, size, res - 1, res - 1);
  geometry.rotateX(-Math.PI / 2);

  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  const flat = grid.flat();
  const max = Math.max(1, ...flat);

  const colors = new Float32Array(position.count * 3);
  const emerald = new THREE.Color(COLOR.emerald);
  const amber = new THREE.Color(COLOR.amber);
  const crimson = new THREE.Color(COLOR.crimson);
  const tmp = new THREE.Color();

  for (let i = 0; i < position.count; i += 1) {
    const row = Math.floor(i / res);
    const col = i % res;
    const value = grid[row]?.[col] ?? 0;
    const norm = Math.pow(value / max, 0.55);
    const height = 0.06 + norm * 1.35;
    position.setY(i, height);

    if (norm < 0.5) tmp.copy(emerald).lerp(amber, norm * 2);
    else tmp.copy(amber).lerp(crimson, (norm - 0.5) * 2);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }

  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function buildContours(grid: number[][], levels: number[]): Float32Array {
  const size = 4.3;
  const res = grid.length;
  const flat = grid.flat();
  const max = Math.max(1, ...flat);
  const toWorld = (row: number, col: number): [number, number] => [
    -size / 2 + (size * col) / (res - 1),
    -size / 2 + (size * row) / (res - 1),
  ];
  const heightAt = (row: number, col: number): number => {
    const value = grid[row]?.[col] ?? 0;
    return 0.06 + Math.pow(value / max, 0.55) * 1.35;
  };

  const positions: number[] = [];
  for (const level of levels) {
    for (let row = 0; row < res - 1; row += 1) {
      for (let col = 0; col < res - 1; col += 1) {
        const h00 = heightAt(row, col);
        const h10 = heightAt(row, col + 1);
        const h11 = heightAt(row + 1, col + 1);
        const h01 = heightAt(row + 1, col);
        const [x0, z0] = toWorld(row, col);
        const [x1, z1] = toWorld(row + 1, col + 1);
        const dx = (x1 - x0) / 1;
        const dz = (z1 - z0) / 1;

        const crossings: [number, number][] = [];
        if ((h00 - level) * (h10 - level) < 0) {
          const t = (level - h00) / (h10 - h00);
          crossings.push([x0 + t * dx, z0]);
        }
        if ((h10 - level) * (h11 - level) < 0) {
          const t = (level - h10) / (h11 - h10);
          crossings.push([x0 + dx, z0 + t * dz]);
        }
        if ((h11 - level) * (h01 - level) < 0) {
          const t = (level - h11) / (h01 - h11);
          crossings.push([x0 + dx - t * dx, z0 + dz]);
        }
        if ((h01 - level) * (h00 - level) < 0) {
          const t = (level - h01) / (h00 - h01);
          crossings.push([x0, z0 + dz - t * dz]);
        }
        if (crossings.length >= 2) {
          const a = crossings[0];
          const b = crossings[1];
          if (a && b) {
            positions.push(a[0], level + 0.004, a[1], b[0], level + 0.004, b[1]);
          }
        }
      }
    }
  }
  return new Float32Array(positions);
}

function StageTerrain({ result, viewMode }: { result: ForgeSimulationResult; viewMode: ForgeCanvasProps['viewMode'] }) {
  const { terrainGrid, forgedTerrainGrid, planCliffs, gridResolution, dpStatesExplored, stabilityScore } =
    result.dpAndTerrain;

  const geometry = useMemo(() => buildTerrainGeometry(terrainGrid), [terrainGrid]);
  const contours = useMemo(
    () => buildContours(terrainGrid, [0.25, 0.45, 0.65, 0.85, 1.05, 1.25]),
    [terrainGrid],
  );

  const max = Math.max(1, ...terrainGrid.flat());
  const heightFor = (row: number, col: number): number => {
    const value = terrainGrid[row]?.[col] ?? 0;
    return 0.06 + Math.pow(value / max, 0.55) * 1.35;
  };

  const plateau = useMemo(() => {
    let best = { row: 0, col: 0, cost: Number.POSITIVE_INFINITY };
    for (let row = 0; row < forgedTerrainGrid.length; row += 1) {
      const line = forgedTerrainGrid[row] ?? [];
      for (let col = 0; col < line.length; col += 1) {
        const cost = line[col] ?? Number.POSITIVE_INFINITY;
        if (cost < best.cost) best = { row, col, cost };
      }
    }
    return best;
  }, [forgedTerrainGrid]);

  const cliff = useMemo(() => {
    const first = planCliffs[0];
    if (first) return { row: first.row, col: first.col, delta: first.deltaMs };
    return { row: gridResolution - 1, col: gridResolution - 1, delta: 0 };
  }, [planCliffs, gridResolution]);

  const toWorld = (row: number, col: number): [number, number] => [
    -4.3 / 2 + (4.3 * col) / (gridResolution - 1),
    -4.3 / 2 + (4.3 * row) / (gridResolution - 1),
  ];

  const [px, pz] = toWorld(plateau.row, plateau.col);
  const [cx, cz] = toWorld(cliff.row, cliff.col);
  const py = heightFor(plateau.row, plateau.col);
  const cy = heightFor(cliff.row, cliff.col);

  return (
    <group position={[0, -1.82, 0]}>
      <mesh geometry={geometry} receiveShadow castShadow>
        <meshStandardMaterial
          vertexColors
          roughness={0.62}
          metalness={0.05}
          flatShading={false}
          side={THREE.DoubleSide}
        />
      </mesh>

      <lineSegments>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[contours, 3]} />
        </bufferGeometry>
        <lineBasicMaterial color={COLOR.ink} transparent opacity={0.14} />
      </lineSegments>

      {/* DP search lattice */}
      <group position={[0, 2.15, 0]}>
        {[-1.4, -0.7, 0, 0.7, 1.4].map((x) =>
          [-0.9, -0.3, 0.3, 0.9].map((z) => (
            <mesh key={`lattice-${x}-${z}`} position={[x, 0, z]}>
              <boxGeometry args={[0.035, 0.035, 0.035]} />
              <meshStandardMaterial color={COLOR.cobalt} transparent opacity={0.5} />
            </mesh>
          )),
        )}
        {[-1.4, -0.7, 0, 0.7, 1.4].map((x) => (
          <Line
            key={`lattice-line-${x}`}
            points={[
              [x, 0, -0.9],
              [x, 0, 0.9],
            ]}
            color={COLOR.cobalt}
            lineWidth={0.6}
            transparent
            opacity={0.22}
          />
        ))}
        <Html center position={[0, 0.32, 0]} distanceFactor={12} zIndexRange={[20, 0]}>
          <div style={{ ...labelStyle, color: COLOR.cobalt }}>
            DP lattice · {dpStatesExplored} states
          </div>
        </Html>
      </group>

      {viewMode !== 'naive' ? (
        <group position={[px, py, pz]}>
          <mesh position={[0, 0.16, 0]} castShadow>
            <cylinderGeometry args={[0.018, 0.018, 0.32, 8]} />
            <meshStandardMaterial color={COLOR.cobalt} />
          </mesh>
          <mesh position={[0, 0.36, 0]} castShadow>
            <sphereGeometry args={[0.075, 20, 20]} />
            <meshStandardMaterial color={COLOR.cobalt} emissive={COLOR.cobalt} emissiveIntensity={0.45} />
          </mesh>
          <mesh position={[0, 0.005, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.13, 0.17, 32]} />
            <meshBasicMaterial color={COLOR.cobalt} transparent opacity={0.75} side={THREE.DoubleSide} />
          </mesh>
          <Html center position={[0, 0.55, 0]} distanceFactor={11} zIndexRange={[20, 0]}>
            <div style={{ ...pillStyle, borderColor: '#BFDBFE', color: COLOR.cobalt }}>
              FORGED · safe {Math.round(result.dpAndTerrain.adaptiveMargin.safeZonePct)}% · flat{' '}
              {Math.round(stabilityScore * 100)}%
            </div>
          </Html>
        </group>
      ) : null}

      {viewMode !== 'forged' ? (
        <group position={[cx, cy, cz]}>
          <mesh position={[0, 0.22, 0]} rotation={[Math.PI, 0, 0]} castShadow>
            <coneGeometry args={[0.085, 0.32, 20]} />
            <meshStandardMaterial color={COLOR.crimson} emissive={COLOR.crimson} emissiveIntensity={0.35} />
          </mesh>
          <Html center position={[0, 0.52, 0]} distanceFactor={11} zIndexRange={[20, 0]}>
            <div style={{ ...pillStyle, borderColor: '#FECACA', color: COLOR.crimson }}>
              NAIVE · cliff {fmtRows(cliff.delta)} ms
            </div>
          </Html>
        </group>
      ) : null}

      <Html center position={[0, 0.08, 2.62]} distanceFactor={12} zIndexRange={[20, 0]}>
        <div style={labelStyle}>σ₂ {result.dpAndTerrain.axis.s2Label}</div>
      </Html>
      <Html center position={[2.78, 0.08, 0]} distanceFactor={12} zIndexRange={[20, 0]}>
        <div style={labelStyle}>σ₁ {result.dpAndTerrain.axis.s1Label}</div>
      </Html>
    </group>
  );
}

/* -------------------------------------------------------------------------- */
/*  Stage 5 — Live execution & mid-flight morph                               */
/* -------------------------------------------------------------------------- */

interface PlanPoint {
  node: PlanNode;
  pos: Vec3;
  parent: PlanPoint | null;
}

function layoutPlan(root: PlanNode): PlanPoint[] {
  const points: PlanPoint[] = [];
  const byNode = new Map<PlanNode, PlanPoint>();
  const leaves: PlanPoint[] = [];

  const walk = (node: PlanNode, parent: PlanPoint | null): PlanPoint => {
    const point: PlanPoint = { node, pos: [0, 0, 0], parent };
    points.push(point);
    byNode.set(node, point);
    if (node.children.length === 0) leaves.push(point);
    else node.children.forEach((child) => walk(child, point));
    return point;
  };
  const rootPoint = walk(root, null);

  const depthOf = new Map<PlanNode, number>();
  const assignDepth = (node: PlanNode, depth: number): void => {
    depthOf.set(node, depth);
    node.children.forEach((child) => assignDepth(child, depth + 1));
  };
  assignDepth(root, 0);
  const maxDepth = Math.max(1, ...points.map((point) => depthOf.get(point.node) ?? 0));

  const width = Math.min(3.3, Math.max(1.1, leaves.length * 0.72));
  leaves.forEach((leaf, index) => {
    leaf.pos[0] = leaves.length === 1 ? 0 : -width / 2 + (width * index) / (leaves.length - 1);
  });

  const resolve = (point: PlanPoint): number => {
    if (point.node.children.length === 0) {
      point.pos[1] = (maxDepth - (depthOf.get(point.node) ?? 0)) * 0.78 - 1.2;
      return point.pos[0];
    }
    let total = 0;
    for (const child of point.node.children) {
      const childPoint = byNode.get(child);
      if (childPoint) total += resolve(childPoint);
    }
    point.pos[0] = total / Math.max(1, point.node.children.length);
    point.pos[1] = (maxDepth - (depthOf.get(point.node) ?? 0)) * 0.78 - 1.2;
    return point.pos[0];
  };
  resolve(rootPoint);
  return points;
}

const PARTICLE_COUNT = 260;

function StageExecution({
  result,
  timelineProgress,
  viewMode,
}: {
  result: ForgeSimulationResult;
  timelineProgress: number;
  viewMode: ForgeCanvasProps['viewMode'];
}) {
  const plan = result.dpAndTerrain.chosenPlan;
  const morph: AdaptiveMorphEvent = result.executionTimeline.adaptiveMorphEvent;

  const layout = useMemo(() => layoutPlan(plan.root), [plan.root]);
  const leaves = useMemo(() => layout.filter((point) => point.node.children.length === 0), [layout]);

  const hashPoint = useMemo(() => {
    const join = layout.find((point) => point.node.op === 'Hash Join');
    if (join) return join;
    const anyJoin = layout.find((point) => point.node.children.length > 0);
    return anyJoin ?? layout[0];
  }, [layout]);

  const prismPos = useMemo<Vec3>(() => {
    if (!hashPoint) return [0.6, 0.4, 0];
    return [hashPoint.pos[0] + 0.62, hashPoint.pos[1] + 0.1, hashPoint.pos[2] + 0.42];
  }, [hashPoint]);

  const routes = useMemo(() => {
    return leaves.map((leaf) => {
      const chain: PlanPoint[] = [];
      let cursor: PlanPoint | null = leaf;
      while (cursor) {
        chain.push(cursor);
        cursor = cursor.parent;
      }
      const points = chain.map((point) => point.pos);
      const hashIndex = chain.findIndex((point) => point.node === hashPoint?.node);
      return { points, hashIndex };
    });
  }, [leaves, hashPoint]);

  const particles = useMemo(
    () =>
      Array.from({ length: PARTICLE_COUNT }, (_, index) => {
        const seed = hashUnit(`qf-particle-${index}`);
        return {
          route: routes.length > 0 ? index % routes.length : 0,
          t: seed,
          speed: 0.1 + hashUnit(`speed-${index}`) * 0.16,
          jitter: [seed - 0.5, hashUnit(`jy-${index}`) - 0.5, hashUnit(`jz-${index}`) - 0.5] as Vec3,
        };
      }),
    [routes],
  );

  const mesh = useRef<THREE.InstancedMesh>(null);
  const hashCube = useRef<THREE.Group>(null);
  const prismGroup = useRef<THREE.Group>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const morphValue = useRef(0);
  const morphTarget = timelineProgress >= morph.progress ? 1 : 0;

  const sampleIndex = Math.min(
    result.executionTimeline.samples.length - 1,
    Math.max(0, Math.round(timelineProgress * (result.executionTimeline.samples.length - 1))),
  );
  const sample = result.executionTimeline.samples[sampleIndex] ?? result.executionTimeline.samples[0];
  const memoryPct = sample?.memoryFillPct ?? 0;

  useEffect(() => {
    const instanced = mesh.current;
    if (!instanced) return;
    const base =
      viewMode === 'naive' ? COLOR.crimson : viewMode === 'forged' ? COLOR.cobalt : morphTarget > 0.5 ? COLOR.orange : COLOR.cobalt;
    const color = new THREE.Color(base);
    for (let i = 0; i < PARTICLE_COUNT; i += 1) instanced.setColorAt(i, color);
    if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
  }, [morphTarget, viewMode]);

  useFrame((state, delta) => {
    const instanced = mesh.current;
    if (!instanced) return;
    const dt = Math.min(0.05, delta);

    morphValue.current = THREE.MathUtils.damp(morphValue.current, morphTarget, 4.5, dt);
    const morphNow = morphValue.current;
    const elapsed = state.clock.getElapsedTime();

    particles.forEach((particle, index) => {
      const route = routes[particle.route];
      if (!route || route.points.length === 0) return;
      const head = route.points[0] ?? [0, 0, 0];
      particle.t += dt * particle.speed * (0.55 + timelineProgress * 1.1);
      if (particle.t > 1) particle.t -= 1;

      const pts = route.points;
      const scaled = particle.t * (pts.length - 1);
      const seg = Math.min(pts.length - 2, Math.floor(scaled));
      const f = scaled - seg;
      const a = pts[Math.max(0, seg)] ?? head;
      const b = pts[Math.max(0, seg + 1)] ?? a;

      const aIsHash = seg === route.hashIndex;
      const bIsHash = seg + 1 === route.hashIndex;
      const ax = aIsHash ? lerp(a[0], prismPos[0], morphNow) : a[0];
      const ay = aIsHash ? lerp(a[1], prismPos[1], morphNow) : a[1];
      const az = aIsHash ? lerp(a[2], prismPos[2], morphNow) : a[2];
      const bx = bIsHash ? lerp(b[0], prismPos[0], morphNow) : b[0];
      const by = bIsHash ? lerp(b[1], prismPos[1], morphNow) : b[1];
      const bz = bIsHash ? lerp(b[2], prismPos[2], morphNow) : b[2];

      const wave = Math.sin(elapsed * 2.4 + index) * 0.012;
      dummy.position.set(
        lerp(ax, bx, f) + particle.jitter[0] * 0.03 + wave,
        lerp(ay, by, f) + particle.jitter[1] * 0.02,
        lerp(az, bz, f) + particle.jitter[2] * 0.03,
      );
      const scale = 0.024 + (index % 7) * 0.0022;
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      instanced.setMatrixAt(index, dummy.matrix);
    });
    instanced.instanceMatrix.needsUpdate = true;

    const hashMesh = hashCube.current;
    const prismMesh = prismGroup.current;
    if (hashMesh) {
      hashMesh.scale.setScalar(Math.max(0.001, 1 - morphNow));
      hashMesh.visible = morphNow < 0.98;
    }
    if (prismMesh) {
      prismMesh.scale.setScalar(Math.max(0.001, morphNow));
      prismMesh.visible = morphNow > 0.02;
    }
  });

  return (
    <group position={[0, 0, 0]}>
      {layout.map((point) => {
        if (!point.parent) return null;
        return (
          <Pipe
            key={`flow-${point.node.id}-${point.parent.node.id}`}
            from={point.pos}
            to={point.parent.pos}
            radius={0.028}
            color={COLOR.line}
            opacity={0.85}
          />
        );
      })}

      {layout.map((point) => {
        const isHash = point.node === hashPoint?.node;
        const color =
          point.node.op === 'Hash Join'
            ? COLOR.orange
            : point.node.op === 'Sort-Merge Join'
              ? COLOR.cobalt
              : point.node.op === 'Index Scan'
                ? COLOR.emerald
                : point.node.op === 'Seq Scan'
                  ? COLOR.steel
                  : COLOR.cobalt;
        if (isHash) {
          return (
            <group key={`node-${point.node.id}`}>
              <group ref={hashCube} position={point.pos}>
                <CadBlock position={[0, 0, 0]} size={[0.34, 0.26, 0.3]} color={color} />
                <Html center distanceFactor={10} position={[0, 0.24, 0]} zIndexRange={[20, 0]}>
                  <div style={{ ...pillStyle, borderColor: '#FED7AA', color: COLOR.orange }}>HASH ⋈</div>
                </Html>
              </group>
              <group ref={prismGroup} position={prismPos} scale={0.001}>
                <CadBlock position={[0, 0, 0]} size={[0.34, 0.3, 0.3]} color={COLOR.cobalt} shape="prism" />
                <Html center distanceFactor={10} position={[0, 0.26, 0]} zIndexRange={[20, 0]}>
                  <div style={{ ...pillStyle, borderColor: '#BFDBFE', color: COLOR.cobalt }}>SORT-MERGE ◭</div>
                </Html>
              </group>
            </group>
          );
        }
        return (
          <group key={`node-${point.node.id}`} position={point.pos}>
            <CadBlock
              position={[0, 0, 0]}
              size={point.node.children.length === 0 ? [0.3, 0.15, 0.24] : [0.3, 0.22, 0.26]}
              color={color}
            />
          </group>
        );
      })}

      <instancedMesh ref={mesh} args={[undefined, undefined, PARTICLE_COUNT]} castShadow frustumCulled={false}>
        <sphereGeometry args={[1, 8, 8]} />
        <meshStandardMaterial color="#FFFFFF" roughness={0.3} metalness={0.2} />
      </instancedMesh>

      {/* work_mem glass */}
      <group position={[0, -1.15, -1.15]}>
        <mesh>
          <boxGeometry args={[3.0, 0.78, 0.5]} />
          <meshPhysicalMaterial
            color="#DBEAFE"
            transparent
            opacity={0.18}
            roughness={0.15}
            metalness={0.05}
            transmission={0.4}
            thickness={0.4}
          />
          <Edges color={COLOR.cobalt} lineWidth={1} />
        </mesh>
        <mesh position={[0, -0.39 + (0.78 * memoryPct) / 200, 0]}>
          <boxGeometry args={[2.9, Math.max(0.01, (0.74 * memoryPct) / 100), 0.42]} />
          <meshStandardMaterial
            color={memoryPct > 92 ? COLOR.crimson : COLOR.cobalt}
            transparent
            opacity={0.32}
            roughness={0.4}
          />
        </mesh>
        <Html center position={[0, 0.52, 0]} distanceFactor={11} zIndexRange={[20, 0]}>
          <div style={{ ...labelStyle, color: memoryPct > 92 ? COLOR.crimson : COLOR.steel }}>
            work_mem {result.dpAndTerrain.workMemMb}MB · {Math.round(memoryPct)}%
          </div>
        </Html>
      </group>

      <Html center position={[0, 1.55, 0]} distanceFactor={12} zIndexRange={[20, 0]}>
        <div
          style={{
            ...pillStyle,
            borderColor: morphTarget > 0 ? '#FED7AA' : '#BFDBFE',
            color: morphTarget > 0 ? COLOR.orange : COLOR.cobalt,
          }}
        >
          {morphTarget > 0 ? `${morph.toOperator} engaged @ ${morph.atMs}ms` : `${morph.fromOperator} · steady state`}
        </div>
      </Html>

      {viewMode === 'naive' ? null : (
        <Html center position={[0, -1.62, 1.0]} distanceFactor={12} zIndexRange={[20, 0]}>
          <div style={labelStyle}>
            {PARTICLE_COUNT} tuples in flight · {result.executionTimeline.totals.meanThroughput.toFixed(1)} rows/ms
          </div>
        </Html>
      )}
    </group>
  );
}

/* -------------------------------------------------------------------------- */
/*  Root                                                                      */
/* -------------------------------------------------------------------------- */

export default function ForgeCanvas({ result, activeStage, timelineProgress, viewMode }: ForgeCanvasProps) {
  const progress = clamp01(timelineProgress);

  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ position: CAMERA_SHOTS[1].pos, fov: 42, near: 0.1, far: 80 }}
      gl={{ antialias: true, alpha: false, powerPreference: 'high-performance' }}
      style={{ background: COLOR.studio }}
      fallback={
        <div className="qf-canvas-loading">
          <div>
            <div className="qf-spinner" />
            WebGL is unavailable in this browser
          </div>
        </div>
      }
    >
      <color attach="background" args={[COLOR.studio]} />
      <fog attach="fog" args={[COLOR.studio, 14, 30]} />

      <CameraRig stage={activeStage} />
      <Studio />

      <Suspense fallback={null}>
        {activeStage === 1 ? <StageParse ast={result.ast} /> : null}
        {activeStage === 2 ? <StageRewrite rewrite={result.logicalRewrite} /> : null}
        {activeStage === 3 ? <StageCardinality tables={result.cardinality.perTable} /> : null}
        {activeStage === 4 ? <StageTerrain result={result} viewMode={viewMode} /> : null}
        {activeStage === 5 ? (
          <StageExecution result={result} timelineProgress={progress} viewMode={viewMode} />
        ) : null}
      </Suspense>
    </Canvas>
  );
}
