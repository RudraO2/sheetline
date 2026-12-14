"use client";
// The 3D stage of the landing story: the real drawing sheet A1.0 as a paper slab on a dark table, its new partitions
// (traced from the drawing, story-data.ts) extruded as low-poly walls, door pins, and the other 7 sheets of the set.
// Scroll progress arrives through `progress.current` (0..1); the camera and every object are computed from it in
// useFrame and damped, and the canvas only renders while something is still moving (frameloop="demand").
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, type RefObject } from "react";
import * as THREE from "three";
import { DOOR_TAGS, FURRING, S3A, SET, SHEET_H, SHEET_W, STAIRS, TITLE_BLOCK } from "./story-data";
import { seg, storyOverlaysAt, type OverlaySpace } from "./story-overlays";

// ---------- shared timeline helpers ----------
const backOut = (t: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// ---------- world mapping ----------
/** Sheet size in world units. The sheet lies on the XZ plane, top surface at y = 0. */
const SW = 24;
const SH = (SW * SHEET_H) / SHEET_W;
const wx = (px: number) => (px / SHEET_W - 0.5) * SW;
const wz = (py: number) => (py / SHEET_H - 0.5) * SH;
const WALL_H = 0.78;
const WALL_T = 0.075;
const CARD_EDGE = 0.5;
const LABEL_OFFSET = 0.75;
const LABEL_ASPECT = 96 / 512;

export const PALETTE = {
  bg: "#0f1218",
  paper: "#f2eee6",
  wall: "#7690ff",
  furring: "#a9b9ff",
  stair: "#d4dcff",
  edit: "#f2b84b",
  ok: "#3ecf8e",
  pin: "#5b7cff",
};

type Seg = readonly [number, number, number, number];
type WallDef = { seg: Seg; kind: "s3a" | "furring" | "stair"; a: number; b: number; edit?: boolean };

function buildWalls(): WallDef[] {
  const out: WallDef[] = [];
  S3A.forEach((s, i) => out.push({ seg: s, kind: "s3a", a: 0.33 + i * 0.008, b: 0.37 + i * 0.008 }));
  FURRING.forEach((s, i) => out.push({ seg: s, kind: "furring", a: 0.4 + i * 0.012, b: 0.445 + i * 0.012 }));
  STAIRS.forEach((s, i) => out.push({ seg: s, kind: "stair", a: 0.455 + i * 0.012, b: 0.49 + i * 0.012, edit: i === 1 }));
  return out;
}

// ---------- camera keys ----------
type Pose = { pos: [number, number, number]; look: [number, number, number] };
const TB = { x: wx(TITLE_BLOCK.x + TITLE_BLOCK.w / 2), z: wz(TITLE_BLOCK.y + TITLE_BLOCK.h * 0.62) };
const SUITE = { x: wx(1340), z: wz(955) };
const STAIR1 = { x: wx(1784), z: wz(1250) };

const KEYS: [number, Pose][] = [
  [0, { pos: [-10, 15.5, 21.5], look: [0.8, 0, 0.6] }],
  [0.12, { pos: [-3.5, 21, 18.5], look: [0.5, 0, 0.4] }],
  [0.21, { pos: [TB.x + 1.4, 3.6, TB.z + 4.2], look: [TB.x - 0.3, 0, TB.z - 0.2] }],
  [0.28, { pos: [TB.x + 0.8, 3.3, TB.z + 3.8], look: [TB.x - 0.3, 0, TB.z - 0.2] }],
  [0.36, { pos: [SUITE.x + 6.5, 7.2, SUITE.z + 8.5], look: [SUITE.x, 0.2, SUITE.z] }],
  [0.47, { pos: [SUITE.x - 5.5, 6.4, SUITE.z + 8.8], look: [SUITE.x, 0.25, SUITE.z] }],
  [0.54, { pos: [STAIR1.x - 3.5, 8.2, STAIR1.z + 9.5], look: [STAIR1.x - 2.2, 0.3, STAIR1.z - 1.6] }],
  [0.64, { pos: [STAIR1.x - 5.5, 8.6, STAIR1.z + 9.8], look: [STAIR1.x - 2.2, 0.3, STAIR1.z - 1.6] }],
  [0.74, { pos: [0, 27, 9], look: [0, 0, 0] }],
  [0.81, { pos: [0, 27, 9], look: [0, 0, 0] }],
  [0.9, { pos: [0, 36, 16], look: [0, 0, 0.8] }],
  [1, { pos: [0, 35, 15.5], look: [0, 0, 0.8] }],
];

function directionAt(p: number, snap: boolean, direction: THREE.Vector3) {
  let i = 0;
  while (i < KEYS.length - 2 && p > KEYS[i + 1][0]) i++;
  const [pa, a] = KEYS[i];
  const [pb, b] = KEYS[i + 1];
  const t = snap ? (p - pa > (pb - pa) / 2 ? 1 : 0) : seg(p, pa, pb);
  direction.set(
    lerp(a.pos[0] - a.look[0], b.pos[0] - b.look[0], t),
    lerp(a.pos[1] - a.look[1], b.pos[1] - b.look[1], t),
    lerp(a.pos[2] - a.look[2], b.pos[2] - b.look[2], t),
  );
  return snap ? (t === 1 ? pb : pa) : p;
}

// ---------- subject bounds and perspective fit ----------
const TITLE_BOUNDS = new THREE.Box3(
  new THREE.Vector3(wx(TITLE_BLOCK.x) - 0.025, 0, wz(TITLE_BLOCK.y) - 0.025),
  new THREE.Vector3(wx(TITLE_BLOCK.x + TITLE_BLOCK.w) + 0.025, 0.22, wz(TITLE_BLOCK.y + TITLE_BLOCK.h) + 0.025),
);

const SUITE_BOUNDS = new THREE.Box3();
for (const [x1, y1, x2, y2] of [...S3A, ...FURRING, ...STAIRS]) {
  SUITE_BOUNDS.expandByPoint(new THREE.Vector3(wx(Math.min(x1, x2)), 0, wz(Math.min(y1, y2))));
  SUITE_BOUNDS.expandByPoint(new THREE.Vector3(wx(Math.max(x1, x2)), WALL_H * backOut(0.58), wz(Math.max(y1, y2))));
}
SUITE_BOUNDS.expandByScalar(WALL_T);
for (const [x, y] of DOOR_TAGS) {
  SUITE_BOUNDS.expandByPoint(new THREE.Vector3(wx(x) - 0.23, -0.5, wz(y) - 0.23));
  SUITE_BOUNDS.expandByPoint(new THREE.Vector3(wx(x) + 0.23, 0.5, wz(y) + 0.23));
}
SUITE_BOUNDS.expandByPoint(new THREE.Vector3(STAIR1.x + 1, 0.02, STAIR1.z + 1));

function includeCard(bounds: THREE.Box3, card: THREE.Group, corner: THREE.Vector3, edge: number, top: number) {
  const { x, y, z } = card.position;
  const scale = card.scale.x;
  const cosine = Math.abs(Math.cos(card.rotation.y));
  const sine = Math.abs(Math.sin(card.rotation.y));
  const halfWidth = (SW + edge) * scale / 2;
  const halfDepth = (SH + edge) * scale / 2;
  const dx = halfWidth * cosine + halfDepth * sine;
  const dz = halfWidth * sine + halfDepth * cosine;
  bounds.expandByPoint(corner.set(x - dx, y - 0.12 * scale, z - dz));
  bounds.expandByPoint(corner.set(x + dx, y + top * scale, z + dz));
}

function mixBounds(out: THREE.Box3, from: THREE.Box3, to: THREE.Box3, t: number) {
  out.min.lerpVectors(from.min, to.min, t);
  out.max.lerpVectors(from.max, to.max, t);
}

function projectionCenter(points: THREE.Vector3[], axis: "x" | "y", distance: number, low: number, high: number) {
  let center = (low + high) / 2;
  // Centre the projected edges, which can be at different depths.
  for (let pass = 0; pass < 3; pass++) {
    let min = Infinity;
    let max = -Infinity;
    let minSlope = 0;
    let maxSlope = 0;
    for (const point of points) {
      const slope = 1 / (distance - point.z);
      const projected = (point[axis] - center) * slope;
      if (projected < min) {
        min = projected;
        minSlope = slope;
      }
      if (projected > max) {
        max = projected;
        maxSlope = slope;
      }
    }
    center = THREE.MathUtils.clamp(center + (min + max) / (minSlope + maxSlope), low, high);
  }
  return center;
}

function fitCamera(
  camera: THREE.PerspectiveCamera,
  bounds: THREE.Box3,
  back: THREE.Vector3,
  width: number,
  height: number,
  top: number,
  bottom: number,
  fit: { right: THREE.Vector3; up: THREE.Vector3; look: THREE.Vector3; points: THREE.Vector3[] },
) {
  const { right, up, look, points } = fit;
  right.set(back.z, 0, -back.x).normalize();
  up.crossVectors(back, right);
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const halfX = (tanV * width / height) * 0.84;
  const halfY = (tanV * Math.max(height - top - bottom, height * 0.12) / height) * 0.84;
  const offsetY = (bottom - top) / 2;
  if (camera.view?.offsetY !== offsetY || camera.view?.width !== width || camera.view?.height !== height) {
    camera.setViewOffset(width, height, 0, offsetY, width, height);
  }

  let left = Infinity;
  let rightEdge = -Infinity;
  let floor = Infinity;
  let ceiling = -Infinity;
  let front = -Infinity;
  points.forEach((point, i) => {
    point.set(i & 1 ? bounds.max.x : bounds.min.x, i & 2 ? bounds.max.y : bounds.min.y, i & 4 ? bounds.max.z : bounds.min.z);
    const x = point.dot(right);
    const y = point.dot(up);
    const z = point.dot(back);
    point.set(x, y, z);
    left = Math.min(left, x - z * halfX);
    rightEdge = Math.max(rightEdge, x + z * halfX);
    floor = Math.min(floor, y - z * halfY);
    ceiling = Math.max(ceiling, y + z * halfY);
    front = Math.max(front, z);
  });

  // A corner at z has depth distance - z. Solve both sets of frustum constraints.
  const distance = Math.max((rightEdge - left) / (2 * halfX), (ceiling - floor) / (2 * halfY), front + camera.near);
  const x = projectionCenter(points, "x", distance, rightEdge - halfX * distance, left + halfX * distance);
  const y = projectionCenter(points, "y", distance, ceiling - halfY * distance, floor + halfY * distance);
  look.copy(right).multiplyScalar(x).addScaledVector(up, y);
  camera.position.copy(look).addScaledVector(back, distance);
  camera.lookAt(look);
}

// ---------- stack layout for the addendum step ----------
function stackSlots(portrait: boolean) {
  const cols = portrait ? 2 : 4;
  const s = portrait ? 0.34 : 0.235;
  const w = SW * s;
  const h = SH * s;
  const gx = w + (portrait ? 1.1 : 0.9);
  const gz = h + (portrait ? 1.9 : 1.7);
  const rows = 8 / cols;
  return SET.map((_, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    return { x: (c - (cols - 1) / 2) * gx, z: (r - (rows - 1) / 2) * gz + 0.4, s };
  });
}

// ---------- label textures (sheet number + price under each stack card) ----------
function labelTexture(text: string, price: string, accent: boolean) {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 96;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, c.width, c.height);
  g.font = "600 44px ui-monospace, SFMono-Regular, Menlo, monospace";
  g.fillStyle = "rgba(255,255,255,0.92)";
  g.textBaseline = "middle";
  g.fillText(text, 6, 48);
  g.font = "600 36px ui-monospace, SFMono-Regular, Menlo, monospace";
  const w = g.measureText(price).width + 36;
  const x = c.width - w - 4;
  g.fillStyle = accent ? PALETTE.wall : "rgba(255,255,255,0.12)";
  g.beginPath();
  g.roundRect(x, 18, w, 60, 30);
  g.fill();
  g.fillStyle = accent ? "#fff" : "rgba(255,255,255,0.75)";
  g.fillText(price, x + 18, 49);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function useTex(url: string, anisotropy = 8) {
  const { gl, invalidate } = useThree();
  const tex = useMemo(() => {
    const t = new THREE.TextureLoader().load(url, () => invalidate());
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = Math.min(anisotropy, gl.capabilities.getMaxAnisotropy());
    return t;
  }, [url, gl, anisotropy, invalidate]);
  useEffect(() => () => tex.dispose(), [tex]);
  return tex;
}

// ---------- scene ----------
function Scene({
  progress,
  pointer,
  portrait,
  small,
  snap,
  overlaySpace,
}: {
  progress: RefObject<number>;
  pointer: RefObject<{ x: number; y: number }>;
  portrait: boolean;
  small: boolean;
  snap: boolean;
  overlaySpace: OverlaySpace;
}) {
  const { camera, invalidate, size } = useThree();
  useEffect(() => invalidate(), [invalidate, overlaySpace, portrait, snap]);
  const sheetTex = useTex(small ? "/landing/tex/a10-2048.jpg" : "/landing/tex/a10-3600.jpg", small ? 4 : 12);
  const walls = useMemo(() => buildWalls(), []);
  const slots = useMemo(() => stackSlots(portrait), [portrait]);
  const others = SET.slice(1);

  const main = useRef<THREE.Group>(null);
  const wallRefs = useRef<(THREE.Mesh | null)[]>([]);
  const wallMats = useRef<(THREE.MeshStandardMaterial | null)[]>([]);
  const pinRefs = useRef<(THREE.Mesh | null)[]>([]);
  const frame = useRef<THREE.Group>(null);
  const cards = useRef<(THREE.Group | null)[]>([]);
  const cardEdges = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const labels = useRef<(THREE.Mesh | null)[]>([]);
  const ring = useRef<THREE.Mesh>(null);

  const state = useRef({ time: 0, p: progress.current ?? 0, back: new THREE.Vector3() });
  const framing = useRef({
    right: new THREE.Vector3(),
    up: new THREE.Vector3(),
    look: new THREE.Vector3(),
    direction: new THREE.Vector3(),
    corner: new THREE.Vector3(),
    paper: new THREE.Box3(),
    subject: new THREE.Box3(),
    points: Array.from({ length: 8 }, () => new THREE.Vector3()),
  });
  const tmpColor = useMemo(() => new THREE.Color(), []);
  const colors = useMemo(
    () => ({
      s3a: new THREE.Color(PALETTE.wall),
      furring: new THREE.Color(PALETTE.furring),
      stair: new THREE.Color(PALETTE.stair),
      edit: new THREE.Color(PALETTE.edit),
      ok: new THREE.Color(PALETTE.ok),
      ghost: new THREE.Color("#e7e4dc"),
    }),
    [],
  );

  const labelTex = useMemo(
    () => SET.map((s, i) => labelTexture(s.n, i === 0 ? "$0" : s.replaced ? "$3" : "$0", s.replaced)),
    [],
  );
  useEffect(() => () => labelTex.forEach((t) => t.dispose()), [labelTex]);

  useFrame((_, dt) => {
    const st = state.current;
    const fit = framing.current;
    const target = progress.current ?? 0;
    const k = snap ? 1 : 1 - Math.exp(-Math.min(dt, 0.05) * 7);
    st.p += (target - st.p) * k;
    if (Math.abs(target - st.p) < 0.0004) st.p = target;
    const p = st.p;

    fit.paper.makeEmpty();
    const ghost = 1 - seg(p, 0.06, 0.12);

    // main sheet: scales down into stack slot 0 for the addendum step
    const toStack = seg(p, 0.8, 0.88);
    if (main.current) {
      const s0 = slots[0];
      main.current.scale.setScalar(lerp(1, s0.s, toStack));
      main.current.position.set(lerp(0, s0.x, toStack), lerp(0, 0.02, toStack), lerp(0, s0.z, toStack));
      includeCard(fit.paper, main.current, fit.corner, 0, WALL_H * 0.7 * ghost);
    }

    // walls
    const sink = 1 - seg(p, 0.69, 0.75);
    // the opening shows the suite already standing, in paper white; it folds flat as the story starts
    const approved = seg(p, 0.6, 0.62);
    const editing = seg(p, 0.52, 0.56);
    walls.forEach((w, i) => {
      const m = wallRefs.current[i];
      const mat = wallMats.current[i];
      if (!m || !mat) return;
      const rise = seg(p, w.a, w.b, backOut);
      const h = Math.max(0.0001, Math.max(WALL_H * rise * sink, WALL_H * 0.7 * ghost));
      m.scale.y = h;
      m.position.y = h / 2;
      m.visible = h > 0.002;
      tmpColor.copy(rise > 0.01 ? colors[w.kind] : colors.ghost);
      if (w.edit) tmpColor.lerp(colors.edit, editing * (1 - approved));
      tmpColor.lerp(colors.ok, approved * 0.85);
      mat.color.copy(tmpColor);
    });

    DOOR_TAGS.forEach((_, i) => {
      const m = pinRefs.current[i];
      if (!m) return;
      const t = seg(p, 0.41 + i * 0.005, 0.44 + i * 0.005, backOut) * sink;
      m.scale.set(Math.max(0.0001, t), Math.max(0.0001, t), Math.max(0.0001, t));
      m.visible = t > 0.002;
    });

    if (frame.current) {
      const t = seg(p, 0.15, 0.2) * (1 - seg(p, 0.29, 0.33));
      frame.current.scale.y = Math.max(0.0001, t);
      frame.current.visible = t > 0.002;
    }

    if (ring.current) {
      const t = editing * (1 - seg(p, 0.66, 0.7));
      ring.current.visible = t > 0.01;
      ring.current.scale.setScalar(0.6 + t * 0.4);
      (ring.current.material as THREE.MeshBasicMaterial).color.copy(approved > 0.5 ? colors.ok : colors.edit);
      (ring.current.material as THREE.MeshBasicMaterial).opacity = 0.9 * t;
    }

    // other sheets: a loose pile under A1.0, then a grid; the replaced ones lift
    const lift = seg(p, 0.9, 0.95, backOut);
    others.forEach((s, j) => {
      const g = cards.current[j];
      if (!g) return;
      const i = j + 1;
      const slot = slots[i];
      const t = seg(p, 0.82 + j * 0.008, 0.88 + j * 0.008);
      const pileX = Math.sin(i * 1.7) * 0.5;
      const pileZ = Math.cos(i * 2.3) * 0.4;
      const pileRot = Math.sin(i * 3.1) * 0.05;
      const up = s.replaced ? lift * 0.9 : 0;
      g.position.set(lerp(pileX, slot.x, t), lerp(-0.06 - j * 0.03, 0.02 + up, t), lerp(pileZ, slot.z, t));
      g.rotation.y = lerp(pileRot, 0, t);
      g.scale.setScalar(lerp(1, slot.s, t));
      includeCard(fit.paper, g, fit.corner, CARD_EDGE, 0.017);
      const edge = cardEdges.current[j];
      if (edge) {
        edge.color.set(s.replaced && lift > 0.05 ? PALETTE.wall : "#2a303b");
        edge.opacity = s.replaced ? 0.35 + 0.65 * lift : 0.6;
      }
    });
    labels.current.forEach((m, i) => {
      if (!m) return;
      const t = seg(p, 0.88, 0.92);
      (m.material as THREE.MeshBasicMaterial).opacity = t;
      m.visible = t > 0.01;
      const slot = slots[i];
      const up = SET[i].replaced ? lift * 0.9 : 0;
      m.position.set(slot.x, 0.06 + up, slot.z + (SH * slot.s) / 2 + LABEL_OFFSET);
      if (m.visible) {
        const width = SW * slot.s;
        const { x, y, z } = m.position;
        fit.paper.expandByPoint(fit.corner.set(x - width / 2, y, z - width * LABEL_ASPECT / 2));
        fit.paper.expandByPoint(fit.corner.set(x + width / 2, y, z + width * LABEL_ASPECT / 2));
      }
    });

    const direction = fit.direction;
    const cameraProgress = directionAt(p, snap, direction);
    // Blend the framing targets on the same beats as the camera angles.
    if (cameraProgress < 0.28) mixBounds(fit.subject, fit.paper, TITLE_BOUNDS, seg(cameraProgress, 0.12, 0.21));
    else if (cameraProgress < 0.64) mixBounds(fit.subject, TITLE_BOUNDS, SUITE_BOUNDS, seg(cameraProgress, 0.28, 0.36));
    else mixBounds(fit.subject, SUITE_BOUNDS, fit.paper, seg(cameraProgress, 0.64, 0.74));

    // Opening: a slow orbit around the plan until the reader starts scrolling.
    const idle = snap ? 0 : 1 - seg(p, 0.015, 0.09);
    if (idle > 0) {
      st.time += Math.min(dt, 0.05);
      const angle = Math.sin(st.time * 0.3) * 0.32 * idle;
      const { x, z } = direction;
      direction.x = x * Math.cos(angle) - z * Math.sin(angle);
      direction.z = x * Math.sin(angle) + z * Math.cos(angle);
    }
    direction.x += (pointer.current?.x ?? 0) * 0.6;
    direction.y += (pointer.current?.y ?? 0) * 0.4;
    direction.normalize();
    st.back.lerp(direction, snap ? 1 : 1 - Math.exp(-Math.min(dt, 0.05) * 5)).normalize();

    const overlay = storyOverlaysAt(target);
    const top = Math.max(overlay.stamp * overlaySpace.stamp, overlay.addendum * overlaySpace.addendum);
    const bottom = Math.max(overlay.readChip, overlay.takeoffChip, overlay.reviewChip) * overlaySpace.chips + overlay.bill * overlaySpace.bill;
    if (size.width > 0 && size.height > 0 && !fit.paper.isEmpty()) {
      fitCamera(camera as THREE.PerspectiveCamera, fit.subject, st.back, size.width, size.height, top, bottom, fit);
    }

    // keep rendering while anything still eases toward its target
    if (idle > 0 || st.p !== target || st.back.distanceToSquared(direction) > 1e-7) invalidate();
  });

  return (
    <>
      <hemisphereLight args={["#e6ecff", "#1a1e26", 0.75]} />
      <ambientLight intensity={0.25} />
      <directionalLight
        position={[9, 18, 7]}
        intensity={2.1}
        castShadow
        shadow-mapSize-width={small ? 1024 : 2048}
        shadow-mapSize-height={small ? 1024 : 2048}
        shadow-camera-left={-16}
        shadow-camera-right={16}
        shadow-camera-top={14}
        shadow-camera-bottom={-14}
        shadow-camera-near={1}
        shadow-camera-far={50}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
      />

      {/* table: only catches shadows */}
      <mesh rotation-x={-Math.PI / 2} position-y={-0.35} receiveShadow>
        <planeGeometry args={[140, 140]} />
        <shadowMaterial opacity={0.42} />
      </mesh>

      {/* the rest of the set */}
      {others.map((s, j) => (
        <group key={s.n} ref={(el) => void (cards.current[j] = el)}>
          <SheetCard url={s.src} edgeRef={(m) => (cardEdges.current[j] = m)} />
        </group>
      ))}
      {SET.map((s, i) => (
        <mesh key={`l${s.n}`} ref={(el) => void (labels.current[i] = el)} rotation-x={-Math.PI / 2} visible={false}>
          <planeGeometry args={[SW * slots[i].s, SW * slots[i].s * LABEL_ASPECT]} />
          <meshBasicMaterial map={labelTex[i]} transparent opacity={0} depthWrite={false} />
        </mesh>
      ))}

      {/* A1.0 with everything that grows out of it */}
      <group ref={main}>
        {/* paper slab */}
        <mesh position-y={-0.06} castShadow receiveShadow>
          <boxGeometry args={[SW, 0.12, SH]} />
          <meshStandardMaterial color={PALETTE.paper} roughness={0.95} />
        </mesh>
        <mesh rotation-x={-Math.PI / 2} position-y={0.001} receiveShadow>
          <planeGeometry args={[SW, SH]} />
          <meshStandardMaterial map={sheetTex} roughness={0.92} color="#fbf8f1" />
        </mesh>

        {/* title block frame */}
        <group ref={frame} visible={false}>
          {(() => {
            const x0 = wx(TITLE_BLOCK.x);
            const x1 = wx(TITLE_BLOCK.x + TITLE_BLOCK.w);
            const z0 = wz(TITLE_BLOCK.y);
            const z1 = wz(TITLE_BLOCK.y + TITLE_BLOCK.h);
            const t = 0.05;
            const h = 0.22;
            const bars: [number, number, number, number][] = [
              [(x0 + x1) / 2, z0, x1 - x0 + t, t],
              [(x0 + x1) / 2, z1, x1 - x0 + t, t],
              [x0, (z0 + z1) / 2, t, z1 - z0],
              [x1, (z0 + z1) / 2, t, z1 - z0],
            ];
            return bars.map(([x, z, w, d], i) => (
              <mesh key={i} position={[x, h / 2, z]} castShadow>
                <boxGeometry args={[w, h, d]} />
                <meshStandardMaterial color={PALETTE.wall} roughness={0.5} />
              </mesh>
            ));
          })()}
        </group>

        {/* partitions */}
        {walls.map((w, i) => {
          const [x1, y1, x2, y2] = w.seg;
          const ax = wx(x1);
          const az = wz(y1);
          const bx = wx(x2);
          const bz = wz(y2);
          const len = Math.hypot(bx - ax, bz - az) + WALL_T;
          const ang = Math.atan2(bz - az, bx - ax);
          return (
            <mesh
              key={i}
              ref={(el) => void (wallRefs.current[i] = el)}
              position={[(ax + bx) / 2, 0, (az + bz) / 2]}
              rotation-y={-ang}
              castShadow
              receiveShadow
              visible={false}
            >
              <boxGeometry args={[len, 1, w.kind === "furring" ? WALL_T * 0.7 : WALL_T]} />
              <meshStandardMaterial
                ref={(el) => void (wallMats.current[i] = el)}
                color={PALETTE.wall}
                roughness={0.6}
                metalness={0}
                emissive="#1b2a6b"
                emissiveIntensity={0.35}
                flatShading
              />
            </mesh>
          );
        })}

        {/* door pins */}
        {DOOR_TAGS.map(([x, y], i) => (
          <mesh key={`d${i}`} ref={(el) => void (pinRefs.current[i] = el)} position={[wx(x), 0, wz(y)]} castShadow visible={false}>
            <cylinderGeometry args={[0.2, 0.2, 0.9, 6]} />
            <meshStandardMaterial color="#232a38" roughness={0.5} flatShading />
          </mesh>
        ))}

        {/* reviewer ring on the stair enclosure */}
        <mesh ref={ring} rotation-x={-Math.PI / 2} position={[STAIR1.x, 0.02, STAIR1.z]} visible={false}>
          <ringGeometry args={[0.85, 1.0, 40]} />
          <meshBasicMaterial color={PALETTE.edit} transparent opacity={0} depthWrite={false} />
        </mesh>
      </group>
    </>
  );
}

function SheetCard({ url, edgeRef }: { url: string; edgeRef: (m: THREE.MeshBasicMaterial | null) => void }) {
  const tex = useTex(url, 4);
  return (
    <group>
      <mesh position-y={-0.05} castShadow receiveShadow>
        <boxGeometry args={[SW + CARD_EDGE, 0.1, SH + CARD_EDGE]} />
        <meshBasicMaterial ref={edgeRef} color="#2a303b" transparent opacity={0.6} />
      </mesh>
      <mesh position-y={-0.045} castShadow receiveShadow>
        <boxGeometry args={[SW, 0.12, SH]} />
        <meshStandardMaterial color={PALETTE.paper} roughness={0.95} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position-y={0.017} receiveShadow>
        <planeGeometry args={[SW, SH]} />
        <meshStandardMaterial map={tex} roughness={0.92} color="#fbf8f1" />
      </mesh>
    </group>
  );
}

/** Calls invalidate() whenever the scroll progress or pointer changes. */
function Driver({ subscribe }: { subscribe: (fn: () => void) => () => void }) {
  const { invalidate } = useThree();
  useEffect(() => subscribe(() => invalidate()), [subscribe, invalidate]);
  return null;
}

export default function PlanScene({
  progress,
  pointer,
  subscribe,
  portrait,
  small,
  snap,
  overlaySpace,
  className,
  onReady,
}: {
  progress: RefObject<number>;
  pointer: RefObject<{ x: number; y: number }>;
  subscribe: (fn: () => void) => () => void;
  portrait: boolean;
  small: boolean;
  snap: boolean;
  overlaySpace: OverlaySpace;
  className?: string;
  onReady?: () => void;
}) {
  return (
    <Canvas
      className={className}
      frameloop="demand"
      shadows="soft"
      dpr={small ? [1, 1.6] : [1, 2]}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      camera={{ fov: 34, near: 0.5, far: 200, position: [-11, 17, 23] }}
      aria-hidden
      onCreated={() => requestAnimationFrame(() => onReady?.())}
    >
      <Driver subscribe={subscribe} />
      <Scene progress={progress} pointer={pointer} portrait={portrait} small={small} snap={snap} overlaySpace={overlaySpace} />
    </Canvas>
  );
}
