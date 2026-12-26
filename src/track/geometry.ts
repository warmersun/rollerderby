import * as THREE from 'three';
import type { PenaltyBoxSeat, TeamSide, TrackBoundsSample, TrackCoords } from '../types';

/**
 * Exact WFTDA Flat Track metric dimensions (1 unit = 1 meter, CCW viewed from +Y).
 * - Inside turn centers: (-5.334, 0) and (+5.334, 0), 35 ft (10.668 m) apart.
 * - Inside radius: 3.810 m (12.5 ft).
 * - Outside radius: 8.0772 m (26.5 ft), offset 0.3048 m (1 ft) toward each turn's exit:
 *   - Right turn (+5.334, 0): CCW entrance at +Z, exit at -Z => outer center (+5.334, -0.3048).
 *     Width: 3.9624 m (13 ft) entrance, ~4.267 m (14 ft) apex, 4.572 m (15 ft) exit.
 *   - Left turn (-5.334, 0): CCW entrance at -Z, exit at +Z => outer center (-5.334, +0.3048).
 *     Width: 3.9624 m (13 ft) entrance, ~4.267 m (14 ft) apex, 4.572 m (15 ft) exit.
 * - Bottom straightaway (+Z) travels +X; top straightaway (-Z) travels -X.
 * - Pivot Line: x = +5.334 on bottom straightaway (+Z).
 * - Jammer Line: 9.144 m (30 ft) behind Pivot Line => x = -3.810 on bottom straightaway (+Z).
 * - s = 0 is at the Jammer Line and increases CCW in [0, TRACK_LENGTH).
 */

const FT_TO_M = 0.3048;

const STRAIGHT_LENGTH = 35 * FT_TO_M; // 10.668 m
const HALF_STRAIGHT = STRAIGHT_LENGTH * 0.5; // 5.334 m
const R_IN = 12.5 * FT_TO_M; // 3.810 m
const R_OUT = 26.5 * FT_TO_M; // 8.0772 m
const OUTER_OFFSET = 1.0 * FT_TO_M; // 0.3048 m
const R_REF = R_IN + 7.0 * FT_TO_M; // 5.9436 m (canonical 14 ft midpoint radius)
const TURN_LENGTH = Math.PI * R_REF; // ~18.6724 m

const TOTAL_LENGTH = 2 * STRAIGHT_LENGTH + 2 * TURN_LENGTH; // ~58.6807 m

const JAMMER_LINE_X = HALF_STRAIGHT - 30 * FT_TO_M; // -3.810 m
const PIVOT_LINE_X = HALF_STRAIGHT; // +5.334 m

// Arc coordinate measured from start of bottom straightaway (x = -5.334, +Z) before shifting s=0 to Jammer Line
const JAMMER_OFFSET_FROM_BOTTOM_START = JAMMER_LINE_X - -HALF_STRAIGHT; // 1.524 m (5 ft)
const PIVOT_OFFSET_FROM_BOTTOM_START = STRAIGHT_LENGTH; // 10.668 m

// Safety / ref lane outer boundary (10 ft beyond outer edge at widest point 8.382 m)
const SAFETY_LANE_MARGIN = 10 * FT_TO_M; // 3.048 m
const FLOOR_HALF_X = 32.92 * 0.5; // 16.46 m (108 ft total floor length)
const FLOOR_HALF_Z = 22.86 * 0.5; // 11.43 m (75 ft total floor width)

// Track segment boundaries in internal unshifted coordinate u ∈ [0, TOTAL_LENGTH):
// 0: Bottom straightaway (+Z, -X -> +X): [0, STRAIGHT_LENGTH)
// 1: Right turn (CCW +Z -> +X -> -Z): [STRAIGHT_LENGTH, STRAIGHT_LENGTH + TURN_LENGTH)
// 2: Top straightaway (-Z, +X -> -X): [STRAIGHT_LENGTH + TURN_LENGTH, 2*STRAIGHT_LENGTH + TURN_LENGTH)
// 3: Left turn (CCW -Z -> -X -> +Z): [2*STRAIGHT_LENGTH + TURN_LENGTH, TOTAL_LENGTH)

