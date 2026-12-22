import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Volume2, VolumeX } from 'lucide-react';
import type { RollResolution, RollTier } from '../engine/types';

export interface Dice3DOverlayProps {
  roll: RollResolution;
  statLabel: string;
  isNarrating: boolean;
  onDone: () => void;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  w: number;
  x: number;
  y: number;
  z: number;
}

export interface D10Face {
  indices: [number, number, number, number];
  label: string;
  center: Vec3;
  normal: Vec3;
  upDir: Vec3;
  rightDir: Vec3;
}

export interface D10Geometry {
  vertices: Vec3[];
  faces: D10Face[];
}

// ---------------------------------------------------------------------------
// Pure 3D Vector & Quaternion Math (Zero External Dependencies)
// ---------------------------------------------------------------------------

function vAdd(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function vSub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function vScale(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function vDot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function vCross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function vLen(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function vNorm(v: Vec3): Vec3 {
  const len = vLen(v);
  if (len < 1e-8) return { x: 0, y: 0, z: 1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function qNormalize(q: Quat): Quat {
  const len = Math.hypot(q.w, q.x, q.y, q.z);
  if (len < 1e-8) return { w: 1, x: 0, y: 0, z: 0 };
  return { w: q.w / len, x: q.x / len, y: q.y / len, z: q.z / len };
}

function qMul(a: Quat, b: Quat): Quat {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

function qFromAxisAngle(axis: Vec3, angleRad: number): Quat {
  const n = vNorm(axis);
  const half = angleRad * 0.5;
  const s = Math.sin(half);
  return { w: Math.cos(half), x: n.x * s, y: n.y * s, z: n.z * s };
}

function qSlerp(a: Quat, b: Quat, t: number): Quat {
  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;
  let cosHalf = a.w * bw + a.x * bx + a.y * by + a.z * bz;

  if (cosHalf < 0) {
    cosHalf = -cosHalf;
    bw = -bw;
    bx = -bx;
    by = -by;
    bz = -bz;
  }

  if (cosHalf > 0.9995) {
    return qNormalize({
      w: a.w + t * (bw - a.w),
      x: a.x + t * (bx - a.x),
      y: a.y + t * (by - a.y),
      z: a.z + t * (bz - a.z),
    });
  }

  const halfTheta = Math.acos(Math.min(1, Math.max(-1, cosHalf)));
  const sinHalf = Math.sin(halfTheta);
  const ratioA = Math.sin((1 - t) * halfTheta) / sinHalf;
  const ratioB = Math.sin(t * halfTheta) / sinHalf;

  return qNormalize({
    w: a.w * ratioA + bw * ratioB,
    x: a.x * ratioA + bx * ratioB,
    y: a.y * ratioA + by * ratioB,
    z: a.z * ratioA + bz * ratioB,
  });
}

export function rotateVecByQuat(q: Quat, v: Vec3): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

function quatFromRotationMatrix(
  m00: number,
  m01: number,
  m02: number,
  m10: number,
  m11: number,
  m12: number,
  m20: number,
  m21: number,
  m22: number
): Quat {
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1.0) * 2;
    return qNormalize({
      w: 0.25 * s,
      x: (m21 - m12) / s,
      y: (m02 - m20) / s,
      z: (m10 - m01) / s,
    });
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2;
    return qNormalize({
      w: (m21 - m12) / s,
      x: 0.25 * s,
      y: (m01 + m10) / s,
      z: (m02 + m20) / s,
    });
  }
  if (m11 > m22) {
    const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2;
    return qNormalize({
      w: (m02 - m20) / s,
      x: (m01 + m10) / s,
      y: 0.25 * s,
      z: (m12 + m21) / s,
    });
  }
  const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2;
  return qNormalize({
    w: (m10 - m01) / s,
    x: (m02 + m20) / s,
    y: (m12 + m21) / s,
    z: 0.25 * s,
  });
}

// ---------------------------------------------------------------------------
// Exact 12-Vertex, 10-Kite-Face Pentagonal Trapezohedron (d10) Geometry
// ---------------------------------------------------------------------------

const TENS_FACE_LABELS = ['00', '20', '40', '60', '80', '10', '30', '50', '70', '90'] as const;
const ONES_FACE_LABELS = ['0', '2', '4', '6', '8', '1', '3', '5', '7', '9'] as const;

export function buildD10Geometry(labels: readonly string[]): D10Geometry {
  const vertices: Vec3[] = [];
  // 0: Top pole, 1: Bottom pole
  vertices.push({ x: 0, y: 1.05, z: 0 });
  vertices.push({ x: 0, y: -1.05, z: 0 });

  const ringRadius = 0.95;
  const ringHeight = 0.16;

  // 2..6: Upper ring at k * 72 deg
  for (let k = 0; k < 5; k += 1) {
    const angle = (k * 2 * Math.PI) / 5;
    vertices.push({
      x: ringRadius * Math.cos(angle),
      y: ringHeight,
      z: ringRadius * Math.sin(angle),
    });
  }

  // 7..11: Lower ring at k * 72 deg + 36 deg
  for (let k = 0; k < 5; k += 1) {
    const angle = (k * 2 * Math.PI) / 5 + Math.PI / 5;
    vertices.push({
      x: ringRadius * Math.cos(angle),
      y: -ringHeight,
      z: ringRadius * Math.sin(angle),
    });
  }

  const faces: D10Face[] = [];

  const createKiteFace = (
    rawIndices: [number, number, number, number],
    poleIdx: number,
    bellyIdx: number,
    label: string
  ): D10Face => {
    const p0 = vertices[rawIndices[0]];
    const p1 = vertices[rawIndices[1]];
    const p2 = vertices[rawIndices[2]];
    const p3 = vertices[rawIndices[3]];

    const center: Vec3 = {
      x: (p0.x + p1.x + p2.x + p3.x) * 0.25,
      y: (p0.y + p1.y + p2.y + p3.y) * 0.25,
      z: (p0.z + p1.z + p2.z + p3.z) * 0.25,
    };

    // Diagonal cross product gives the exact symmetric center normal of the kite
    let normal = vNorm(vCross(vSub(p2, p0), vSub(p3, p1)));
    let indices: [number, number, number, number] = [...rawIndices];
    if (vDot(normal, center) < 0) {
      normal = vScale(normal, -1);
      indices = [rawIndices[0], rawIndices[3], rawIndices[2], rawIndices[1]];
    }

    // Upright text axis runs from wide kite belly toward pointed pole
    const rawUp = vSub(vertices[poleIdx], vertices[bellyIdx]);
    const projUp = vSub(rawUp, vScale(normal, vDot(rawUp, normal)));
    const upDir = vNorm(projUp);
    // Right-handed basis: right = up x normal -> when normal=(0,0,1), up=(0,1,0) => right=(1,0,0)
    const rightDir = vNorm(vCross(upDir, normal));

    return { indices, label, center, normal, upDir, rightDir };
  };

  // 5 Upper kites
  for (let k = 0; k < 5; k += 1) {
    const uCur = 2 + k;
    const uNext = 2 + ((k + 1) % 5);
    const lCur = 7 + k;
    faces.push(createKiteFace([0, uNext, lCur, uCur], 0, lCur, labels[k]));
  }

  // 5 Lower kites
  for (let k = 0; k < 5; k += 1) {
    const lCur = 7 + k;
    const lNext = 7 + ((k + 1) % 5);
    const uNext = 2 + ((k + 1) % 5);
    faces.push(createKiteFace([1, lCur, uNext, lNext], 1, uNext, labels[5 + k]));
  }

  return { vertices, faces };
}

/**
 * Computes the exact unit quaternion that rotates the chosen kite face so its
 * outward normal aligns with `targetNormal` (facing the overhead camera with a
 * subtle 3D bevel tilt) and its digit renders upright along `desiredWorldUp`.
 */
export function computeTargetQuaternion(
  face: D10Face,
  targetNormal: Vec3,
  desiredWorldUp: Vec3 = { x: 0, y: 1, z: 0 }
): Quat {
  const wNorm = vNorm(targetNormal);
  const upProj = vSub(desiredWorldUp, vScale(wNorm, vDot(desiredWorldUp, wNorm)));
  const wUp = vNorm(upProj);
  const wRight = vNorm(vCross(wUp, wNorm));

  const lR = face.rightDir;
  const lU = face.upDir;
  const lN = face.normal;

  // R = [wRight wUp wNorm] * [lR lU lN]^T
  const m00 = wRight.x * lR.x + wUp.x * lU.x + wNorm.x * lN.x;
  const m01 = wRight.x * lR.y + wUp.x * lU.y + wNorm.x * lN.y;
  const m02 = wRight.x * lR.z + wUp.x * lU.z + wNorm.x * lN.z;

  const m10 = wRight.y * lR.x + wUp.y * lU.x + wNorm.y * lN.x;
  const m11 = wRight.y * lR.y + wUp.y * lU.y + wNorm.y * lN.y;
  const m12 = wRight.y * lR.z + wUp.y * lU.z + wNorm.y * lN.z;

  const m20 = wRight.z * lR.x + wUp.z * lU.x + wNorm.z * lN.x;
  const m21 = wRight.z * lR.y + wUp.z * lU.y + wNorm.z * lN.y;
  const m22 = wRight.z * lR.z + wUp.z * lU.z + wNorm.z * lN.z;

  return quatFromRotationMatrix(m00, m01, m02, m10, m11, m12, m20, m21, m22);
}

// ---------------------------------------------------------------------------
// Synthesized Web Audio Tactile Clack (Fail-Safe, Zero Assets)
// ---------------------------------------------------------------------------

function playDieClack(audioCtxRef: { current: AudioContext | null }, intensity: number): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const vol = Math.max(0.02, Math.min(0.18, intensity * 0.16));

    // Short filtered noise burst (resin-on-slate impact)
    const sampleCount = Math.floor(ctx.sampleRate * 0.026);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      const env = Math.exp(-i / (sampleCount * 0.24));
      channel[i] = (Math.random() * 2 - 1) * env;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1150 + intensity * 450, now);
    filter.Q.setValueAtTime(1.8, now);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(vol, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.026);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noise.start(now);

    // Low woody triangle body knock (180Hz -> 90Hz)
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(180 + intensity * 35, now);
    osc.frequency.exponentialRampToValueAtTime(88, now + 0.028);

    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(vol * 0.9, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);

    osc.connect(oscGain);
    oscGain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.032);
  } catch {
    // Respect autoplay restrictions silently.
  }
}

