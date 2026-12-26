import * as THREE from 'three';
import {
  PENALTY_BOX_ZONE,
  TRACK_CONSTANTS,
  getPenaltyBoxSeats,
  getPenaltyBoxSitPosition,
  getTrackOutwardNormal,
  getTrackTangent,
  isInsidePenaltyBoxZone,
  signedTrackDelta,
  worldToTrackCoords,
  wrapS,
} from '../track/geometry';
import type {
  AssistId,
  FormationId,
  ParticleSystem,
  PenaltyType,
  SkaterIdentity,
  SkaterPose,
  SkaterRig,
  SkaterRole,
  SoundSystem,
  TeamSide,
  TrackCoords,
  TrickCooldowns,
} from '../types';

export interface SkaterEntity {
  id: string;
  team: TeamSide;
  identity: SkaterIdentity;
  rig: SkaterRig;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  yaw: number;
  grounded: boolean;
  isSprinting: boolean;
  isLead: boolean;
  inBox: boolean;
  boxTimer: number;
  boxSeatIndex: number;
  /** Original rostered role (identity.role may change after a star pass). */
  canonicalRole: SkaterRole;
  fouledOut: boolean;
  /** Penalty issued; skater must finish current action / skate to the box. */
  boxQueued: boolean;
  /** Sim time (s) at which the skater was seated and began serving. */
  boxServedStart: number;
  outOfPlayTimer: number;
  outOfPlayWarned: boolean;
  reverseTimer: number;
  reverseWarned: boolean;
  penaltiesCount: number;
  lastPenalty: PenaltyType | null;
  pose: SkaterPose;
  stumbleTimer: number;
  hitRecoveryTimer: number;
  evadeTimer: number;
  spinTimer: number;
  hitActiveTimer: number;
  callOffTimer: number;
  stamina: number;
  maxStamina: number;
  cooldowns: {
    juke: number;
    spin: number;
    jump: number;
    block: number;
  };
  coords: TrackCoords;
  unwrappedS: number;
  lastTrackedS: number;
  // Pass / apex / OOB tracking
  scoringTrip: number;
  passedIdsThisPass: Set<string>;
  jamPenaltiesCount: number;
  initialPassedIds: Set<string>;
  oobActive: boolean;
  oobExitS: number;
  oobAheadIds: Set<string>;
  oobBypassTimer: number;
  hadApexTakeoff: boolean;
  apexTakeoffS: number;
  apexTakeoffUnwrappedS: number;
  wentOverInfieldInAir: boolean;
  wasInBounds: boolean;
  prevYaw: number;
  // AI fields
  aiCooldown: number;
  aiLateralBias: number;
  whipBoostTimer: number;
}

export interface PlayerInputEvents {
  formation?: FormationId;
  assist?: AssistId;
  callOff?: boolean;
  starPass?: boolean;
  recenter?: boolean;
}

export interface HitEvent {
  attacker: SkaterEntity;
  target: SkaterEntity;
  isBackBlock: boolean;
  isHeavy: boolean;
  isOobBlock: boolean;
  isDirectionFoul?: boolean;
  contactPoint: THREE.Vector3;
}

export interface PlayerUpdateResult {
  events: PlayerInputEvents;
  hits: HitEvent[];
  justJumped: boolean;
  justLanded: boolean;
  landingHadApexTakeoff: boolean;
  justJuked: boolean;
  justSpun: boolean;
  trickLabel: string | null;
}

export const PACK_CRUISE_SPEED = 3.5;
export const CRUISE_SPEED = 7.6;
export const SPRINT_SPEED = 10.9;
export const GRAVITY = 23.0;
export const JUMP_SPEED = 7.4;
export const APEX_JUMP_SPEED = 8.45;
export const SKATER_RADIUS = 0.44;

export const COOLDOWN_JUKE = 1.35;
export const COOLDOWN_SPIN = 1.8;
export const COOLDOWN_JUMP = 0.55;
export const COOLDOWN_BLOCK = 0.95;
export const WHIP_BOOST_SECONDS = 0.9;
export const WHIP_BOOST_SPEED = 11.6;

const COYOTE_TIME = 0.12;
const JUMP_BUFFER_TIME = 0.12;

const ARENA_LIMIT_X = TRACK_CONSTANTS.FLOOR_HALF_X - 0.6;
const ARENA_LIMIT_Z = TRACK_CONSTANTS.FLOOR_HALF_Z - 0.6;