const U_RIGHT_TURN_START = STRAIGHT_LENGTH;
const U_TOP_STRAIGHT_START = STRAIGHT_LENGTH + TURN_LENGTH;
const U_LEFT_TURN_START = 2 * STRAIGHT_LENGTH + TURN_LENGTH;

export const TRACK_LENGTH = TOTAL_LENGTH;

export const TRACK_CONSTANTS = {
  FT_TO_M,
  STRAIGHT_LENGTH,
  HALF_STRAIGHT,
  R_IN,
  R_OUT,
  R_REF,
  OUTER_OFFSET,
  TURN_LENGTH,
  TRACK_LENGTH: TOTAL_LENGTH,
  JAMMER_LINE_X,
  PIVOT_LINE_X,
  JAMMER_LINE_S: 0,
  PIVOT_LINE_S: PIVOT_OFFSET_FROM_BOTTOM_START - JAMMER_OFFSET_FROM_BOTTOM_START, // 9.144 m (30 ft)
  WIDTH_ENTRANCE: R_OUT - OUTER_OFFSET - R_IN, // 3.9624 m (13 ft)
  WIDTH_APEX: R_OUT - R_IN, // 4.2672 m (14 ft)
  WIDTH_EXIT: R_OUT + OUTER_OFFSET - R_IN, // 4.5720 m (15 ft)
  LEFT_CENTER_X: -HALF_STRAIGHT,
  RIGHT_CENTER_X: HALF_STRAIGHT,
  RIGHT_OUTER_CENTER_Z: -OUTER_OFFSET,
  LEFT_OUTER_CENTER_Z: OUTER_OFFSET,
  SAFETY_LANE_MARGIN,
  FLOOR_WIDTH: 32.92,
  FLOOR_DEPTH: 22.86,
  FLOOR_HALF_X,
  FLOOR_HALF_Z,
  HASH_INTERVAL: 10 * FT_TO_M, // 3.048 m
  PACK_PROXIMITY_M: 10 * FT_TO_M, // 3.048 m (WFTDA: pack = blockers within 10 ft)
  ENGAGEMENT_ZONE_BACK_M: 20 * FT_TO_M, // 6.096 m
  ENGAGEMENT_ZONE_FRONT_M: 20 * FT_TO_M, // 6.096 m
} as const;

export function wrapS(s: number): number {
  const m = s % TOTAL_LENGTH;
  return m < 0 ? m + TOTAL_LENGTH : m;
}

/** Shortest signed track delta from sFrom to sTo along CCW track in (-TRACK_LENGTH/2, TRACK_LENGTH/2]. */
export function signedTrackDelta(sFrom: number, sTo: number): number {
  let d = (sTo - sFrom) % TOTAL_LENGTH;
  if (d > TOTAL_LENGTH * 0.5) d -= TOTAL_LENGTH;
  if (d <= -TOTAL_LENGTH * 0.5) d += TOTAL_LENGTH;
  return d;
}

function sToU(s: number): number {
  return wrapS(s + JAMMER_OFFSET_FROM_BOTTOM_START);
}

function uToS(u: number): number {
  return wrapS(u - JAMMER_OFFSET_FROM_BOTTOM_START);
}

/**
 * Exact outer radius from inner turn center along unit ray (cos θ, sin θ).
 * Right turn outer center is shifted (0, -OUTER_OFFSET); left turn is (0, +OUTER_OFFSET).
 */
/**
 * Outer boundary distance from the inside line along a straightaway, t ∈ [0,1] from turn exit (15 ft)
 * to next turn entrance (13 ft). Cubic smoothstep keeps exact WFTDA widths at both ends and gives
 * dz/dx = 0 at the endpoints, matching the outer-turn arcs' horizontal tangents (C0 + C1 continuous).
 */