// ---------------------------------------------------------------------------
// Palette & Visual Helpers
// ---------------------------------------------------------------------------

interface DieTheme {
  baseRgb: [number, number, number];
  highlightRgb: [number, number, number];
  bevelStroke: string;
  targetBevelStroke: string;
  digitColor: string;
  glowColor: string;
}

const TENS_THEME: DieTheme = {
  baseRgb: [28, 27, 24], // #1c1b18
  highlightRgb: [56, 53, 46], // #38352e
  bevelStroke: 'rgba(234, 230, 220, 0.2)',
  targetBevelStroke: 'rgba(234, 230, 220, 0.45)',
  digitColor: '#f3efe6',
  glowColor: 'rgba(234, 230, 220, 0.12)',
};

const ONES_THEME: DieTheme = {
  baseRgb: [36, 29, 21], // #241d15
  highlightRgb: [78, 56, 29], // #4e381d
  bevelStroke: 'rgba(217, 119, 6, 0.34)',
  targetBevelStroke: 'rgba(245, 158, 11, 0.72)',
  digitColor: '#f59e0b',
  glowColor: 'rgba(217, 119, 6, 0.24)',
};

const TIER_BADGES: Record<
  RollTier,
  { label: string; badgeClass: string; textClass: string }
> = {
  crit_success: {
    label: 'CRITICAL SUCCESS',
    badgeClass: 'bg-[#4ade80]/15 border-[#4ade80]/50 text-[#4ade80]',
    textClass: 'text-[#4ade80]',
  },
  success: {
    label: 'CLEAN SUCCESS',
    badgeClass: 'bg-[#4ade80]/12 border-[#4ade80]/40 text-[#4ade80]',
    textClass: 'text-[#4ade80]',
  },
  partial: {
    label: 'PARTIAL — COST',
    badgeClass: 'bg-[#d97706]/18 border-[#d97706]/55 text-[#f59e0b]',
    textClass: 'text-[#f59e0b]',
  },
  fail: {
    label: 'FAILURE',
    badgeClass: 'bg-[#ef4444]/15 border-[#ef4444]/45 text-[#f87171]',
    textClass: 'text-[#f87171]',
  },
  crit_fail: {
    label: 'CRITICAL FAILURE',
    badgeClass: 'bg-[#ef4444]/22 border-[#ef4444]/65 text-[#ef4444]',
    textClass: 'text-[#ef4444]',
  },
};