const PREVENT_DEFAULT_CODES = new Set([
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

function normalizeAngleDiff(a: number, b: number): number {
  let diff = a - b;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function applyWhipBoost(sk: SkaterEntity, dt: number): void {
  sk.whipBoostTimer = Math.max(0, (sk.whipBoostTimer ?? 0) - dt);
  if (sk.whipBoostTimer <= 0 || sk.stumbleTimer > 0 || sk.inBox || sk.fouledOut) return;
  const tan = getTrackTangent(sk.coords.s);
  const along = sk.velocity.x * tan.x + sk.velocity.z * tan.z;
  if (along >= WHIP_BOOST_SPEED) return;
  const add = WHIP_BOOST_SPEED - Math.max(0, along);
  sk.velocity.x += tan.x * add;
  sk.velocity.z += tan.z * add;
}

export function clampToArena(pos: THREE.Vector3, vel?: THREE.Vector3): void {
  if (pos.x < -ARENA_LIMIT_X) {
    pos.x = -ARENA_LIMIT_X;
    if (vel && vel.x < 0) vel.x *= -0.2;
  } else if (pos.x > ARENA_LIMIT_X) {
    pos.x = ARENA_LIMIT_X;
    if (vel && vel.x > 0) vel.x *= -0.2;
  }
  if (pos.z < -ARENA_LIMIT_Z) {
    pos.z = -ARENA_LIMIT_Z;
    if (vel && vel.z < 0) vel.z *= -0.2;
  } else if (pos.z > ARENA_LIMIT_Z) {
    pos.z = ARENA_LIMIT_Z;
    if (vel && vel.z > 0) vel.z *= -0.2;
  }
}

const passiveFoulCooldown = new WeakMap<SkaterEntity, number>();
const passiveTanTemp = new THREE.Vector3();

/**
 * Prevent active (non-boxed, non-fouled-out) skaters from entering the Penalty Box footprint.
 */
export function keepOutsidePenaltyBox(sk: SkaterEntity): void {
  if (sk.inBox || sk.fouledOut) return;
  if (!isInsidePenaltyBoxZone(sk.position.x, sk.position.z)) return;

  const distFront = PENALTY_BOX_ZONE.maxZ - sk.position.z;
  const distLeft = sk.position.x - PENALTY_BOX_ZONE.minX;
  const distRight = PENALTY_BOX_ZONE.maxX - sk.position.x;

  if (distFront <= distLeft && distFront <= distRight) {
    sk.position.z = PENALTY_BOX_ZONE.maxZ + SKATER_RADIUS;
    if (sk.velocity.z < 0) sk.velocity.z = 0;
  } else if (distLeft <= distRight) {
    sk.position.x = PENALTY_BOX_ZONE.minX - SKATER_RADIUS;
    if (sk.velocity.x > 0) sk.velocity.x = 0;
  } else {
    sk.position.x = PENALTY_BOX_ZONE.maxX + SKATER_RADIUS;
    if (sk.velocity.x < 0) sk.velocity.x = 0;
  }
}

function checkPassiveFoul(
  attacker: SkaterEntity,
  target: SkaterEntity,
  point: THREE.Vector3,
  onPassiveFoul: (
    attacker: SkaterEntity,
    target: SkaterEntity,
    kind: 'oob_block' | 'direction',
    point: THREE.Vector3,
  ) => void,
): void {
  const now = performance.now();
  const last = passiveFoulCooldown.get(attacker) ?? 0;
  if (now - last < 1200) return;

  if (attacker.stumbleTimer > 0 || attacker.hitRecoveryTimer > 0) return;

  const spd = Math.hypot(attacker.velocity.x, attacker.velocity.z);
  if (spd < 1.2) return;

  if (!attacker.coords.inBounds && attacker.coords.distOutside > 0.45 && spd > 2.4) {
    const dx = target.position.x - attacker.position.x;
    const dz = target.position.z - attacker.position.z;
    const dist = Math.max(0.01, Math.hypot(dx, dz));
    const towardDot = (dx * attacker.velocity.x + dz * attacker.velocity.z) / (dist * spd);
    if (towardDot > 0.45) {
      passiveFoulCooldown.set(attacker, now);
      onPassiveFoul(attacker, target, 'oob_block', point.clone());
      return;
    }
  }

  // Only flag passive clockwise contact when the skater has ALREADY been moving clockwise
  // (sustained via derbyEngine's reverseTimer) — prevents recoil / backward bracing false calls.
  if (attacker.reverseTimer < 0.8 || spd < 1.8) return;
  const tan = getTrackTangent(attacker.coords.s, passiveTanTemp);
  const tanDot = (attacker.velocity.x * tan.x + attacker.velocity.z * tan.z) / spd;
  if (tanDot < -0.65) {
    passiveFoulCooldown.set(attacker, now);
    onPassiveFoul(attacker, target, 'direction', point.clone());
  }
}

/**
 * Smooth skater-vs-skater separation & deflection without tunneling or sticky traps.
 */
export function resolveSkaterCollisions(
  skaters: SkaterEntity[],
  onGlancingContact?: (a: SkaterEntity, b: SkaterEntity, point: THREE.Vector3) => void,
  onPassiveFoul?: (
    attacker: SkaterEntity,
    target: SkaterEntity,
    kind: 'oob_block' | 'direction',
    point: THREE.Vector3,
  ) => void,
): void {
  const minDist = SKATER_RADIUS * 2;
  const minDistSq = minDist * minDist;
  const temp = new THREE.Vector3();

  for (let i = 0; i < skaters.length; i++) {
    const a = skaters[i];
    if (a.inBox || a.fouledOut) continue;

    for (let j = i + 1; j < skaters.length; j++) {
      const b = skaters[j];
      if (b.inBox || b.fouledOut) continue;

      // Allow jumping skaters to clear heads/shoulders cleanly!
      if (Math.abs(a.position.y - b.position.y) > 0.95) continue;

      const dx = b.position.x - a.position.x;
      const dz = b.position.z - a.position.z;
      const dSq = dx * dx + dz * dz;
      if (dSq >= minDistSq) continue;

      const dist = Math.sqrt(dSq);
      let nx = dist > 1e-4 ? dx / dist : 1;
      let nz = dist > 1e-4 ? dz / dist : 0;
      const overlap = minDist - dist;

      // Slip-past juke/spin windows reduce solid push resistance dramatically
      const aSlip = a.evadeTimer > 0 || a.spinTimer > 0;
      const bSlip = b.evadeTimer > 0 || b.spinTimer > 0;
      const pushScale = aSlip || bSlip ? 0.35 : 0.52;

      const aWeight = aSlip ? 0.25 : 0.5;
      const bWeight = bSlip ? 0.25 : 0.5;
      const wSum = aWeight + bWeight;

      a.position.x -= nx * overlap * (aWeight / wSum) * (pushScale * 1.9);
      a.position.z -= nz * overlap * (aWeight / wSum) * (pushScale * 1.9);
      b.position.x += nx * overlap * (bWeight / wSum) * (pushScale * 1.9);
      b.position.z += nz * overlap * (bWeight / wSum) * (pushScale * 1.9);

      const relVx = b.velocity.x - a.velocity.x;
      const relVz = b.velocity.z - a.velocity.z;
      const relNormal = relVx * nx + relVz * nz;

      if (relNormal < 0) {
        temp.set(
          (a.position.x + b.position.x) * 0.5,
          Math.max(a.position.y, b.position.y) + 0.95,
          (a.position.z + b.position.z) * 0.5,
        );

        // Passive OOB block / clockwise direction checks on meaningful opposing contact
        if (onPassiveFoul && a.team !== b.team && !aSlip && !bSlip && relNormal < -1.8) {
          checkPassiveFoul(a, b, temp, onPassiveFoul);
          checkPassiveFoul(b, a, temp, onPassiveFoul);
        }

        const restitution = aSlip || bSlip ? 0.08 : 0.24;
        const impulse = -(1 + restitution) * relNormal * 0.5;
        a.velocity.x -= nx * impulse * (aSlip ? 0.4 : 1);
        a.velocity.z -= nz * impulse * (aSlip ? 0.4 : 1);
        b.velocity.x += nx * impulse * (bSlip ? 0.4 : 1);
        b.velocity.z += nz * impulse * (bSlip ? 0.4 : 1);

        if (relNormal < -3.0 && !aSlip && !bSlip) {
          if (a.stumbleTimer <= 0) a.rig.recoil(-nx, -nz, 'bump');
          if (b.stumbleTimer <= 0) b.rig.recoil(nx, nz, 'bump');
          onGlancingContact?.(a, b, temp);
        }
      }

      clampToArena(a.position, a.velocity);
      clampToArena(b.position, b.velocity);
      keepOutsidePenaltyBox(a);
      keepOutsidePenaltyBox(b);
    }
  }
}

export class PlayerController {
  private readonly keys = new Set<string>();
  private readonly sound: SoundSystem;
  private readonly particles: ParticleSystem;

  private jumpBufferTimer = 0;
  private coyoteTimer = 0;
  private dustTimer = 0;

  private jukeQueued = false;
  private spinQueued = false;
  private hitQueued = false;
  private pendingEvents: PlayerInputEvents = {};

  private readonly tempVec = new THREE.Vector3();
  private readonly tempNormal = new THREE.Vector3();
  private readonly tempTrackTan = new THREE.Vector3();
  private readonly tempTrackOut = new THREE.Vector3();

  private readonly onKeyDown: (e: KeyboardEvent) => void;
  private readonly onKeyUp: (e: KeyboardEvent) => void;
  private readonly onBlur: () => void;

  constructor(sound: SoundSystem, particles: ParticleSystem) {
    this.sound = sound;
    this.particles = particles;

    this.onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target)) return;
      if (PREVENT_DEFAULT_CODES.has(e.code)) {
        e.preventDefault();
      }
      if (!e.repeat) {
        switch (e.code) {
          case 'Space':
            this.jumpBufferTimer = JUMP_BUFFER_TIME;
            break;
          case 'KeyV':
            if (!e.ctrlKey && !e.metaKey && !e.altKey) this.queueAction('juke');
            break;
          case 'KeyQ':
            this.spinQueued = true;
            break;
          case 'KeyE':
            this.hitQueued = true;
            break;
          case 'Digit1':
            this.pendingEvents.formation = 'wall';
            break;
          case 'Digit2':
            this.pendingEvents.formation = 'tripod';
            break;
          case 'Digit3':
            this.pendingEvents.formation = 'bridge';
            break;
          case 'Digit4':
            this.pendingEvents.formation = 'sweep';
            break;
          case 'Digit5':
          case 'Numpad5':
            this.pendingEvents.assist = 'whip';
            break;
          case 'Digit6':
          case 'Numpad6':
            this.pendingEvents.assist = 'clear';
            break;
          case 'Digit7':
          case 'Numpad7':
            this.pendingEvents.assist = 'goat';
            break;
          case 'KeyC':
            this.pendingEvents.callOff = true;
            break;
          case 'KeyF':
            this.pendingEvents.starPass = true;
            break;
          case 'KeyR':
            this.pendingEvents.recenter = true;
            break;
        }
      }
      this.keys.add(e.code);
    };

    this.onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    };

    this.onBlur = () => {
      this.keys.clear();
      this.jumpBufferTimer = 0;
      this.jukeQueued = false;
      this.spinQueued = false;
      this.hitQueued = false;
    };

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  clearInputs(): void {
    this.keys.clear();
    this.jumpBufferTimer = 0;
    this.jukeQueued = false;
    this.spinQueued = false;
    this.hitQueued = false;
    this.pendingEvents = {};
  }

  queueAction(action: 'jump' | 'juke' | 'spin' | 'hit' | 'calloff' | 'starpass' | 'recenter'): void {
    switch (action) {
      case 'jump':
        this.jumpBufferTimer = JUMP_BUFFER_TIME;
        break;
      case 'juke':
        this.jukeQueued = true;
        break;
      case 'spin':
        this.spinQueued = true;
        break;
      case 'hit':
        this.hitQueued = true;
        break;
      case 'calloff':
        this.pendingEvents.callOff = true;
        break;
      case 'starpass':
        this.pendingEvents.starPass = true;
        break;
      case 'recenter':
        this.pendingEvents.recenter = true;
        break;
    }
  }

  /** Programmatic movement override helpful for automated smoke testing if needed. */
  setVirtualMove(forward: boolean, back: boolean, left: boolean, right: boolean, sprint = false): void {
    if (forward) this.keys.add('KeyW');
    else this.keys.delete('KeyW');
    if (back) this.keys.add('KeyS');
    else this.keys.delete('KeyS');
    if (left) this.keys.add('KeyA');
    else this.keys.delete('KeyA');
    if (right) this.keys.add('KeyD');
    else this.keys.delete('KeyD');
    if (sprint) this.keys.add('ShiftLeft');
    else this.keys.delete('ShiftLeft');
  }

  consumeEvents(): PlayerInputEvents {
    const out = this.pendingEvents;
    this.pendingEvents = {};
    return out;
  }

  getCooldowns(user: SkaterEntity, callOffReady: boolean, starPassReady: boolean): TrickCooldowns {
    return {
      juke: user.cooldowns.juke,
      jukeMax: COOLDOWN_JUKE,
      spin: user.cooldowns.spin,
      spinMax: COOLDOWN_SPIN,
      jump: user.cooldowns.jump,
      jumpMax: COOLDOWN_JUMP,
      block: user.cooldowns.block,
      blockMax: COOLDOWN_BLOCK,
      callOffReady,
      starPassReady,
    };
  }

  update(
    dt: number,
    user: SkaterEntity,
    allSkaters: SkaterEntity[],
    cameraYaw: number,
    allowMovement: boolean,
    manualOrbitActive = false,
    packS?: number,
  ): PlayerUpdateResult {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    const events = this.consumeEvents();
    const hits: HitEvent[] = [];
    let justJumped = false;
    let justLanded = false;
    let landingHadApexTakeoff = false;
    let justJuked = false;
    let justSpun = false;
    let trickLabel: string | null = null;

    // Tick cooldowns & timers
    user.cooldowns.juke = Math.max(0, user.cooldowns.juke - safeDt);
    user.cooldowns.spin = Math.max(0, user.cooldowns.spin - safeDt);
    user.cooldowns.jump = Math.max(0, user.cooldowns.jump - safeDt);
    user.cooldowns.block = Math.max(0, user.cooldowns.block - safeDt);
    user.evadeTimer = Math.max(0, user.evadeTimer - safeDt);
    user.spinTimer = Math.max(0, user.spinTimer - safeDt);
    user.hitActiveTimer = Math.max(0, user.hitActiveTimer - safeDt);
    user.stumbleTimer = Math.max(0, user.stumbleTimer - safeDt);
    user.callOffTimer = Math.max(0, user.callOffTimer - safeDt);
    user.hitRecoveryTimer = Math.max(0, user.hitRecoveryTimer - safeDt);
    user.whipBoostTimer = Math.max(0, (user.whipBoostTimer ?? 0) - safeDt);
    this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - safeDt);

    // If in Penalty Box, auto-skate briskly to assigned chair and sit facing the track
    if (user.inBox) {
      user.isSprinting = false;
      user.stamina = Math.min(user.maxStamina, user.stamina + 28 * safeDt);
      this.jukeQueued = false;
      this.spinQueued = false;
      this.hitQueued = false;
      this.jumpBufferTimer = 0;

      // Settle smoothly to hardwood floor if penalized mid-air
      user.position.y = Math.max(0, user.position.y - 14 * safeDt);
      if (user.position.y <= 0.01) {
        user.position.y = 0;
        user.grounded = true;
      }
      user.velocity.y = 0;

      const seats = getPenaltyBoxSeats(user.team);
      const seat = seats[Math.max(0, Math.min(seats.length - 1, user.boxSeatIndex))];
      const dx = seat.position.x - user.position.x;
      const dz = seat.position.z - user.position.z;
      const dist = Math.hypot(dx, dz);

      if (dist > 0.35) {
        const targetSpeed = Math.min(11.5, Math.max(4.5, dist * 4.5));
        const desiredVx = (dx / dist) * targetSpeed;
        const desiredVz = (dz / dist) * targetSpeed;
        const blend = 1 - Math.exp(-12 * safeDt);
        user.velocity.x += (desiredVx - user.velocity.x) * blend;
        user.velocity.z += (desiredVz - user.velocity.z) * blend;
        user.position.x += user.velocity.x * safeDt;
        user.position.z += user.velocity.z * safeDt;
        clampToArena(user.position, user.velocity);

        const targetYaw = Math.atan2(dx, dz);
        user.yaw += normalizeAngleDiff(targetYaw, user.yaw) * (1 - Math.exp(-10 * safeDt));

        const speed = Math.hypot(user.velocity.x, user.velocity.z);
        user.pose = dist > 2.2 ? 'sprint' : 'skate';
        user.rig.setWheelSpeed(speed);
        user.rig.updateAnimation(user.pose, safeDt, Math.min(1.4, speed / CRUISE_SPEED));
      } else {
        user.position.lerp(getPenaltyBoxSitPosition(seat), 1 - Math.exp(-10 * safeDt));
        user.position.y = 0;
        user.velocity.set(0, 0, 0);
        user.yaw += normalizeAngleDiff(seat.yaw, user.yaw) * (1 - Math.exp(-10 * safeDt));
        user.pose = 'box';
        user.rig.setWheelSpeed(0);
        user.rig.updateAnimation('box', safeDt, 1);
      }

      user.rig.group.position.copy(user.position);
      user.rig.group.rotation.set(0, user.yaw, 0);
      return {
        events,
        hits,
        justJumped,
        justLanded,
        landingHadApexTakeoff,
        justJuked,
        justSpun,
        trickLabel,
      };
    }

    if (!allowMovement) {
      user.velocity.x *= Math.exp(-10 * safeDt);
      user.velocity.z *= Math.exp(-10 * safeDt);
      user.isSprinting = false;
      user.pose = user.callOffTimer > 0 ? 'calloff' : 'idle';
      this.jukeQueued = false;
      this.spinQueued = false;
      this.hitQueued = false;
      user.rig.setWheelSpeed(0);
      user.rig.updateAnimation(user.pose, safeDt, 0.2);
      user.rig.group.position.copy(user.position);
      user.rig.group.rotation.set(0, user.yaw, 0);
      return {
        events,
        hits,
        justJumped,
        justLanded,
        landingHadApexTakeoff,
        justJuked,
        justSpun,
        trickLabel,
      };
    }

    // Input vector
    let inputFwd = 0;
    let inputRight = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) inputFwd += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) inputFwd -= 1;
    if (this.keys.has('KeyD')) inputRight += 1;
    if (this.keys.has('KeyA')) inputRight -= 1;
    const hasInput = inputFwd !== 0 || inputRight !== 0;

    // Track-aligned steering when auto-following (W = CCW forward, S = brake/CW back, A = inside apex, D = outside).
    // Stays in the track frame while braking/reversing so steering never snaps frames mid-stride.
    // Falls back to camera-relative steering only while manually orbiting.
    const steerCoords = worldToTrackCoords(user.position.x, user.position.z);
    const defending = user.identity.role !== 'jammer';
    const useTrackFrame = !manualOrbitActive;
    let fwdX: number;
    let fwdZ: number;
    let rightX: number;
    let rightZ: number;

    if (useTrackFrame) {
      // Compensate for steering lag without carving across the inside line on every turn.
      const lookS = wrapS(steerCoords.s + (defending ? 0.2 : 0.36));
      const tan = getTrackTangent(lookS, this.tempTrackTan);
      const out = getTrackOutwardNormal(lookS, this.tempTrackOut);
      fwdX = tan.x;
      fwdZ = tan.z;
      // Verified CCW right-handed frame: tangent × up = +outwardNormal (right = outside, left = apex)
      rightX = out.x;
      rightZ = out.z;
    } else {
      fwdX = Math.sin(cameraYaw);
      fwdZ = Math.cos(cameraYaw);
      // right = forward × up = (-cos, 0, sin)
      rightX = -Math.cos(cameraYaw);
      rightZ = Math.sin(cameraYaw);
    }

    let moveX = fwdX * inputFwd + rightX * inputRight;
    let moveZ = fwdZ * inputFwd + rightZ * inputRight;
    const moveLen = Math.hypot(moveX, moveZ);
    if (moveLen > 1e-4) {
      moveX /= moveLen;
      moveZ /= moveLen;
    }

    // Sprint & stamina
    const shiftHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const canSprint = hasInput && user.stamina > (user.isSprinting ? 2 : 10) && user.stumbleTimer <= 0;
    user.isSprinting = shiftHeld && canSprint;

    if (user.isSprinting) {
      user.stamina = Math.max(0, user.stamina - 22 * safeDt);
    } else {
      user.stamina = Math.min(user.maxStamina, user.stamina + 24 * safeDt);
    }

    // Base target skating speed
    const speedCap = user.isSprinting ? SPRINT_SPEED : CRUISE_SPEED;
    let targetVx = moveX * speedCap;
    let targetVz = moveZ * speedCap;
    if (defending) {
      // Skate relative to the moving pack. W advances to the front, S drops back,
      // and A/D change lanes without losing forward momentum. Shift helps catch up.
      const tan = getTrackTangent(steerCoords.s, this.tempTrackTan);
      const out = getTrackOutwardNormal(steerCoords.s, this.tempTrackOut);
      const forward = useTrackFrame ? inputFwd : moveX * tan.x + moveZ * tan.z;
      const side = useTrackFrame ? inputRight : moveX * out.x + moveZ * out.z;
      const gap = packS === undefined ? 0 : signedTrackDelta(packS, steerCoords.s);
      const offset = forward * (user.isSprinting ? 2.6 : 1.8);
      const pace = THREE.MathUtils.clamp(PACK_CRUISE_SPEED + (offset - gap) * 1.6, 0, user.isSprinting ? 7 : 5.5);
      const along = pace * (steerCoords.isTurn ? 1 + steerCoords.lateral / TRACK_CONSTANTS.R_REF : 1);
      const edge = steerCoords.width / 2 - SKATER_RADIUS;
      const lane = THREE.MathUtils.clamp(steerCoords.lateral + side, -edge, edge);
      const across = THREE.MathUtils.clamp((lane - steerCoords.lateral) * 3.8, -4, 4);
      targetVx = tan.x * along + out.x * across;
      targetVz = tan.z * along + out.z * across;
    } else if (useTrackFrame && inputFwd > 0 && !inputRight) {
      // Recover from a shove when skating straight; explicit lane input still wins.
      const edge = steerCoords.width / 2 - SKATER_RADIUS;
      const lane = THREE.MathUtils.clamp(steerCoords.lateral, -edge, edge);
      const correction = THREE.MathUtils.clamp((lane - steerCoords.lateral) * 5, -5, 5);
      targetVx += rightX * correction;
      targetVz += rightZ * correction;
    }

    // Quad-skate physics: rolling coast when hands-off, crisp plow stop when braking with S, smooth carving grip otherwise
    if (user.stumbleTimer <= 0 && user.evadeTimer <= 0.14) {
      const curSpd = Math.hypot(user.velocity.x, user.velocity.z);
      const brakingAgainstForward =
        !defending && user.grounded &&
        inputFwd < 0 &&
        curSpd > 0.8 &&
        user.velocity.x * fwdX + user.velocity.z * fwdZ > 0.4;

      if (brakingAgainstForward) {
        const stopBlend = 1 - Math.exp(-12.5 * safeDt);
        user.velocity.x += (0 - user.velocity.x) * stopBlend;
        user.velocity.z += (0 - user.velocity.z) * stopBlend;
        this.dustTimer -= safeDt;
        if (this.dustTimer <= 0) {
          this.dustTimer = 0.12;
          this.particles.emitSkateDust(user.position, user.velocity, 0.7);
        }
      } else {
        const accel = user.grounded ? (hasInput || defending ? 16.0 : 3.2) : 3.2;
        const blend = 1 - Math.exp(-accel * safeDt);
        user.velocity.x += (targetVx - user.velocity.x) * blend;
        user.velocity.z += (targetVz - user.velocity.z) * blend;

        // Gentle centripetal alignment in turns while carving forward so Shift sprints hold the rail cleanly
        if (!defending && user.grounded && steerCoords.isTurn && inputFwd > 0 && useTrackFrame) {
          const postCurSpd = Math.hypot(user.velocity.x, user.velocity.z);
          if (postCurSpd > 1.5) {
            const curDirX = user.velocity.x / postCurSpd;
            const curDirZ = user.velocity.z / postCurSpd;
            const alignBlend = 1 - Math.exp(-9.0 * safeDt);
            const alignedX = curDirX + (moveX - curDirX) * alignBlend;
            const alignedZ = curDirZ + (moveZ - curDirZ) * alignBlend;
            const aLen = Math.hypot(alignedX, alignedZ);
            if (aLen > 1e-4) {
              user.velocity.x = (alignedX / aLen) * postCurSpd;
              user.velocity.z = (alignedZ / aLen) * postCurSpd;
            }
          }
        }
      }
    } else {
      user.velocity.x *= Math.exp(-2.8 * safeDt);
      user.velocity.z *= Math.exp(-2.8 * safeDt);
    }

    // Turn smoothly toward movement direction + compute realistic turn banking lean
    const prevYaw = user.yaw;
    const horizSpeed = Math.hypot(user.velocity.x, user.velocity.z);
    if (!defending && hasInput && user.spinTimer <= 0) {
      const desiredYaw = Math.atan2(moveX, moveZ);
      user.yaw += normalizeAngleDiff(desiredYaw, user.yaw) * (1 - Math.exp(-12.5 * safeDt));
    } else if (horizSpeed > 0.6 && user.spinTimer <= 0) {
      const velYaw = Math.atan2(user.velocity.x, user.velocity.z);
      user.yaw += normalizeAngleDiff(velYaw, user.yaw) * (1 - Math.exp(-7.5 * safeDt));
    }
    const yawDelta = normalizeAngleDiff(user.yaw, prevYaw);
    user.prevYaw = prevYaw;
    const rawTurnLean = safeDt > 1e-4 ? (-yawDelta / safeDt) * 0.12 : 0;
    const carveBias = steerCoords.isTurn && user.grounded && horizSpeed > 2.2 ? -0.09 : 0;
    const clampedLean = user.grounded && user.spinTimer <= 0
      ? Math.max(-0.26, Math.min(0.26, rawTurnLean + carveBias))
      : 0;
    user.rig.setTurnLean?.(clampedLean);

    // Coyote time
    if (user.grounded) {
      this.coyoteTimer = COYOTE_TIME;
    } else {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - safeDt);
    }

    // V or right-click: Slice Juke / Dodge
    if (this.jukeQueued) {
      this.jukeQueued = false;
      if (user.cooldowns.juke <= 0 && user.stumbleTimer <= 0 && user.stamina >= 12) {
        user.cooldowns.juke = COOLDOWN_JUKE;
        user.evadeTimer = 0.36;
        user.stamina = Math.max(0, user.stamina - 12);
        // Lateral direction from strafe input, or quick inside/outside cut
        const strafeDir = inputRight !== 0 ? inputRight : (Math.random() < 0.5 ? -1 : 1);
        const lx = rightX * strafeDir;
        const lz = rightZ * strafeDir;
        user.velocity.x = user.velocity.x * 0.6 + lx * 7.8 + fwdX * 2.2;
        user.velocity.z = user.velocity.z * 0.6 + lz * 7.8 + fwdZ * 2.2;
        this.sound.play('juke');
        this.particles.emitBurst(
          this.tempVec.set(user.position.x, user.position.y + 0.15, user.position.z),
          '#fbbf24',
          10,
          3.4,
          0.9,
          0.11,
          0.35,
        );
        justJuked = true;
        trickLabel = 'SLICE JUKE!';
      }
    }

    // Q: Spin / Mohawk Turn
    if (this.spinQueued) {
      this.spinQueued = false;
      if (user.cooldowns.spin <= 0 && user.stumbleTimer <= 0 && user.stamina >= 14) {
        user.cooldowns.spin = COOLDOWN_SPIN;
        user.spinTimer = 0.44;
        user.evadeTimer = Math.max(user.evadeTimer, 0.32);
        user.stamina = Math.max(0, user.stamina - 14);
        // Burst forward while spinning cleanly past blockers
        const dirX = hasInput ? moveX : Math.sin(user.yaw);
        const dirZ = hasInput ? moveZ : Math.cos(user.yaw);
        user.velocity.x = dirX * Math.max(horizSpeed, 8.8);
        user.velocity.z = dirZ * Math.max(horizSpeed, 8.8);
        this.sound.play('spin');
        this.particles.emitBurst(
          this.tempVec.set(user.position.x, user.position.y + 0.7, user.position.z),
          '#fda4af',
          14,
          3.8,
          1.2,
          0.12,
          0.38,
        );
        justSpun = true;
        trickLabel = 'MOHAWK SPIN!';
      }
    }

    // E: Hip / Shoulder Check Hit
    if (this.hitQueued) {
      this.hitQueued = false;
      if (user.cooldowns.block <= 0 && user.stumbleTimer <= 0 && user.stamina >= 10) {
        user.cooldowns.block = COOLDOWN_BLOCK;
        user.hitActiveTimer = 0.3;
        user.stamina = Math.max(0, user.stamina - 10);
        const lungeDirX = hasInput ? moveX : Math.sin(user.yaw);
        const lungeDirZ = hasInput ? moveZ : Math.cos(user.yaw);
        user.velocity.x += lungeDirX * (user.isSprinting ? 4.4 : 3.2);
        user.velocity.z += lungeDirZ * (user.isSprinting ? 4.4 : 3.2);

        let hitAny = false;
        const reach = 2.05;
        const userTan = getTrackTangent(user.coords.s, this.tempTrackTan);
        const userSpeedPostLunge = Math.hypot(user.velocity.x, user.velocity.z);
        const isClockwiseLunge =
          user.reverseTimer >= 0.8 &&
          user.stumbleTimer <= 0 &&
          ((userSpeedPostLunge > 1.8 &&
            (user.velocity.x * userTan.x + user.velocity.z * userTan.z) / userSpeedPostLunge < -0.65) ||
            lungeDirX * userTan.x + lungeDirZ * userTan.z < -0.75);

        for (const other of allSkaters) {
          if (other.id === user.id || other.team === user.team || other.inBox || other.fouledOut) continue;
          const dx = other.position.x - user.position.x;
          const dz = other.position.z - user.position.z;
          const dist = Math.hypot(dx, dz);
          if (dist > reach || Math.abs(other.position.y - user.position.y) > 1.0) continue;

          const nx = dist > 1e-4 ? dx / dist : lungeDirX;
          const nz = dist > 1e-4 ? dz / dist : lungeDirZ;
          const alignment = nx * lungeDirX + nz * lungeDirZ;
          if (alignment < 0.05 && dist > 1.05) continue;

          // Check WFTDA legality: hitting straight into an opponent's back = Back Block!
          const otherFwdX = Math.sin(other.yaw);
          const otherFwdZ = Math.cos(other.yaw);
          const approachDot = nx * otherFwdX + nz * otherFwdZ;
          const isBackBlock = approachDot > 0.76 && dist > 0.3;
          const isOobBlock = !user.coords.inBounds && user.coords.distOutside > 0.35;
          const isDirectionFoul = isClockwiseLunge;
          const isHeavy = user.isSprinting || horizSpeed > 6.5;

          const power = isHeavy ? 9.4 : 6.4;
          other.velocity.x += nx * power;
          other.velocity.z += nz * power;
          other.stumbleTimer = Math.max(other.stumbleTimer, isHeavy ? 0.65 : 0.42);
          other.hitRecoveryTimer = 0.28;
          other.rig.recoil(nx, nz, isHeavy ? 'heavy' : 'light');

          const contact = new THREE.Vector3(
            (user.position.x + other.position.x) * 0.5,
            user.position.y + 1.0,
            (user.position.z + other.position.z) * 0.5,
          );
          this.tempNormal.set(nx, 0.2, nz).normalize();
          this.particles.emitImpactSparks(contact, this.tempNormal, isHeavy ? 1.2 : 0.75);
          hits.push({
            attacker: user,
            target: other,
            isBackBlock,
            isHeavy,
            isOobBlock,
            isDirectionFoul,
            contactPoint: contact,
          });
          hitAny = true;
          break; // Clean crisp single-target check per lunge
        }

        if (hitAny) {
          this.sound.play(user.isSprinting ? 'hit_heavy' : 'hit_light');
          trickLabel = user.isSprinting ? 'BIG HIP CHECK!' : 'SHOULDER CHECK!';
        } else {
          this.sound.play('hit_light', 0.45);
        }
      }
    }

    // SPACE: Jump / Apex Jump
    if (this.jumpBufferTimer > 0 && this.coyoteTimer > 0 && user.cooldowns.jump <= 0) {
      this.jumpBufferTimer = 0;
      this.coyoteTimer = 0;
      user.cooldowns.jump = COOLDOWN_JUMP;
      user.grounded = false;

      const curCoords = worldToTrackCoords(user.position.x, user.position.z);
      const isApexTakeoff = curCoords.isApexZone && curCoords.inBounds && curCoords.lateral < 0.35;
      user.velocity.y = isApexTakeoff ? APEX_JUMP_SPEED : JUMP_SPEED;
      user.hadApexTakeoff = isApexTakeoff;
      user.apexTakeoffS = curCoords.s;
      user.apexTakeoffUnwrappedS = user.unwrappedS;
      user.wentOverInfieldInAir = false;

      if (isApexTakeoff) {
        const boost = user.isSprinting ? 2.6 : 1.7;
        const jDirX = hasInput ? moveX : Math.sin(user.yaw);
        const jDirZ = hasInput ? moveZ : Math.cos(user.yaw);
        user.velocity.x += jDirX * boost;
        user.velocity.z += jDirZ * boost;
        trickLabel = 'APEX LAUNCH!';
      } else if (user.isSprinting) {
        user.velocity.x *= 1.09;
        user.velocity.z *= 1.09;
      }

      this.sound.play('jump');
      this.particles.emitSkateDust(user.position, user.velocity, isApexTakeoff ? 1.3 : 0.7);
      justJumped = true;
    }

    if (user.whipBoostTimer > 0) {
      applyWhipBoost(user, 0);
    }

    // Integrate position
    user.position.x += user.velocity.x * safeDt;
    user.position.z += user.velocity.z * safeDt;
    clampToArena(user.position, user.velocity);
    keepOutsidePenaltyBox(user);

    // Vertical physics
    if (!user.grounded) {
      user.velocity.y -= GRAVITY * safeDt;
      user.position.y += user.velocity.y * safeDt;

      // Track if jumper flew over the infield inside the apex corner
      const midCoords = worldToTrackCoords(user.position.x, user.position.z);
      if (user.hadApexTakeoff && !midCoords.inBounds && midCoords.lateral < 0) {
        user.wentOverInfieldInAir = true;
      }

      if (user.position.y <= 0) {
        user.position.y = 0;
        user.velocity.y = 0;
        user.grounded = true;
        justLanded = true;
        landingHadApexTakeoff = user.hadApexTakeoff;
        this.sound.play('land');
        this.particles.emitSkateDust(user.position, user.velocity, 0.9);
      }
    }

    // Wheel dust trail when carving hard / sprinting
    const postSpeed = Math.hypot(user.velocity.x, user.velocity.z);
    if (user.grounded && postSpeed > 6.2) {
      this.dustTimer -= safeDt;
      if (this.dustTimer <= 0) {
        this.dustTimer = user.isSprinting ? 0.14 : 0.28;
        this.particles.emitSkateDust(user.position, user.velocity, user.isSprinting ? 0.85 : 0.4);
      }
    }

    // Determine pose
    let pose: SkaterPose = 'idle';
    if (user.callOffTimer > 0) {
      pose = 'calloff';
    } else if (!user.grounded) {
      pose = 'jump';
    } else if (user.stumbleTimer > 0) {
      pose = 'stumble';
    } else if (user.spinTimer > 0) {
      pose = 'spin';
    } else if (user.hitActiveTimer > 0) {
      pose = 'hit';
    } else if (user.evadeTimer > 0.08) {
      pose = 'juke';
    } else if (postSpeed > 8.2 || user.isSprinting) {
      pose = 'sprint';
    } else if (postSpeed > 0.55) {
      pose = 'skate';
    } else {
      pose = 'idle';
    }
    user.pose = pose;

    // Spin visual rotation when performing Mohawk spin
    const visualYaw =
      user.spinTimer > 0
        ? user.yaw + (1 - user.spinTimer / 0.44) * Math.PI * 2
        : user.yaw;

    user.rig.setWheelSpeed(postSpeed);
    user.rig.updateAnimation(pose, safeDt, Math.min(1.5, postSpeed / CRUISE_SPEED));
    user.rig.group.position.copy(user.position);
    user.rig.group.rotation.set(0, visualYaw, 0);

    return {
      events,
      hits,
      justJumped,
      justLanded,
      landingHadApexTakeoff,
      justJuked,
      justSpun,
      trickLabel,
    };
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.keys.clear();
  }
}