function straightOuterMag(t: number): number {
  const tc = Math.max(0, Math.min(1, t));
  const k = tc * tc * (3 - 2 * tc);
  return (R_OUT + OUTER_OFFSET) * (1 - k) + (R_OUT - OUTER_OFFSET) * k;
}

function turnOuterRadius(theta: number, outerOffsetZ: number): number {
  const ud = Math.sin(theta) * outerOffsetZ;
  return ud + Math.sqrt(Math.max(0, ud * ud + R_OUT * R_OUT - OUTER_OFFSET * OUTER_OFFSET));
}

interface RawFrame {
  innerX: number;
  innerZ: number;
  outerX: number;
  outerZ: number;
  normalX: number;
  normalZ: number;
  tangentX: number;
  tangentZ: number;
  rIn: number;
  rOut: number;
  isTurn: boolean;
  isApexZone: boolean;
}

function sampleRawU(uRaw: number): RawFrame {
  const u = wrapS(uRaw);

  if (u < U_RIGHT_TURN_START) {
    // Bottom straightaway (+Z), moving +X
    const t = u / STRAIGHT_LENGTH; // 0 at left exit, 1 at right entrance
    const x = -HALF_STRAIGHT + u;
    const zOut = straightOuterMag(t);
    return {
      innerX: x,
      innerZ: R_IN,
      outerX: x,
      outerZ: zOut,
      normalX: 0,
      normalZ: 1,
      tangentX: 1,
      tangentZ: 0,
      rIn: R_IN,
      rOut: zOut,
      isTurn: false,
      isApexZone: false,
    };
  }

  if (u < U_TOP_STRAIGHT_START) {
    // Right turn (center +HALF_STRAIGHT, 0), CCW from θ = +π/2 (+Z) to -π/2 (-Z)
    const t = (u - U_RIGHT_TURN_START) / TURN_LENGTH;
    const theta = Math.PI * 0.5 - t * Math.PI;
    const nx = Math.cos(theta);
    const nz = Math.sin(theta);
    const rOut = turnOuterRadius(theta, -OUTER_OFFSET);
    // CCW tangent when θ decreases: d/d(-θ)(cos θ, sin θ) = (sin θ, -cos θ)
    return {
      innerX: HALF_STRAIGHT + R_IN * nx,
      innerZ: R_IN * nz,
      outerX: HALF_STRAIGHT + rOut * nx,
      outerZ: rOut * nz,
      normalX: nx,
      normalZ: nz,
      tangentX: nz,
      tangentZ: -nx,
      rIn: R_IN,
      rOut,
      isTurn: true,
      isApexZone: Math.abs(theta) < 0.72,
    };
  }

  if (u < U_LEFT_TURN_START) {
    // Top straightaway (-Z), moving -X
    const localU = u - U_TOP_STRAIGHT_START;
    const t = localU / STRAIGHT_LENGTH; // 0 at right exit, 1 at left entrance
    const x = HALF_STRAIGHT - localU;
    const zOutMag = straightOuterMag(t);
    return {
      innerX: x,
      innerZ: -R_IN,
      outerX: x,
      outerZ: -zOutMag,
      normalX: 0,
      normalZ: -1,
      tangentX: -1,
      tangentZ: 0,
      rIn: R_IN,
      rOut: zOutMag,
      isTurn: false,
      isApexZone: false,
    };
  }

  // Left turn (center -HALF_STRAIGHT, 0), CCW from θ = -π/2 (-Z) through -π (-X) to -3π/2 (+Z)
  const localU = u - U_LEFT_TURN_START;
  const t = localU / TURN_LENGTH;
  const theta = -Math.PI * 0.5 - t * Math.PI;
  const nx = Math.cos(theta);
  const nz = Math.sin(theta);
  const rOut = turnOuterRadius(theta, OUTER_OFFSET);
  return {
    innerX: -HALF_STRAIGHT + R_IN * nx,
    innerZ: R_IN * nz,
    outerX: -HALF_STRAIGHT + rOut * nx,
    outerZ: rOut * nz,
    normalX: nx,
    normalZ: nz,
    tangentX: nz,
    tangentZ: -nx,
    rIn: R_IN,
    rOut,
    isTurn: true,
    isApexZone: Math.abs(Math.sin(theta)) < 0.66,
  };
}