function easeOutCubic(t: number): number {
  const u = 1 - Math.min(1, Math.max(0, t));
  return 1 - u * u * u;
}

function computeBounceHeight(t: number, phaseOffset: number): number {
  const lt = Math.max(0, t - phaseOffset);
  if (lt < 0.36) {
    const u = lt / 0.36;
    return 3.1 * (1 - u * u);
  }
  if (lt < 0.72) {
    const u = (lt - 0.36) / 0.36;
    return 1.35 * (1 - (2 * u - 1) ** 2);
  }
  if (lt < 1.02) {
    const u = (lt - 0.72) / 0.3;
    return 0.45 * (1 - (2 * u - 1) ** 2);
  }
  if (lt < 1.24) {
    const u = (lt - 1.02) / 0.22;
    return 0.1 * (1 - (2 * u - 1) ** 2);
  }
  return 0;
}

const TOTAL_ROLL_SECONDS = 1.55;
const LIGHT_DIR = vNorm({ x: -0.42, y: 0.62, z: 0.88 });
const TENS_REST_NORMAL = vNorm({ x: -0.07, y: 0.08, z: 0.994 });
const ONES_REST_NORMAL = vNorm({ x: 0.07, y: 0.07, z: 0.995 });

export function Dice3DOverlay({
  roll,
  statLabel,
  isNarrating,
  onDone,
}: Dice3DOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mutedRef = useRef(false);
  const skipTriggeredRef = useRef(false);
  const doneCalledRef = useRef(false);

  const [muted, setMuted] = useState(false);
  const [settled, setSettled] = useState(false);
  const [skippedToFinish, setSkippedToFinish] = useState(false);

  const tensLabel = roll.tens === 0 ? '00' : String(roll.tens);
  const onesLabel = String(roll.ones);

  const tensGeo = useMemo(() => buildD10Geometry(TENS_FACE_LABELS), []);
  const onesGeo = useMemo(() => buildD10Geometry(ONES_FACE_LABELS), []);

  const targetQuats = useMemo(() => {
    const tensFace =
      tensGeo.faces.find((f) => f.label === tensLabel) ?? tensGeo.faces[0];
    const onesFace =
      onesGeo.faces.find((f) => f.label === onesLabel) ?? onesGeo.faces[0];
    return {
      tensFaceIdx: tensGeo.faces.indexOf(tensFace),
      onesFaceIdx: onesGeo.faces.indexOf(onesFace),
      qTens: computeTargetQuaternion(tensFace, TENS_REST_NORMAL, {
        x: -0.04,
        y: 1,
        z: 0,
      }),
      qOnes: computeTargetQuaternion(onesFace, ONES_REST_NORMAL, {
        x: 0.05,
        y: 1,
        z: 0,
      }),
    };
  }, [onesGeo, onesLabel, tensGeo, tensLabel]);

  const triggerDone = useCallback(() => {
    if (doneCalledRef.current) return;
    doneCalledRef.current = true;
    onDone();
  }, [onDone]);

  // If the player clicked Skip Roll before narration finished, commit immediately once ready.
  useEffect(() => {
    if (skippedToFinish && settled && !isNarrating) {
      triggerDone();
    }
  }, [isNarrating, settled, skippedToFinish, triggerDone]);

  // Allow Enter / Space to dismiss once settled & narration ready
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.key === 'Enter' || event.key === ' ') && settled && !isNarrating) {
        event.preventDefault();
        triggerDone();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isNarrating, settled, triggerDone]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  // Main 60fps 3D Canvas Roll Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastTs: number | null = null;
    let elapsed = 0;
    let settledEmitted = false;

    // Deterministic start orientations & angular velocities derived from roll value
    const seedAngle = (roll.roll * 0.73) % (Math.PI * 2);
    let qTensDyn = qMul(
      qFromAxisAngle({ x: 1, y: 0.4, z: 0.2 }, seedAngle + 1.1),
      qFromAxisAngle({ x: 0, y: 1, z: -0.3 }, seedAngle * 1.7 + 0.5)
    );
    let qOnesDyn = qMul(
      qFromAxisAngle({ x: -0.7, y: 1, z: 0.4 }, seedAngle * 1.3 + 2.4),
      qFromAxisAngle({ x: 0.3, y: 0.2, z: 1 }, seedAngle + 1.8)
    );

    const angAxisTens = vNorm({ x: 0.82, y: 0.54, z: 0.31 });
    const angAxisOnes = vNorm({ x: -0.71, y: 0.65, z: -0.44 });

    const clackMarks = [
      { t: 0.36, intensity: 1.0, fired: false },
      { t: 0.41, intensity: 0.88, fired: false },
      { t: 0.72, intensity: 0.62, fired: false },
      { t: 0.77, intensity: 0.54, fired: false },
      { t: 1.02, intensity: 0.34, fired: false },
      { t: 1.54, intensity: 0.24, fired: false },
    ];

    const renderDie = (
      geo: D10Geometry,
      q: Quat,
      pos: Vec3,
      heightAboveMat: number,
      theme: DieTheme,
      targetFaceIdx: number,
      isSettledNow: boolean,
      cssW: number,
      cssH: number,
      dpr: number
    ) => {
      const camDist = 9.4;
      const projScale = Math.min(cssW * 0.92, cssH * 1.42) * 1.46;
      const cx = cssW * 0.5;
      const cy = cssH * 0.5;

      const project = (worldPt: Vec3): { x: number; y: number; depth: number } => {
        const denom = Math.max(1.2, camDist - worldPt.z);
        return {
          x: cx + (worldPt.x * projScale) / denom,
          y: cy - (worldPt.y * projScale) / denom,
          depth: worldPt.z,
        };
      };

      // Soft ground shadow beneath die, scaled/faded by bounce height
      const shadowCenter = project({ x: pos.x + 0.14, y: pos.y - 0.16, z: -0.95 });
      const shadowRadius = (projScale / (camDist + 0.95)) * (1.02 + heightAboveMat * 0.16);
      const shadowAlpha = Math.max(0.09, 0.44 - heightAboveMat * 0.11);

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const shadowGrad = ctx.createRadialGradient(
        shadowCenter.x,
        shadowCenter.y,
        shadowRadius * 0.12,
        shadowCenter.x,
        shadowCenter.y,
        shadowRadius
      );
      shadowGrad.addColorStop(0, `rgba(0, 0, 0, ${shadowAlpha.toFixed(3)})`);
      shadowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = shadowGrad;
      ctx.beginPath();
      ctx.ellipse(
        shadowCenter.x,
        shadowCenter.y,
        shadowRadius * 1.05,
        shadowRadius * 0.78,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();

      // Subtle warm landing halo on Ones die (or subtle crisp sheen on Tens)
      if (isSettledNow) {
        const haloCenter = project({ x: pos.x, y: pos.y, z: pos.z });
        const haloRadius = (projScale / (camDist - pos.z)) * 1.38;
        const haloGrad = ctx.createRadialGradient(
          haloCenter.x,
          haloCenter.y,
          haloRadius * 0.15,
          haloCenter.x,
          haloCenter.y,
          haloRadius
        );
        haloGrad.addColorStop(0, theme.glowColor);
        haloGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = haloGrad;
        ctx.beginPath();
        ctx.arc(haloCenter.x, haloCenter.y, haloRadius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      const worldVerts = geo.vertices.map((v) => vAdd(rotateVecByQuat(q, v), pos));
      const projectedVerts = worldVerts.map((v) => project(v));

      const visibleFaces: Array<{
        faceIdx: number;
        face: D10Face;
        worldNormal: Vec3;
        worldCenter: Vec3;
        worldRight: Vec3;
        worldUp: Vec3;
        avgZ: number;
      }> = [];

      for (let i = 0; i < geo.faces.length; i += 1) {
        const face = geo.faces[i];
        const worldNormal = rotateVecByQuat(q, face.normal);
        // Back-face culling toward camera (+Z)
        if (worldNormal.z <= 0.02) continue;

        const worldCenter = vAdd(rotateVecByQuat(q, face.center), pos);
        const worldRight = rotateVecByQuat(q, face.rightDir);
        const worldUp = rotateVecByQuat(q, face.upDir);
        const avgZ =
          (worldVerts[face.indices[0]].z +
            worldVerts[face.indices[1]].z +
            worldVerts[face.indices[2]].z +
            worldVerts[face.indices[3]].z) *
          0.25;

        visibleFaces.push({
          faceIdx: i,
          face,
          worldNormal,
          worldCenter,
          worldRight,
          worldUp,
          avgZ,
        });
      }

      // Painter's algorithm (back to front)
      visibleFaces.sort((a, b) => a.avgZ - b.avgZ);

      for (const vf of visibleFaces) {
        const light = Math.max(0, vDot(vf.worldNormal, LIGHT_DIR));
        const rim = Math.pow(Math.max(0, 1 - vf.worldNormal.z), 2) * 0.16;
        const shade = Math.min(1, 0.18 + light * 0.82 + rim);

        const r = Math.round(
          theme.baseRgb[0] + (theme.highlightRgb[0] - theme.baseRgb[0]) * shade
        );
        const g = Math.round(
          theme.baseRgb[1] + (theme.highlightRgb[1] - theme.baseRgb[1]) * shade
        );
        const b = Math.round(
          theme.baseRgb[2] + (theme.highlightRgb[2] - theme.baseRgb[2]) * shade
        );

        const isTargetFace = vf.faceIdx === targetFaceIdx;

        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.beginPath();
        const p0 = projectedVerts[vf.face.indices[0]];
        ctx.moveTo(p0.x, p0.y);
        for (let k = 1; k < 4; k += 1) {
          const pk = projectedVerts[vf.face.indices[k]];
          ctx.lineTo(pk.x, pk.y);
        }
        ctx.closePath();

        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.fill();
        ctx.lineWidth = isTargetFace && isSettledNow ? 1.5 : 1;
        ctx.lineJoin = 'round';
        ctx.strokeStyle =
          isTargetFace && isSettledNow ? theme.targetBevelStroke : theme.bevelStroke;
        ctx.stroke();

        // Render perspective-aligned digit directly onto the kite facet
        const camAlign = vf.worldNormal.z;
        if (camAlign > 0.2) {
          const pC = project(vf.worldCenter);
          const probe = 0.38;
          const pR = project(vAdd(vf.worldCenter, vScale(vf.worldRight, probe)));
          const pU = project(vAdd(vf.worldCenter, vScale(vf.worldUp, probe)));

          const rx = (pR.x - pC.x) / probe;
          const ry = (pR.y - pC.y) / probe;
          const ux = (pU.x - pC.x) / probe;
          const uy = (pU.y - pC.y) / probe;

          const baseUnits = 72;
          const a = rx / baseUnits;
          const bM = ry / baseUnits;
          const c = -ux / baseUnits;
          const d = -uy / baseUnits;

          const textAlpha = Math.min(1, Math.max(0.15, (camAlign - 0.16) / 0.52));
          ctx.globalAlpha = textAlpha;
          ctx.transform(a, bM, c, d, pC.x, pC.y);

          const isTwoChar = vf.face.label.length >= 2;
          ctx.font = `700 ${isTwoChar ? 29 : 34}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';

          // Subtle engraved shadow beneath digit
          ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
          ctx.fillText(vf.face.label, 0.8, 1.4);

          ctx.fillStyle = theme.digitColor;
          ctx.fillText(vf.face.label, 0, 0);
        }

        ctx.restore();
      }
    };

    const drawFrame = (ts: number) => {
      if (lastTs === null) {
        lastTs = ts;
      }
      const rawDt = (ts - lastTs) / 1000;
      const dt = Math.min(0.05, Math.max(0, rawDt));
      lastTs = ts;

      if (skipTriggeredRef.current) {
        elapsed = TOTAL_ROLL_SECONDS;
      } else {
        elapsed = Math.min(TOTAL_ROLL_SECONDS, elapsed + dt);
      }

      // Trigger subtle Web Audio clacks at floor bounce timestamps
      if (!mutedRef.current && !skipTriggeredRef.current) {
        for (const mark of clackMarks) {
          if (!mark.fired && elapsed >= mark.t) {
            mark.fired = true;
            playDieClack(audioCtxRef, mark.intensity);
          }
        }
      }

      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(260, Math.round(rect.width));
      const cssH = Math.max(180, Math.round(rect.height));
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);

      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }

      // Draw slate/felt roll tray surface
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      const trayGrad = ctx.createRadialGradient(
        cssW * 0.5,
        cssH * 0.45,
        16,
        cssW * 0.5,
        cssH * 0.5,
        Math.max(cssW, cssH) * 0.68
      );
      trayGrad.addColorStop(0, '#1e1d19');
      trayGrad.addColorStop(1, '#11100e');
      ctx.fillStyle = trayGrad;
      ctx.fillRect(0, 0, cssW, cssH);

      // Subtle inner felt border ring
      ctx.strokeStyle = 'rgba(217, 119, 6, 0.14)';
      ctx.lineWidth = 1;
      ctx.strokeRect(10.5, 10.5, cssW - 21, cssH - 21);
      ctx.restore();

      // Advance dynamic tumble angular velocity (decays smoothly into Phase 2)
      const spinDecay = Math.max(0, 1 - elapsed / 1.25);
      const speedTens = 13.5 * spinDecay * spinDecay + 0.5;
      const speedOnes = 15.2 * spinDecay * spinDecay + 0.5;

      if (elapsed < TOTAL_ROLL_SECONDS && !skipTriggeredRef.current) {
        qTensDyn = qNormalize(qMul(qFromAxisAngle(angAxisTens, speedTens * dt), qTensDyn));
        qOnesDyn = qNormalize(qMul(qFromAxisAngle(angAxisOnes, speedOnes * dt), qOnesDyn));
      }

      // Phase 2 (0.75s..1.55s): smoothly slerp into guaranteed target face quaternion
      const blendT =
        elapsed <= 0.75
          ? 0
          : elapsed >= TOTAL_ROLL_SECONDS
            ? 1
            : easeOutCubic((elapsed - 0.75) / (TOTAL_ROLL_SECONDS - 0.75));

      const qTens = blendT >= 1 ? targetQuats.qTens : qSlerp(qTensDyn, targetQuats.qTens, blendT);
      const qOnes = blendT >= 1 ? targetQuats.qOnes : qSlerp(qOnesDyn, targetQuats.qOnes, blendT);

      // Horizontal travel arcs + 3 damped bounces
      const moveT = easeOutCubic(Math.min(1, elapsed / 1.18));
      const hTens = computeBounceHeight(elapsed, 0);
      const hOnes = computeBounceHeight(elapsed, 0.05);

      // Subtle final settle micro-impact dip at 1.48..1.55s
      const settlePulse =
        elapsed > 1.45 && elapsed < TOTAL_ROLL_SECONDS
          ? Math.sin(((elapsed - 1.45) / 0.1) * Math.PI) * 0.05
          : 0;

      const posTens: Vec3 = {
        x: -3.2 + (-1.38 - -3.2) * moveT,
        y: 0.72 + (0.04 - 0.72) * moveT,
        z: hTens - settlePulse,
      };

      const posOnes: Vec3 = {
        x: 3.15 + (1.38 - 3.15) * moveT,
        y: -0.68 + (-0.04 - -0.68) * moveT,
        z: hOnes - settlePulse,
      };

      const isSettledNow = elapsed >= TOTAL_ROLL_SECONDS;

      // Render further die first for correct overlap if arcs cross
      if (posTens.z <= posOnes.z) {
        renderDie(
          tensGeo,
          qTens,
          posTens,
          hTens,
          TENS_THEME,
          targetQuats.tensFaceIdx,
          isSettledNow,
          cssW,
          cssH,
          dpr
        );
        renderDie(
          onesGeo,
          qOnes,
          posOnes,
          hOnes,
          ONES_THEME,
          targetQuats.onesFaceIdx,
          isSettledNow,
          cssW,
          cssH,
          dpr
        );
      } else {
        renderDie(
          onesGeo,
          qOnes,
          posOnes,
          hOnes,
          ONES_THEME,
          targetQuats.onesFaceIdx,
          isSettledNow,
          cssW,
          cssH,
          dpr
        );
        renderDie(
          tensGeo,
          qTens,
          posTens,
          hTens,
          TENS_THEME,
          targetQuats.tensFaceIdx,
          isSettledNow,
          cssW,
          cssH,
          dpr
        );
      }

      if (isSettledNow && !settledEmitted) {
        settledEmitted = true;
        setSettled(true);
      }

      if (!isSettledNow) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    rafId = window.requestAnimationFrame(drawFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [onesGeo, roll.roll, targetQuats, tensGeo]);

  // Cleanup AudioContext on unmount
  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  const handleSkipRoll = (e: React.MouseEvent) => {
    e.stopPropagation();
    skipTriggeredRef.current = true;
    setSkippedToFinish(true);
    setSettled(true);
  };

  // Odds bar segment percentages (01..100)
  const critPct = 5;
  const cleanSuccessPct = Math.max(0, roll.target - 5);
  const partialEnd = Math.min(95, roll.target + 12);
  const partialPct = Math.max(0, partialEnd - roll.target);
  const failPct = Math.max(0, 100 - partialEnd);
  const needleLeftPct = Math.max(1, Math.min(99, roll.roll - 0.5));

  const verdict = TIER_BADGES[roll.tier];
  const canDismissOnTap = settled && !isNarrating;

  return (
    <div
      data-testid="dice-overlay"
      data-settled={settled ? 'true' : 'false'}
      data-tens={tensLabel}
      data-ones={onesLabel}
      role="dialog"
      aria-modal="true"
      aria-label={`Percentile dice roll for ${statLabel}`}
      onClick={() => {
        if (canDismissOnTap) triggerDone();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0d0d0b]/88 backdrop-blur-sm"
    >
      <div
        onClick={(e) => {
          if (!canDismissOnTap) e.stopPropagation();
        }}
        className={`w-full max-w-md rounded-2xl bg-[#161512] border border-[#2f2c26] shadow-2xl overflow-hidden ${
          canDismissOnTap ? 'cursor-pointer' : ''
        }`}
      >
        {/* Top Bar: Stat · Difficulty + Audio Mute + Skip Roll */}
        <div className="px-4 pt-3.5 pb-2.5 border-b border-[#26241f] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#eae6dc] truncate">
                {statLabel} · {roll.difficulty.toUpperCase()}
              </p>
              <p className="font-mono text-[11px] text-[#8e887c] tabular-nums">
                Target ≤ {roll.target} (d100)
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {!settled && (
                <button
                  type="button"
                  onClick={handleSkipRoll}
                  className="min-h-[34px] px-2.5 rounded-lg text-[11px] font-mono text-[#9a9488] hover:text-[#eae6dc] hover:bg-[#23211d] transition-colors cursor-pointer"
                >
                  Skip Roll
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setMuted((m) => !m);
                }}
                aria-label={muted ? 'Unmute dice sound' : 'Mute dice sound'}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#9a9488] hover:text-[#eae6dc] hover:bg-[#23211d] transition-colors cursor-pointer"
              >
                {muted ? (
                  <VolumeX className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Volume2 className="w-4 h-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {/* 01-100 Horizontal Odds Bar */}
          <div className="space-y-1">
            <div className="relative h-2.5 w-full rounded-full overflow-hidden bg-[#24221d] flex">
              <div
                style={{ width: `${critPct}%` }}
                className="h-full bg-[#4ade80]"
                title="01–05 Critical Success"
              />
              <div
                style={{ width: `${cleanSuccessPct}%` }}
                className="h-full bg-[#4ade80]/65"
                title={`06–${roll.target} Clean Success`}
              />
              <div
                style={{ width: `${partialPct}%` }}
                className="h-full bg-[#d97706]"
                title={`${roll.target + 1}–${partialEnd} Partial Success (Cost)`}
              />
              <div
                style={{ width: `${failPct}%` }}
                className="h-full bg-[#ef4444]/80"
                title={`${partialEnd + 1}–100 Failure`}
              />

              {/* Sharp Outcome Needle on Settle */}
              {settled && (
                <div
                  style={{ left: `${needleLeftPct}%` }}
                  className="absolute top-0 bottom-0 w-1 -ml-0.5 bg-[#ffffff] shadow-[0_0_8px_rgba(255,255,255,0.95)] transition-all duration-150"
                  aria-hidden="true"
                />
              )}
            </div>
            <div className="flex items-center justify-between font-mono text-[10px] text-[#7c766b] tabular-nums">
              <span>01 CRIT</span>
              <span>≤{roll.target} OK</span>
              <span>≤{partialEnd} COST</span>
              <span>100</span>
            </div>
          </div>
        </div>

        {/* 3D Canvas Roll Tray */}
        <div className="relative w-full h-[220px] sm:h-[244px] bg-[#12110f]">
          <canvas
            ref={canvasRef}
            className="block w-full h-full"
            aria-hidden="true"
          />
          <div className="pointer-events-none absolute bottom-2 inset-x-4 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.14em] text-[#7c766b]">
            <span>Tens · Obsidian</span>
            <span>Ones · Brass</span>
          </div>
        </div>

        {/* Verdict & Continue Footer */}
        <div className="px-4 py-3.5 border-t border-[#26241f] bg-[#151411] space-y-3">
          {settled ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="font-mono tabular-nums">
                  <p className={`text-xl font-bold leading-tight ${verdict.textClass}`}>
                    {roll.roll}{' '}
                    <span className="text-xs font-normal text-[#9a9488]">
                      vs ≤ {roll.target}
                    </span>
                  </p>
                  <p className="text-[11px] text-[#7c766b]">
                    Tens {tensLabel} + Ones {onesLabel}
                  </p>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-md border font-mono text-[11px] font-semibold tracking-wider whitespace-nowrap ${verdict.badgeClass}`}
                >
                  {verdict.label}
                </span>
              </div>

              {isNarrating ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="w-full min-h-[44px] px-4 rounded-xl bg-[#1f1e1a] border border-[#2f2c26] flex items-center justify-center gap-2 font-mono text-xs text-[#cfc9bc] animate-pulse"
                >
                  <Loader2
                    className="w-3.5 h-3.5 animate-spin text-[#d97706]"
                    aria-hidden="true"
                  />
                  <span>Writing scene...</span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    triggerDone();
                  }}
                  className="w-full min-h-[44px] px-4 rounded-xl bg-[#d97706] hover:bg-[#b45309] active:scale-[0.99] text-[#121210] font-semibold text-sm transition-colors cursor-pointer"
                >
                  Read Scene
                </button>
              )}
            </>
          ) : (
            <div className="min-h-[68px] flex flex-col items-center justify-center gap-1 text-center">
              <p className="font-mono text-xs uppercase tracking-[0.18em] text-[#d97706]">
                Rolling Percentile Dice...
              </p>
              <p className="font-serif italic text-xs text-[#9a9488] line-clamp-1">
                {roll.stakes}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