export function getTrackCenterlinePoint(s: number, target = new THREE.Vector3()): THREE.Vector3 {
  const f = sampleRawU(sToU(s));
  return target.set(0.5 * (f.innerX + f.outerX), 0, 0.5 * (f.innerZ + f.outerZ));
}

export function getTrackTangent(s: number, target = new THREE.Vector3()): THREE.Vector3 {
  const f = sampleRawU(sToU(s));
  return target.set(f.tangentX, 0, f.tangentZ).normalize();
}

export function getTrackOutwardNormal(s: number, target = new THREE.Vector3()): THREE.Vector3 {
  const f = sampleRawU(sToU(s));
  return target.set(f.normalX, 0, f.normalZ).normalize();
}

export function getTrackBoundsAt(s: number): TrackBoundsSample {
  const f = sampleRawU(sToU(s));
  const inner = new THREE.Vector3(f.innerX, 0, f.innerZ);
  const outer = new THREE.Vector3(f.outerX, 0, f.outerZ);
  const center = new THREE.Vector3(0.5 * (f.innerX + f.outerX), 0, 0.5 * (f.innerZ + f.outerZ));
  const normal = new THREE.Vector3(f.normalX, 0, f.normalZ).normalize();
  const tangent = new THREE.Vector3(f.tangentX, 0, f.tangentZ).normalize();
  return {
    inner,
    outer,
    center,
    width: f.rOut - f.rIn,
    rIn: f.rIn,
    rOut: f.rOut,
    normal,
    tangent,
  };
}

export function trackToWorld(
  s: number,
  lateral: number,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  const f = sampleRawU(sToU(s));
  const rMid = 0.5 * (f.rIn + f.rOut);
  const offset = rMid - f.rIn + lateral;
  return target.set(f.innerX + f.normalX * offset, 0, f.innerZ + f.normalZ * offset);
}

export function worldToTrackCoords(x: number, z: number): TrackCoords {
  let u = 0;
  let r = 0;
  let rIn = R_IN;
  let rOut = R_OUT;
  let isTurn = false;
  let isApexZone = false;

  if (x > HALF_STRAIGHT) {
    // Right turn
    const dx = x - HALF_STRAIGHT;
    const dz = z;
    r = Math.hypot(dx, dz);
    const theta = Math.atan2(dz, dx); // in [-π/2, +π/2]
    const t = (Math.PI * 0.5 - theta) / Math.PI; // 0 at +Z, 1 at -Z
    u = U_RIGHT_TURN_START + Math.max(0, Math.min(1, t)) * TURN_LENGTH;
    rOut = turnOuterRadius(theta, -OUTER_OFFSET);
    isTurn = true;
    isApexZone = Math.abs(theta) < 0.72;
  } else if (x < -HALF_STRAIGHT) {
    // Left turn
    const dx = x + HALF_STRAIGHT;
    const dz = z;
    r = Math.hypot(dx, dz);
    let theta = Math.atan2(dz, dx); // in [-π, -π/2] or [π/2, π]
    if (theta > 0) theta -= Math.PI * 2; // now in [-3π/2, -π/2]
    const t = (-Math.PI * 0.5 - theta) / Math.PI; // 0 at -Z, 1 at +Z
    u = U_LEFT_TURN_START + Math.max(0, Math.min(1, t)) * TURN_LENGTH;
    rOut = turnOuterRadius(theta, OUTER_OFFSET);
    isTurn = true;
    isApexZone = Math.abs(Math.sin(theta)) < 0.66;
  } else if (z >= 0) {
    // Bottom straightaway (+Z), moving +X
    const localU = x + HALF_STRAIGHT;
    const t = localU / STRAIGHT_LENGTH;
    u = localU;
    r = z;
    rOut = straightOuterMag(t);
  } else {
    // Top straightaway (-Z), moving -X
    const localU = HALF_STRAIGHT - x;
    const t = localU / STRAIGHT_LENGTH;
    u = U_TOP_STRAIGHT_START + localU;
    r = -z;
    rOut = straightOuterMag(t);
  }

  const width = rOut - rIn;
  const rMid = 0.5 * (rIn + rOut);
  const lateral = r - rMid;
  const inBounds = r >= rIn && r <= rOut;
  const distOutside = r < rIn ? rIn - r : r > rOut ? r - rOut : 0;

  return {
    s: uToS(u),
    lateral,
    width,
    inBounds,
    distOutside,
    isTurn,
    isApexZone,
  };
}

/**
 * Closed inner boundary polygon samples ordered CCW starting from Jammer Line s=0.
 * Does not duplicate the final closing vertex.
 */
export function getInnerBoundaryPoints(segments = 128): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segments; i++) {
    const s = (i / segments) * TOTAL_LENGTH;
    const f = sampleRawU(sToU(s));
    pts.push(new THREE.Vector3(f.innerX, 0, f.innerZ));
  }
  return pts;
}

/**
 * Closed outer boundary polygon samples ordered CCW starting from Jammer Line s=0.
 * Does not duplicate the final closing vertex.
 */
export function getOuterBoundaryPoints(segments = 128): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segments; i++) {
    const s = (i / segments) * TOTAL_LENGTH;
    const f = sampleRawU(sToU(s));
    pts.push(new THREE.Vector3(f.outerX, 0, f.outerZ));
  }
  return pts;
}

/**
 * Penalty Box seats located outside the top straightaway (-Z) in the safety zone,
 * clearly visible to players and broadcast camera: 3 Home chairs + 3 Away chairs.
 */
export function getPenaltyBoxSeats(team?: TeamSide): PenaltyBoxSeat[] {
  const zSeat = -9.95;
  const seats: PenaltyBoxSeat[] = [
    // Home seats (viewer's left side of box, facing +Z toward the track)
    { index: 0, team: 'home', position: new THREE.Vector3(-3.0, 0, zSeat), yaw: 0 },
    { index: 1, team: 'home', position: new THREE.Vector3(-2.0, 0, zSeat), yaw: 0 },
    { index: 2, team: 'home', position: new THREE.Vector3(-1.0, 0, zSeat), yaw: 0 },
    // Away seats (viewer's right side of box, facing +Z toward the track)
    { index: 0, team: 'away', position: new THREE.Vector3(1.0, 0, zSeat), yaw: 0 },
    { index: 1, team: 'away', position: new THREE.Vector3(2.0, 0, zSeat), yaw: 0 },
    { index: 2, team: 'away', position: new THREE.Vector3(3.0, 0, zSeat), yaw: 0 },
  ];
  return team ? seats.filter((seat) => seat.team === team) : seats;
}

/** Sit back onto the chair cushion. Seat yaw faces +Z, so the chair back is -Z. */
export function getPenaltyBoxSitPosition(seat: PenaltyBoxSeat): THREE.Vector3 {
  return new THREE.Vector3(seat.position.x, 0, seat.position.z - 0.24);
}


/** Penalty box footprint (outside the top straightaway, -Z). Active skaters must not skate into it. */
export const PENALTY_BOX_ZONE = { minX: -4.4, maxX: 4.4, maxZ: -8.8 } as const;

export function isInsidePenaltyBoxZone(x: number, z: number): boolean {
  return x >= PENALTY_BOX_ZONE.minX && x <= PENALTY_BOX_ZONE.maxX && z <= PENALTY_BOX_ZONE.maxZ;
}
