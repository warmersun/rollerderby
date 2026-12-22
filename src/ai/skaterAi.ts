import * as THREE from 'three';
import {
  APEX_JUMP_SPEED,
  GRAVITY,
  clampToArena,
  type SkaterEntity,
} from '../entities/playerController';
import {
  getPenaltyBoxSeats,
  getTrackOutwardNormal,
  getTrackTangent,
  signedTrackDelta,
  trackToWorld,
  worldToTrackCoords,
  wrapS,
} from '../track/geometry';
import type {
  CoachShoutout,
  ControlMode,
  FormationId,
  JevAgentStatus,
  JevTelemetrySnapshot,
  ParticleSystem,
  PenaltyType,
  RefereeRig,
  RefereeSignal,
  SoundSystem,
} from '../types';
import {
  queryAwayJammerJev,
  queryCoachJev,
  queryHomeDefenseJev,
  queryJammerJev,
  queryRefereeJev,
  type AwayJammerDecision,
  type AwayJammerJevState,
  type CoachJevState,
  type HomeDefenseJevState,
  type RefWatchFocusOption,
  type RefereeIncidentDetails,
  type RefereeJevResult,
  type RefereeJevState,
} from './jevBrains';

const COACH_STORAGE_KEY = 'rollerderby_coach_mode';

export interface AiHitEvent {
  attacker: SkaterEntity;
  target: SkaterEntity;
  approachDotIntoBack: number;
  isBackBlock: boolean;
  isOobBlock: boolean;
  isHeavy: boolean;
  contactPoint: THREE.Vector3;
}

export interface AiUpdateResult {
  hits: AiHitEvent[];
  awayCallOffRequested: boolean;
  homeCallOffRequested: boolean;
  jevHomeFormation?: FormationId;
  packCallout: string | null;
}

export interface RefAgent {
  rig: RefereeRig;
  kind: 'inside_pack' | 'jam_ref';
  position: THREE.Vector3;
  yaw: number;
  s: number;
  signal: RefereeSignal;
  signalTimer: number;
}

export interface RefereeContextSnapshot {
  packValid: boolean;
  packS: number;
  packFrontS: number;
  packRearS: number;
  jamClock: number;
  leadTeam: 'home' | 'away' | null;
  skaters: SkaterEntity[];
}

function normalizeAngleDiff(a: number, b: number): number {
  let diff = a - b;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function createInitialStatus(idleLabel: string): JevAgentStatus {
  return {
    status: 'idle',
    label: idleLabel,
    latencyMs: null,
    calls: 0,
    lastError: null,
  };
}

/**
 * Intelligent WFTDA pack/blocker/jammer AI + 2 zebra referees,
 * with TypeSafe Jev controlling both the Away Jammer and the Referee.
 */
export class SkaterAiController {
  private readonly sound: SoundSystem;
  private readonly particles: ParticleSystem;
  private readonly homeSeats = getPenaltyBoxSeats('home');
  private readonly awaySeats = getPenaltyBoxSeats('away');

  private awayFormationTimer = 0;
  private awayFormation: FormationId = 'wall';
  private readonly tempTarget = new THREE.Vector3();
  private readonly tempTangent = new THREE.Vector3();
  private readonly tempOutNormal = new THREE.Vector3();
  private readonly tempNormal = new THREE.Vector3();

  // TypeSafe Jev Away Jammer state
  private jammerStatus: JevAgentStatus = createInitialStatus('Standing by');
  private jammerDecision: AwayJammerDecision | null = null;
  private jammerPollTimer = 0.25;
  private jammerInFlight = false;
  private jammerAbort: AbortController | null = null;
  private pendingAwayCallOff = false;

  // TypeSafe Jev Referee state
  private refereeStatus: JevAgentStatus = createInitialStatus('Watching line');
  private refWatchFocus: RefWatchFocusOption = 'home_jammer';
  private refPollTimer = 0.9;
  private refInFlight = false;
  private refAbort: AbortController | null = null;
  private pendingPackCallout: string | null = null;
  private packCalloutCooldown = 0;

  // TypeSafe Jev Bench Coach state (persisted, default OFF)
  private coachEnabled = false;
  private coachStatus: JevAgentStatus = createInitialStatus('Off');
  private coachShoutout: CoachShoutout | null = null;
  private coachTimer = 0.25;
  private coachInFlight = false;
  private coachAbort: AbortController | null = null;
  private coachShoutSeq = 0;
  private lastSpeechTime = 0;
  private lastShoutText = '';
  private prevHomeIsLead = false;

  // TypeSafe Jev Home Auto state (Home Defense in 'offense' mode, Home Jammer in 'defense' mode)
  private homeAutoStatus: JevAgentStatus = createInitialStatus('Manual');
  private homeAutoPollTimer = 0.35;
  private homeAutoInFlight = false;
  private homeAutoAbort: AbortController | null = null;
  private homeJammerDecision: AwayJammerDecision | null = null;
  private pendingHomeCallOff = false;
  private pendingJevHomeFormation: FormationId | undefined = undefined;

  private disposed = false;

  constructor(sound: SoundSystem, particles: ParticleSystem) {
    this.sound = sound;
    this.particles = particles;
    try {
      this.coachEnabled = localStorage.getItem(COACH_STORAGE_KEY) === 'true';
    } catch {
      this.coachEnabled = false;
    }
    this.coachStatus = createInitialStatus(this.coachEnabled ? 'Ready' : 'Off');
  }

  getAwayFormation(): FormationId {
    return this.awayFormation;
  }

  isCoachEnabled(): boolean {
    return this.coachEnabled;
  }

  setCoachEnabled(enabled: boolean): boolean {
    this.coachEnabled = Boolean(enabled);
    try {
      localStorage.setItem(COACH_STORAGE_KEY, this.coachEnabled ? 'true' : 'false');
    } catch {
      // ignore restricted storage
    }

    if (!this.coachEnabled) {
      this.coachAbort?.abort();
      this.coachAbort = null;
      this.coachInFlight = false;
      this.coachShoutout = null;
      this.lastShoutText = '';
      this.coachStatus = {
        status: 'idle',
        label: 'Off',
        latencyMs: null,
        calls: this.coachStatus.calls,
        lastError: null,
      };
      this.cancelCoachSpeech();
    } else {
      this.coachTimer = 0.15;
      if (this.coachStatus.status === 'idle') {
        this.coachStatus = { ...this.coachStatus, label: 'Ready', lastError: null };
      }
    }
    return this.coachEnabled;
  }

  getCoachShoutout(): CoachShoutout | null {
    return this.coachEnabled ? this.coachShoutout : null;
  }

  cancelCoachSpeech(): void {
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // ignore headless/unsupported browser errors
    }
  }

  getJevStatus(): JevTelemetrySnapshot {
    return {
      jammer: { ...this.jammerStatus },
      referee: { ...this.refereeStatus },
      coach: { ...this.coachStatus },
      homeAuto: { ...this.homeAutoStatus },
    };
  }

  resetHomeAuto(mode: ControlMode): void {
    this.homeAutoAbort?.abort();
    this.homeAutoAbort = null;
    this.homeAutoInFlight = false;
    this.homeJammerDecision = null;
    this.homeAutoPollTimer = 0.3;
    this.pendingHomeCallOff = false;
    this.pendingJevHomeFormation = undefined;
    this.homeAutoStatus = createInitialStatus(
      mode === 'offense' ? 'Standing by' : mode === 'defense' ? 'Standing by' : 'Manual',
    );
  }

  resetJev(): void {
    this.jammerAbort?.abort();
    this.jammerAbort = null;
    this.jammerInFlight = false;
    this.jammerDecision = null;
    this.jammerPollTimer = 0.25;
    this.pendingAwayCallOff = false;
    this.jammerStatus = createInitialStatus('Standing by');

    this.refAbort?.abort();
    this.refAbort = null;
    this.refInFlight = false;
    this.refWatchFocus = 'home_jammer';
    this.refPollTimer = 0.9;
    this.pendingPackCallout = null;
    this.packCalloutCooldown = 0;
    this.refereeStatus = createInitialStatus('Watching line');

    this.coachAbort?.abort();
    this.coachAbort = null;
    this.coachInFlight = false;
    this.coachShoutout = null;
    this.coachTimer = 0.25;
    this.lastShoutText = '';
    this.prevHomeIsLead = false;
    this.coachStatus = createInitialStatus(this.coachEnabled ? 'Ready' : 'Off');
    this.cancelCoachSpeech();

    this.homeAutoAbort?.abort();
    this.homeAutoAbort = null;
    this.homeAutoInFlight = false;
    this.homeJammerDecision = null;
    this.homeAutoPollTimer = 0.3;
    this.pendingHomeCallOff = false;
    this.pendingJevHomeFormation = undefined;
    this.homeAutoStatus = {
      ...this.homeAutoStatus,
      status: 'idle',
      label: this.homeAutoStatus.label === 'Manual' ? 'Manual' : 'Standing by',
      lastError: null,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.jammerAbort?.abort();
    this.refAbort?.abort();
    this.coachAbort?.abort();
    this.homeAutoAbort?.abort();
    this.cancelCoachSpeech();
  }

  /**
   * Event-triggered async Referee Jev incident review.
   * Fires while physical knockback plays out immediately; verdict arrives in ~50–300ms.
   */
  submitRefereeIncident(
    incident: RefereeIncidentDetails,
    ctx: RefereeContextSnapshot,
    onVerdict: (result: RefereeJevResult) => void,
  ): void {
    if (this.disposed) return;

    // Cancel a stale low-priority flow check so the incident review runs immediately
    if (this.refInFlight && this.refAbort) {
      this.refAbort.abort();
      this.refAbort = null;
      this.refInFlight = false;
    }

    const abort = new AbortController();
    this.refAbort = abort;
    this.refInFlight = true;
    this.refereeStatus = {
      ...this.refereeStatus,
      status: this.refereeStatus.calls > 0 ? this.refereeStatus.status : 'connecting',
      label: incident.incident_type === 'contact' ? 'Reviewing Hit…' : 'Reviewing Landing…',
    };

    const state: RefereeJevState = {
      review_kind: 'incident',
      incident,
      track_state: this.buildTrackState(ctx),
    };

    void queryRefereeJev(state, { signal: abort.signal })
      .then((result) => {
        if (this.disposed || abort.signal.aborted) return;
        this.refInFlight = false;
        this.refAbort = null;
        this.refWatchFocus = result.watchFocus;
        this.refereeStatus = {
          status: 'live',
          label: result.label,
          latencyMs: result.latencyMs,
          calls: this.refereeStatus.calls + 1,
          lastError: null,
        };
        if (result.packCallout && this.packCalloutCooldown <= 0) {
          this.pendingPackCallout = result.packCallout;
          this.packCalloutCooldown = 8.0;
        }
        onVerdict(result);
      })
      .catch((err: unknown) => {
        if (this.disposed || abort.signal.aborted) return;
        this.refInFlight = false;
        this.refAbort = null;
        const msg = err instanceof Error ? err.message : String(err);
        this.refereeStatus = {
          ...this.refereeStatus,
          status: 'error',
          label: 'Jev Error',
          lastError: msg,
        };
      });
  }

  /**
   * Immediately reflects a Cut-Track penalty call on the Referee Jev HUD and fires
   * an async Jev incident confirmation with the exact passed-while-OOB count.
   */
  reportCutTrackToRefJev(
    actor: SkaterEntity,
    skippedCount: number,
    ctx: RefereeContextSnapshot,
  ): void {
    this.refereeStatus = {
      ...this.refereeStatus,
      label: 'Cut Track — Box!',
      lastError: null,
    };
    this.submitRefereeIncident(
      {
        incident_type: 'infield_landing',
        actor_team: actor.team,
        actor_role: actor.identity.role,
        actor_in_bounds: actor.coords.inBounds,
        actor_dist_outside_m: Number(actor.coords.distOutside.toFixed(2)),
        target_team: null,
        approach_dot_into_back: 0,
        is_heavy_hit: false,
        had_apex_takeoff: false,
        skipped_opponents_infield: true,
        skaters_passed_while_oob: Math.max(1, skippedCount),
      },
      ctx,
      () => {
        // Penalty already enforced deterministically; Jev confirmation updates HUD latency & call count
      },
    );
  }

  private buildTrackState(ctx: RefereeContextSnapshot): RefereeJevState['track_state'] {
    const homeJammer = ctx.skaters.find((s) => s.team === 'home' && s.identity.role === 'jammer');
    const awayJammer = ctx.skaters.find((s) => s.team === 'away' && s.identity.role === 'jammer');
    const span = ctx.packValid ? Math.abs(signedTrackDelta(ctx.packRearS, ctx.packFrontS)) : 12;

    return {
      pack_valid: ctx.packValid,
      pack_span_m: Number(span.toFixed(2)),
      jam_clock_sec: Number(ctx.jamClock.toFixed(1)),
      home_jammer_in_box: Boolean(homeJammer?.inBox),
      away_jammer_in_box: Boolean(awayJammer?.inBox),
      home_jammer_dist_from_pack_m: homeJammer
        ? Number(Math.abs(signedTrackDelta(ctx.packS, homeJammer.coords.s)).toFixed(2))
        : 0,
      away_jammer_dist_from_pack_m: awayJammer
        ? Number(Math.abs(signedTrackDelta(ctx.packS, awayJammer.coords.s)).toFixed(2))
        : 0,
      home_blockers_in_box: ctx.skaters.filter(
        (s) => s.team === 'home' && s.identity.role !== 'jammer' && s.inBox,
      ).length,
      away_blockers_in_box: ctx.skaters.filter(
        (s) => s.team === 'away' && s.identity.role !== 'jammer' && s.inBox,
      ).length,
      lead_team: ctx.leadTeam ?? 'none',
    };
  }

  private computeLaneClearances(
    jammer: SkaterEntity,
    opposingBlockers: SkaterEntity[],
  ): { inside_apex: number; middle_seam: number; outside_rail: number } {
    const measure = (targetLat: number): number => {
      let minClear = 4.5;
      for (const b of opposingBlockers) {
        const ds = signedTrackDelta(jammer.coords.s, b.coords.s);
        if (ds > -0.5 && ds < 4.6) {
          const dLat = Math.abs(targetLat - b.coords.lateral);
          const distMetric = dLat + Math.max(0, ds - 0.8) * 0.28;
          if (distMetric < minClear) minClear = distMetric;
        }
      }
      return Number(Math.max(0, minClear).toFixed(2));
    };

    return {
      inside_apex: measure(-1.35),
      middle_seam: measure(0),
      outside_rail: measure(1.35),
    };
  }

  private pollAwayJammerJev(
    jammer: SkaterEntity,
    homeBlockers: SkaterEntity[],
    homeJammerInBox: boolean,
    homeFormation: FormationId,
    packFrontS: number,
    jamClock: number,
    awayJamScore: number,
    homeJamScore: number,
    awayScore: number,
    homeScore: number,
    initialPassDone: boolean,
  ): void {
    if (this.disposed || this.jammerInFlight || jammer.inBox) return;

    let nearestBlocker: number | null = null;
    for (const b of homeBlockers) {
      const ds = signedTrackDelta(jammer.coords.s, b.coords.s);
      if (ds >= -0.4 && ds <= 7.5) {
        const d = Math.hypot(b.position.x - jammer.position.x, b.position.z - jammer.position.z);
        if (nearestBlocker === null || d < nearestBlocker) {
          nearestBlocker = d;
        }
      }
    }

    const blockedAhead = homeBlockers.some((b) => {
      const ds = signedTrackDelta(jammer.coords.s, b.coords.s);
      return ds > 0.2 && ds < 2.25 && Math.abs(b.coords.lateral - jammer.coords.lateral) < 0.85;
    });

    const state: AwayJammerJevState = {
      jam_situation: {
        jam_clock_sec: Number(jamClock.toFixed(1)),
        away_total_score: awayScore,
        home_total_score: homeScore,
        away_jam_points: awayJamScore,
        home_jam_points: homeJamScore,
        score_diff_away_minus_home: awayScore + awayJamScore - (homeScore + homeJamScore),
        away_is_lead: jammer.isLead,
        home_jammer_in_box: homeJammerInBox,
        initial_pass_done: initialPassDone,
      },
      jammer_status: {
        track_s_m: Number(jammer.coords.s.toFixed(2)),
        lateral_m: Number(jammer.coords.lateral.toFixed(2)),
        in_turn: jammer.coords.isTurn,
        in_apex_zone: jammer.coords.isApexZone,
        stamina_pct: Math.round((jammer.stamina / jammer.maxStamina) * 100),
        speed_mps: Number(Math.hypot(jammer.velocity.x, jammer.velocity.z).toFixed(2)),
        juke_ready: jammer.cooldowns.juke <= 0,
        spin_ready: jammer.cooldowns.spin <= 0,
        jump_ready: jammer.cooldowns.jump <= 0 && jammer.grounded,
      },
      pack_ahead: {
        home_formation: homeFormation,
        blocked_ahead: blockedAhead,
        nearest_blocker_distance_m: nearestBlocker !== null ? Number(nearestBlocker.toFixed(2)) : null,
        distance_to_pack_front_m: Number(signedTrackDelta(jammer.coords.s, packFrontS).toFixed(2)),
        lane_clearances_m: this.computeLaneClearances(jammer, homeBlockers),
      },
    };

    const abort = new AbortController();
    this.jammerAbort = abort;
    this.jammerInFlight = true;
    if (this.jammerStatus.status === 'idle') {
      this.jammerStatus = { ...this.jammerStatus, status: 'connecting', label: 'Reading wall…' };
    }

    void queryAwayJammerJev(state, { signal: abort.signal })
      .then((result) => {
        if (this.disposed || abort.signal.aborted) return;
        this.jammerInFlight = false;
        this.jammerAbort = null;
        this.jammerDecision = result;
        this.jammerStatus = {
          status: 'live',
          label: result.label,
          latencyMs: result.latencyMs,
          calls: this.jammerStatus.calls + 1,
          lastError: null,
        };

        // Execute instant tactical maneuver once on receipt if still eligible
        if (!jammer.inBox && jammer.stumbleTimer <= 0) {
          jammer.aiLateralBias = result.targetLateralM;
          if (result.callOff && jammer.isLead && !homeJammerInBox) {
            this.pendingAwayCallOff = true;
            jammer.callOffTimer = 1.4;
          } else if (result.maneuver === 'slice_juke' && jammer.cooldowns.juke <= 0) {
            jammer.cooldowns.juke = 2.6;
            jammer.evadeTimer = 0.36;
          } else if (result.maneuver === 'mohawk_spin' && jammer.cooldowns.spin <= 0) {
            jammer.cooldowns.spin = 3.4;
            jammer.spinTimer = 0.44;
            jammer.evadeTimer = 0.3;
          } else if (
            result.maneuver === 'apex_jump' &&
            jammer.grounded &&
            jammer.coords.isApexZone &&
            jammer.cooldowns.jump <= 0
          ) {
            jammer.cooldowns.jump = 2.2;
            jammer.grounded = false;
            jammer.velocity.y = APEX_JUMP_SPEED * 0.92;
            this.particles.emitSkateDust(jammer.position, jammer.velocity, 0.9);
          }
        }
      })
      .catch((err: unknown) => {
        if (this.disposed || abort.signal.aborted) return;
        this.jammerInFlight = false;
        this.jammerAbort = null;
        const msg = err instanceof Error ? err.message : String(err);
        this.jammerStatus = {
          ...this.jammerStatus,
          status: 'error',
          label: 'Jev Error',
          lastError: msg,
        };
      });
  }

  private pollRefereeFlowJev(ctx: RefereeContextSnapshot): void {
    if (this.disposed || this.refInFlight) return;
    const abort = new AbortController();
    this.refAbort = abort;
    this.refInFlight = true;
    if (this.refereeStatus.status === 'idle') {
      this.refereeStatus = { ...this.refereeStatus, status: 'connecting', label: 'Scanning pack…' };
    }

    const state: RefereeJevState = {
      review_kind: 'flow_check',
      incident: null,
      track_state: this.buildTrackState(ctx),
    };

    void queryRefereeJev(state, { signal: abort.signal })
      .then((result) => {
        if (this.disposed || abort.signal.aborted) return;
        this.refInFlight = false;
        this.refAbort = null;
        this.refWatchFocus = result.watchFocus;
        this.refereeStatus = {
          status: 'live',
          label: result.label,
          latencyMs: result.latencyMs,
          calls: this.refereeStatus.calls + 1,
          lastError: null,
        };
        if (result.packCallout && this.packCalloutCooldown <= 0) {
          this.pendingPackCallout = result.packCallout;
          this.packCalloutCooldown = 8.0;
        }
      })
      .catch((err: unknown) => {
        if (this.disposed || abort.signal.aborted) return;
        this.refInFlight = false;
        this.refAbort = null;
        const msg = err instanceof Error ? err.message : String(err);
        this.refereeStatus = {
          ...this.refereeStatus,
          status: 'error',
          label: 'Jev Error',
          lastError: msg,
        };
      });
  }

  private pollCoachJev(
    user: SkaterEntity,
    awayBlockers: SkaterEntity[],
    awayJammerInBox: boolean,
    homeFormation: FormationId,
    awayFormation: FormationId,
    packFrontS: number,
    jamClock: number,
    homeJamScore: number,
    awayJamScore: number,
    homeScore: number,
    awayScore: number,
    leadTeam: 'home' | 'away' | null,
    homeInitialPassDone: boolean,
    starPassReady: boolean,
    controlMode: ControlMode,
  ): void {
    if (!this.coachEnabled || this.disposed || this.coachInFlight || user.inBox) return;

    let nearestBlocker: number | null = null;
    for (const b of awayBlockers) {
      const ds = signedTrackDelta(user.coords.s, b.coords.s);
      if (ds >= -0.4 && ds <= 7.5) {
        const d = Math.hypot(b.position.x - user.position.x, b.position.z - user.position.z);
        if (nearestBlocker === null || d < nearestBlocker) {
          nearestBlocker = d;
        }
      }
    }

    const blockedAhead = awayBlockers.some((b) => {
      const ds = signedTrackDelta(user.coords.s, b.coords.s);
      return ds > 0.2 && ds < 2.35 && Math.abs(b.coords.lateral - user.coords.lateral) < 0.9;
    });

    const state: CoachJevState = {
      jam_situation: {
        jam_clock_sec: Number(jamClock.toFixed(1)),
        home_total_score: homeScore,
        away_total_score: awayScore,
        home_jam_points: homeJamScore,
        away_jam_points: awayJamScore,
        score_diff_home_minus_away: homeScore + homeJamScore - (awayScore + awayJamScore),
        home_is_lead: leadTeam === 'home',
        away_is_lead: leadTeam === 'away',
        away_jammer_in_box: awayJammerInBox,
        initial_pass_done: homeInitialPassDone,
        home_formation: homeFormation,
        away_formation: awayFormation,
      },
      user_status: {
        role: user.identity.role,
        user_role: user.identity.role === 'pivot' ? 'pivot' : 'jammer',
        control_mode: controlMode,
        track_s_m: Number(user.coords.s.toFixed(2)),
        lateral_m: Number(user.coords.lateral.toFixed(2)),
        in_turn: user.coords.isTurn,
        in_apex_zone: user.coords.isApexZone,
        in_bounds: user.coords.inBounds,
        stamina_pct: Math.round((user.stamina / user.maxStamina) * 100),
        speed_mps: Number(Math.hypot(user.velocity.x, user.velocity.z).toFixed(2)),
        juke_ready: user.cooldowns.juke <= 0,
        spin_ready: user.cooldowns.spin <= 0,
        jump_ready: user.cooldowns.jump <= 0 && user.grounded,
        hit_ready: user.cooldowns.block <= 0,
        star_pass_ready: starPassReady,
      },
      pack_ahead: {
        blocked_ahead: blockedAhead,
        nearest_blocker_distance_m: nearestBlocker !== null ? Number(nearestBlocker.toFixed(2)) : null,
        distance_to_pack_front_m: Number(signedTrackDelta(user.coords.s, packFrontS).toFixed(2)),
        lane_clearances_m: this.computeLaneClearances(user, awayBlockers),
      },
    };

    const abort = new AbortController();
    this.coachAbort = abort;
    this.coachInFlight = true;
    if (this.coachStatus.status === 'idle') {
      this.coachStatus = { ...this.coachStatus, status: 'connecting', label: 'Reading track…' };
    }

    void queryCoachJev(state, { signal: abort.signal })
      .then((result) => {
        if (this.disposed || abort.signal.aborted || !this.coachEnabled) return;
        this.coachInFlight = false;
        this.coachAbort = null;
        this.coachShoutSeq += 1;
        this.coachShoutout = {
          keyHint: result.keyHint,
          shout: result.shout,
          detail: result.detail,
          urgency: result.urgency,
          seq: this.coachShoutSeq,
        };
        this.coachStatus = {
          status: 'live',
          label: result.label,
          latencyMs: result.latencyMs,
          calls: this.coachStatus.calls + 1,
          lastError: null,
        };

        const nowMs = performance.now();
        const changed = result.shout !== this.lastShoutText;
        if (changed || nowMs - this.lastSpeechTime >= 3200) {
          this.lastShoutText = result.shout;
          this.lastSpeechTime = nowMs;
          this.sound.play('coach_shout', 0.85);
          this.sound.speakCoach?.(result.speech);
        }
      })
      .catch((err: unknown) => {
        if (this.disposed || abort.signal.aborted || !this.coachEnabled) return;
        this.coachInFlight = false;
        this.coachAbort = null;
        const msg = err instanceof Error ? err.message : String(err);
        this.coachStatus = {
          ...this.coachStatus,
          status: 'error',
          label: 'Jev Error',
          lastError: msg,
        };
      });
  }

  private pollHomeDefenseJev(
    homeFormation: FormationId,
    awayJammer: SkaterEntity | undefined,
    homeJammer: SkaterEntity | undefined,
    awayBlockers: SkaterEntity[],
    packS: number,
    packFrontS: number,
    jamClock: number,
    homeJamScore: number,
    awayJamScore: number,
    homeScore: number,
    awayScore: number,
    leadTeam: 'home' | 'away' | null,
  ): void {
    if (this.disposed || this.homeAutoInFlight) return;

    const awayDistBehind = awayJammer
      ? signedTrackDelta(awayJammer.coords.s, packS)
      : 16;
    const awayLat = awayJammer
      ? awayJammer.coords.lateral < -0.55
        ? 'inside_apex'
        : awayJammer.coords.lateral > 0.55
          ? 'outside_rail'
          : 'middle_seam'
      : 'middle_seam';

    const homeBlocked = homeJammer
      ? awayBlockers.some((b) => {
          const ds = signedTrackDelta(homeJammer.coords.s, b.coords.s);
          return ds > 0.2 && ds < 2.35 && Math.abs(b.coords.lateral - homeJammer.coords.lateral) < 0.9;
        })
      : false;
    const homeDistBehind = homeJammer ? signedTrackDelta(homeJammer.coords.s, packS) : 0;

    const state: HomeDefenseJevState = {
      jam_situation: {
        jam_clock_sec: Number(jamClock.toFixed(1)),
        home_is_lead: leadTeam === 'home',
        away_is_lead: leadTeam === 'away',
        score_diff_home_minus_away: homeScore + homeJamScore - (awayScore + awayJamScore),
        home_jammer_in_box: Boolean(homeJammer?.inBox),
        away_jammer_in_box: Boolean(awayJammer?.inBox),
        current_home_formation: homeFormation,
      },
      away_jammer_threat: {
        in_pack: Boolean(awayJammer && !awayJammer.inBox && Math.abs(awayDistBehind) < 4.5),
        distance_behind_pack_m: Number(awayDistBehind.toFixed(2)),
        speed_mps: awayJammer ? Number(Math.hypot(awayJammer.velocity.x, awayJammer.velocity.z).toFixed(2)) : 0,
        lane: awayLat,
      },
      home_jammer_status: {
        in_pack: Boolean(homeJammer && !homeJammer.inBox && Math.abs(homeDistBehind) < 4.5),
        blocked_ahead: homeBlocked,
        distance_behind_pack_m: Number(signedTrackDelta(homeJammer?.coords.s ?? packS, packFrontS).toFixed(2)),
        stamina_pct: homeJammer ? Math.round((homeJammer.stamina / homeJammer.maxStamina) * 100) : 100,
      },
    };

    const abort = new AbortController();
    this.homeAutoAbort = abort;
    this.homeAutoInFlight = true;
    if (this.homeAutoStatus.status === 'idle') {
      this.homeAutoStatus = { ...this.homeAutoStatus, status: 'connecting', label: 'Reading jam…' };
    }

    void queryHomeDefenseJev(state, { signal: abort.signal })
      .then((result) => {
        if (this.disposed || abort.signal.aborted) return;
        this.homeAutoInFlight = false;
        this.homeAutoAbort = null;
        this.homeAutoStatus = {
          status: 'live',
          label: result.label,
          latencyMs: result.latencyMs,
          calls: this.homeAutoStatus.calls + 1,
          lastError: null,
        };
        if (result.formation !== homeFormation) {
          this.pendingJevHomeFormation = result.formation;
        }
      })
      .catch((err: unknown) => {
        if (this.disposed || abort.signal.aborted) return;
        this.homeAutoInFlight = false;
        this.homeAutoAbort = null;
        const msg = err instanceof Error ? err.message : String(err);
        this.homeAutoStatus = {
          ...this.homeAutoStatus,
          status: 'error',
          label: 'Jev Error',
          lastError: msg,
        };
      });
  }

  private pollHomeJammerJev(
    homeJammer: SkaterEntity,
    awayBlockers: SkaterEntity[],
    awayJammerInBox: boolean,
    awayFormation: FormationId,
    packFrontS: number,
    jamClock: number,
    homeJamScore: number,
    awayJamScore: number,
    homeScore: number,
    awayScore: number,
    homeInitialPassDone: boolean,
  ): void {
    if (this.disposed || this.homeAutoInFlight || homeJammer.inBox) return;

    let nearestBlocker: number | null = null;
    for (const b of awayBlockers) {
      const ds = signedTrackDelta(homeJammer.coords.s, b.coords.s);
      if (ds >= -0.4 && ds <= 7.5) {
        const d = Math.hypot(b.position.x - homeJammer.position.x, b.position.z - homeJammer.position.z);
        if (nearestBlocker === null || d < nearestBlocker) {
          nearestBlocker = d;
        }
      }
    }

    const blockedAhead = awayBlockers.some((b) => {
      const ds = signedTrackDelta(homeJammer.coords.s, b.coords.s);
      return ds > 0.2 && ds < 2.25 && Math.abs(b.coords.lateral - homeJammer.coords.lateral) < 0.85;
    });

    const state: AwayJammerJevState = {
      jam_situation: {
        jam_clock_sec: Number(jamClock.toFixed(1)),
        away_total_score: homeScore,
        home_total_score: awayScore,
        away_jam_points: homeJamScore,
        home_jam_points: awayJamScore,
        score_diff_away_minus_home: homeScore + homeJamScore - (awayScore + awayJamScore),
        away_is_lead: homeJammer.isLead,
        home_jammer_in_box: awayJammerInBox,
        initial_pass_done: homeInitialPassDone,
      },
      jammer_status: {
        track_s_m: Number(homeJammer.coords.s.toFixed(2)),
        lateral_m: Number(homeJammer.coords.lateral.toFixed(2)),
        in_turn: homeJammer.coords.isTurn,
        in_apex_zone: homeJammer.coords.isApexZone,
        stamina_pct: Math.round((homeJammer.stamina / homeJammer.maxStamina) * 100),
        speed_mps: Number(Math.hypot(homeJammer.velocity.x, homeJammer.velocity.z).toFixed(2)),
        juke_ready: homeJammer.cooldowns.juke <= 0,
        spin_ready: homeJammer.cooldowns.spin <= 0,
        jump_ready: homeJammer.cooldowns.jump <= 0 && homeJammer.grounded,
      },
      pack_ahead: {
        home_formation: awayFormation,
        blocked_ahead: blockedAhead,
        nearest_blocker_distance_m: nearestBlocker !== null ? Number(nearestBlocker.toFixed(2)) : null,
        distance_to_pack_front_m: Number(signedTrackDelta(homeJammer.coords.s, packFrontS).toFixed(2)),
        lane_clearances_m: this.computeLaneClearances(homeJammer, awayBlockers),
      },
    };

    const abort = new AbortController();
    this.homeAutoAbort = abort;
    this.homeAutoInFlight = true;
    if (this.homeAutoStatus.status === 'idle') {
      this.homeAutoStatus = { ...this.homeAutoStatus, status: 'connecting', label: 'Reading wall…' };
    }

    void queryJammerJev(state, { signal: abort.signal })
      .then((result) => {
        if (this.disposed || abort.signal.aborted) return;
        this.homeAutoInFlight = false;
        this.homeAutoAbort = null;
        this.homeJammerDecision = result;
        this.homeAutoStatus = {
          status: 'live',
          label: result.label,
          latencyMs: result.latencyMs,
          calls: this.homeAutoStatus.calls + 1,
          lastError: null,
        };

        if (!homeJammer.inBox && homeJammer.stumbleTimer <= 0) {
          homeJammer.aiLateralBias = result.targetLateralM;
          if (result.callOff && homeJammer.isLead && !awayJammerInBox) {
            this.pendingHomeCallOff = true;
            homeJammer.callOffTimer = 1.4;
          } else if (result.maneuver === 'slice_juke' && homeJammer.cooldowns.juke <= 0) {
            homeJammer.cooldowns.juke = 2.6;
            homeJammer.evadeTimer = 0.36;
          } else if (result.maneuver === 'mohawk_spin' && homeJammer.cooldowns.spin <= 0) {
            homeJammer.cooldowns.spin = 3.4;
            homeJammer.spinTimer = 0.44;
            homeJammer.evadeTimer = 0.3;
          } else if (
            result.maneuver === 'apex_jump' &&
            homeJammer.grounded &&
            homeJammer.coords.isApexZone &&
            homeJammer.cooldowns.jump <= 0
          ) {
            homeJammer.cooldowns.jump = 2.2;
            homeJammer.grounded = false;
            homeJammer.velocity.y = APEX_JUMP_SPEED * 0.92;
            this.particles.emitSkateDust(homeJammer.position, homeJammer.velocity, 0.9);
          }
        }
      })
      .catch((err: unknown) => {
        if (this.disposed || abort.signal.aborted) return;
        this.homeAutoInFlight = false;
        this.homeAutoAbort = null;
        const msg = err instanceof Error ? err.message : String(err);
        this.homeAutoStatus = {
          ...this.homeAutoStatus,
          status: 'error',
          label: 'Jev Error',
          lastError: msg,
        };
      });
  }

  update(
    dt: number,
    skaters: SkaterEntity[],
    refs: RefAgent[],
    homeFormation: FormationId,
    packS: number,
    packFrontS: number,
    packRearS: number,
    packValid: boolean,
    isPlaying: boolean,
    jamClock: number,
    awayJamScore: number,
    homeJamScore: number,
    awayScore: number,
    homeScore: number,
    leadTeam: 'home' | 'away' | null,
    awayInitialPassDone: boolean,
    homeInitialPassDone = false,
    starPassReady = false,
    controlMode: ControlMode = 'both',
  ): AiUpdateResult {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    const hits: AiHitEvent[] = [];
    let awayCallOffRequested = this.pendingAwayCallOff;
    this.pendingAwayCallOff = false;
    let homeCallOffRequested = this.pendingHomeCallOff;
    this.pendingHomeCallOff = false;
    const jevHomeFormation = this.pendingJevHomeFormation;
    this.pendingJevHomeFormation = undefined;

    this.packCalloutCooldown = Math.max(0, this.packCalloutCooldown - safeDt);
    const packCallout = this.pendingPackCallout;
    this.pendingPackCallout = null;

    const homeBlockers = skaters.filter(
      (s) => s.team === 'home' && !s.identity.isUser && s.identity.role !== 'jammer' && !s.inBox,
    );
    const awayBlockers = skaters.filter(
      (s) => s.team === 'away' && s.identity.role !== 'jammer' && !s.inBox,
    );
    const userJammer =
      skaters.find((s) => s.identity.isUser) ??
      skaters.find((s) => s.team === 'home' && s.identity.role === 'jammer');
    const awayJammer = skaters.find((s) => s.team === 'away' && s.identity.role === 'jammer');
    const homeJammer = skaters.find((s) => s.team === 'home' && s.identity.role === 'jammer');

    if (isPlaying) {
      // Away blockers dynamically cycle formations to challenge the player
      this.awayFormationTimer -= safeDt;
      if (this.awayFormationTimer <= 0) {
        this.awayFormationTimer = 5.5 + Math.random() * 3.5;
        const choices: FormationId[] = ['wall', 'tripod', 'bridge'];
        this.awayFormation = choices[Math.floor(Math.random() * choices.length)];
      }

      // Schedule Away Jammer Jev decisions (0.6s when tightly blocked, 1.2s cruising)
      if (awayJammer && !awayJammer.inBox) {
        const tightlyBlocked = homeBlockers.some((b) => {
          const ds = signedTrackDelta(awayJammer.coords.s, b.coords.s);
          return ds > 0.2 && ds < 2.25 && Math.abs(b.coords.lateral - awayJammer.coords.lateral) < 0.9;
        });
        this.jammerPollTimer -= safeDt;
        if (this.jammerPollTimer <= 0 && !this.jammerInFlight) {
          this.jammerPollTimer = tightlyBlocked ? 0.6 : 1.2;
          this.pollAwayJammerJev(
            awayJammer,
            homeBlockers,
            Boolean(homeJammer?.inBox),
            homeFormation,
            packFrontS,
            jamClock,
            awayJamScore,
            homeJamScore,
            awayScore,
            homeScore,
            awayInitialPassDone,
          );
        }
      }

      // Schedule Referee Jev periodic flow checks (every 2.2s when no incident is in flight)
      this.refPollTimer -= safeDt;
      if (this.refPollTimer <= 0 && !this.refInFlight) {
        this.refPollTimer = 2.2;
        this.pollRefereeFlowJev({
          packValid,
          packS,
          packFrontS,
          packRearS,
          jamClock,
          leadTeam,
          skaters,
        });
      }

      // Schedule Home Auto Jev agent ('offense' -> Home Defense, 'defense' -> Home Jammer)
      if (controlMode === 'offense') {
        this.homeAutoPollTimer -= safeDt;
        if (this.homeAutoPollTimer <= 0 && !this.homeAutoInFlight) {
          this.homeAutoPollTimer = 2.0;
          this.pollHomeDefenseJev(
            homeFormation,
            awayJammer,
            homeJammer,
            awayBlockers,
            packS,
            packFrontS,
            jamClock,
            homeJamScore,
            awayJamScore,
            homeScore,
            awayScore,
            leadTeam,
          );
        }
      } else if (controlMode === 'defense' && homeJammer && !homeJammer.identity.isUser && !homeJammer.inBox) {
        const homeBlocked = awayBlockers.some((b) => {
          const ds = signedTrackDelta(homeJammer.coords.s, b.coords.s);
          return ds > 0.2 && ds < 2.25 && Math.abs(b.coords.lateral - homeJammer.coords.lateral) < 0.9;
        });
        this.homeAutoPollTimer -= safeDt;
        if (this.homeAutoPollTimer <= 0 && !this.homeAutoInFlight) {
          this.homeAutoPollTimer = homeBlocked ? 0.65 : 1.3;
          this.pollHomeJammerJev(
            homeJammer,
            awayBlockers,
            Boolean(awayJammer?.inBox),
            this.awayFormation,
            packFrontS,
            jamClock,
            homeJamScore,
            awayJamScore,
            homeScore,
            awayScore,
            homeInitialPassDone,
          );
        }
      }

      // Schedule Bench Coach Jev tactical shoutouts (persisted toggle, default OFF)
      const homeIsLead = leadTeam === 'home';
      const newlyLead = homeIsLead && !this.prevHomeIsLead;
      this.prevHomeIsLead = homeIsLead;

      if (this.coachEnabled && userJammer) {
        if (userJammer.inBox) {
          if (this.lastShoutText !== 'CATCH YOUR BREATH — GET READY!') {
            this.lastShoutText = 'CATCH YOUR BREATH — GET READY!';
            this.coachShoutSeq += 1;
            this.coachShoutout = {
              keyHint: 'BOX',
              shout: 'CATCH YOUR BREATH — GET READY!',
              detail: 'Sprint hard as soon as the ref releases you!',
              urgency: 'normal',
              seq: this.coachShoutSeq,
            };
            this.coachStatus = {
              ...this.coachStatus,
              label: 'Penalty Box',
            };
          }
        } else {
          const userBlocked = awayBlockers.some((b) => {
            const ds = signedTrackDelta(userJammer.coords.s, b.coords.s);
            return ds > 0.2 && ds < 2.35 && Math.abs(b.coords.lateral - userJammer.coords.lateral) < 0.9;
          });
          if (newlyLead) {
            this.coachTimer = 0;
          } else {
            this.coachTimer -= safeDt;
          }
          if (this.coachTimer <= 0 && !this.coachInFlight) {
            this.coachTimer = userBlocked || newlyLead ? 1.0 : 1.8;
            this.pollCoachJev(
              userJammer,
              awayBlockers,
              Boolean(awayJammer?.inBox),
              homeFormation,
              this.awayFormation,
              packFrontS,
              jamClock,
              homeJamScore,
              awayJamScore,
              homeScore,
              awayScore,
              leadTeam,
              homeInitialPassDone,
              starPassReady,
              controlMode,
            );
          }
        }
      }
    }

    const packCruiseSpeed = isPlaying ? (packValid ? 4.35 : 3.6) : 0;

    for (const sk of skaters) {
      if (sk.identity.isUser) continue;

      // Tick timers
      sk.cooldowns.juke = Math.max(0, sk.cooldowns.juke - safeDt);
      sk.cooldowns.spin = Math.max(0, sk.cooldowns.spin - safeDt);
      sk.cooldowns.jump = Math.max(0, sk.cooldowns.jump - safeDt);
      sk.cooldowns.block = Math.max(0, sk.cooldowns.block - safeDt);
      sk.evadeTimer = Math.max(0, sk.evadeTimer - safeDt);
      sk.spinTimer = Math.max(0, sk.spinTimer - safeDt);
      sk.hitActiveTimer = Math.max(0, sk.hitActiveTimer - safeDt);
      sk.stumbleTimer = Math.max(0, sk.stumbleTimer - safeDt);
      sk.callOffTimer = Math.max(0, sk.callOffTimer - safeDt);
      sk.hitFlashTimer = Math.max(0, sk.hitFlashTimer - safeDt);
      sk.aiCooldown = Math.max(0, sk.aiCooldown - safeDt);
      sk.rig.setHitFlash(sk.hitFlashTimer > 0);

      // Seated / traveling to Penalty Box
      if (sk.inBox) {
        sk.position.y = Math.max(0, sk.position.y - 14 * safeDt);
        if (sk.position.y <= 0.01) {
          sk.position.y = 0;
          sk.grounded = true;
        }
        sk.velocity.y = 0;
        const seats = sk.team === 'home' ? this.homeSeats : this.awaySeats;
        const seat = seats[Math.max(0, Math.min(seats.length - 1, sk.boxSeatIndex))];
        const dist = Math.hypot(sk.position.x - seat.position.x, sk.position.z - seat.position.z);
        if (dist > 0.35) {
          this.steerTo(sk, seat.position, 8.8, safeDt);
          sk.pose = 'sprint';
        } else {
          sk.position.lerp(seat.position, 1 - Math.exp(-9 * safeDt));
          sk.position.y = 0;
          sk.velocity.set(0, 0, 0);
          sk.yaw += normalizeAngleDiff(seat.yaw, sk.yaw) * (1 - Math.exp(-8 * safeDt));
          sk.pose = 'box';
        }
        this.applyRigSync(sk, safeDt);
        continue;
      }

      if (!isPlaying) {
        sk.velocity.multiplyScalar(Math.exp(-10 * safeDt));
        sk.pose = sk.callOffTimer > 0 ? 'calloff' : 'idle';
        this.applyRigSync(sk, safeDt);
        continue;
      }

      // Gravity/landing physics for jumping AI skaters (e.g. Away Jammer apex jump)
      if (!sk.grounded) {
        sk.velocity.y -= GRAVITY * safeDt;
        sk.position.y += sk.velocity.y * safeDt;
        if (sk.position.y <= 0) {
          sk.position.y = 0;
          sk.velocity.y = 0;
          sk.grounded = true;
          this.particles.emitSkateDust(sk.position, sk.velocity, 0.7);
        }
      }

      if (sk.stumbleTimer > 0) {
        sk.velocity.x *= Math.exp(-3.5 * safeDt);
        sk.velocity.z *= Math.exp(-3.5 * safeDt);
        sk.position.x += sk.velocity.x * safeDt;
        sk.position.z += sk.velocity.z * safeDt;
        clampToArena(sk.position, sk.velocity);
        sk.pose = 'stumble';
        this.applyRigSync(sk, safeDt);
        continue;
      }

      if (sk.identity.role === 'jammer') {
        const opposingBlockers = sk.team === 'away' ? homeBlockers : awayBlockers;
        const useJev =
          sk.team === 'away'
            ? this.jammerDecision !== null
            : controlMode === 'defense' && this.homeJammerDecision !== null;
        const decision = sk.team === 'away' ? this.jammerDecision : this.homeJammerDecision;
        this.updateJammerAi(sk, opposingBlockers, packS, safeDt, useJev ? decision : null);
      } else {
        // Blocker / Pivot AI
        const isHome = sk.team === 'home';
        const squad = isHome ? homeBlockers : awayBlockers;
        const idx = squad.indexOf(sk);
        const formation = isHome ? homeFormation : this.awayFormation;
        const oppJammer = isHome ? awayJammer : homeJammer;
        const allyJammer = isHome ? homeJammer : awayJammer;

        const slot = this.computeBlockerSlot(
          formation,
          idx < 0 ? 0 : idx,
          squad.length,
          packS,
          isHome,
          oppJammer,
          allyJammer,
          sk,
        );

        const maxSpd = formation === 'sweep' && isHome ? 6.6 : oppJammer ? 6.2 : 5.4;
        const baseCruise = Math.min(maxSpd, Math.max(packCruiseSpeed, 4.9));
        this.steerAlongTrack(sk, slot.s, slot.lateral, baseCruise, safeDt);

        // Attempt readable legal hip checks against the opposing jammer
        if (oppJammer && !oppJammer.inBox && sk.cooldowns.block <= 0 && sk.aiCooldown <= 0) {
          const distToJam = Math.hypot(
            oppJammer.position.x - sk.position.x,
            oppJammer.position.z - sk.position.z,
          );
          const oppSlipping =
            oppJammer.evadeTimer > 0 || oppJammer.spinTimer > 0 || !oppJammer.grounded;
          const hitRange = oppJammer.identity.isUser ? 1.45 : 1.55;
          if (distToJam < hitRange && !oppSlipping) {
            sk.cooldowns.block = 2.6 + Math.random() * 1.4;
            sk.aiCooldown = 1.2;
            sk.hitActiveTimer = 0.28;

            const dx = oppJammer.position.x - sk.position.x;
            const dz = oppJammer.position.z - sk.position.z;
            const d = Math.max(0.01, Math.hypot(dx, dz));
            const nx = dx / d;
            const nz = dz / d;

            const push = oppJammer.identity.isUser ? 5.6 : 6.2;
            oppJammer.velocity.x += nx * push;
            oppJammer.velocity.z += nz * push;
            oppJammer.stumbleTimer = Math.max(oppJammer.stumbleTimer, 0.32);
            oppJammer.hitFlashTimer = 0.24;
            oppJammer.rig.setHitFlash(true);

            const contact = new THREE.Vector3(
              (sk.position.x + oppJammer.position.x) * 0.5,
              1.0,
              (sk.position.z + oppJammer.position.z) * 0.5,
            );
            this.tempNormal.set(nx, 0.2, nz).normalize();
            this.particles.emitImpactSparks(contact, this.tempNormal, 0.8);
            if (oppJammer.identity.isUser) {
              this.sound.play('hit_light', 0.9);
            }

            const oppFwdX = Math.sin(oppJammer.yaw);
            const oppFwdZ = Math.cos(oppJammer.yaw);
            const approachDotIntoBack = nx * oppFwdX + nz * oppFwdZ;
            const isBackBlock = approachDotIntoBack > 0.72;
            hits.push({
              attacker: sk,
              target: oppJammer,
              approachDotIntoBack,
              isBackBlock,
              isOobBlock: !sk.coords.inBounds && sk.coords.distOutside > 0.25,
              isHeavy: false,
              contactPoint: contact,
            });
          }
        }
      }

      // Smooth pose selection
      const spd = Math.hypot(sk.velocity.x, sk.velocity.z);
      if (sk.callOffTimer > 0) {
        sk.pose = 'calloff';
      } else if (!sk.grounded) {
        sk.pose = 'jump';
      } else if (sk.hitActiveTimer > 0) {
        sk.pose = 'hit';
      } else if (sk.spinTimer > 0) {
        sk.pose = 'spin';
      } else if (sk.evadeTimer > 0.08) {
        sk.pose = 'juke';
      } else if (spd > 7.8) {
        sk.pose = 'sprint';
      } else if (spd > 0.5) {
        sk.pose = 'skate';
      } else {
        sk.pose = 'idle';
      }

      this.applyRigSync(sk, safeDt);
    }

    // Update 2 Zebra Referees steered by Referee Jev's watch focus
    for (const ref of refs) {
      ref.signalTimer = Math.max(0, ref.signalTimer - safeDt);
      if (ref.signalTimer <= 0) ref.signal = 'none';

      let targetS = packS;
      let lateral = -3.45;
      if (ref.kind === 'inside_pack') {
        if (this.refWatchFocus === 'pack_front') targetS = packFrontS;
        else if (this.refWatchFocus === 'pack_rear') targetS = packRearS;
        else if (this.refWatchFocus === 'away_jammer' && awayJammer && !awayJammer.inBox) {
          targetS = awayJammer.coords.s;
        } else {
          targetS = packS;
        }
      } else {
        lateral = 3.15;
        if (this.refWatchFocus === 'away_jammer' && awayJammer && !awayJammer.inBox) {
          targetS = awayJammer.coords.s;
        } else if (userJammer && !userJammer.inBox) {
          targetS = userJammer.coords.s;
        } else {
          targetS = packS;
        }
      }

      const delta = signedTrackDelta(ref.s, targetS);
      ref.s = wrapS(ref.s + delta * Math.min(1, safeDt * 2.8));
      trackToWorld(ref.s, lateral, this.tempTarget);

      const moveDx = this.tempTarget.x - ref.position.x;
      const moveDz = this.tempTarget.z - ref.position.z;
      ref.position.x += moveDx * (1 - Math.exp(-5.0 * safeDt));
      ref.position.z += moveDz * (1 - Math.exp(-5.0 * safeDt));

      const refSpeed = Math.hypot(moveDx, moveDz) * 3.0;
      const tangent = getTrackTangent(ref.s, this.tempTangent);
      const desiredYaw = Math.atan2(tangent.x, tangent.z);
      ref.yaw += normalizeAngleDiff(desiredYaw, ref.yaw) * (1 - Math.exp(-6.0 * safeDt));

      ref.rig.group.position.copy(ref.position);
      ref.rig.group.rotation.set(0, ref.yaw, 0);
      ref.rig.updateAnimation(Math.min(7.5, refSpeed), safeDt, ref.signal);
    }

    return { hits, awayCallOffRequested, homeCallOffRequested, jevHomeFormation, packCallout };
  }

  private computeBlockerSlot(
    formation: FormationId,
    idx: number,
    count: number,
    packS: number,
    isHome: boolean,
    oppJammer: SkaterEntity | undefined,
    allyJammer: SkaterEntity | undefined,
    sk: SkaterEntity,
  ): { s: number; lateral: number } {
    const teamOffsetS = isHome ? -1.4 : 1.4;
    const anchorS = wrapS(packS + teamOffsetS + 1.5);
    const jamLat =
      oppJammer && !oppJammer.inBox ? Math.max(-1.4, Math.min(1.4, oppJammer.coords.lateral)) : 0;

    let slotS = anchorS;
    let slotLat = 0;

    if (formation === 'wall') {
      const spread = 0.84;
      const center = (count - 1) * 0.5;
      slotLat = jamLat * 0.5 + (idx - center) * spread;
      slotS = wrapS(anchorS + (Math.abs(idx - center) > 1 ? -0.18 : 0.08));
    } else if (formation === 'tripod') {
      if (idx === 0) {
        slotS = wrapS(anchorS - 0.55);
        slotLat = jamLat * 0.45;
      } else if (idx === 1) {
        slotS = wrapS(anchorS + 0.3);
        slotLat = jamLat * 0.45 - 0.9;
      } else if (idx === 2) {
        slotS = wrapS(anchorS + 0.3);
        slotLat = jamLat * 0.45 + 0.9;
      } else {
        slotS = wrapS((allyJammer ? allyJammer.coords.s : anchorS) + 2.2);
        slotLat = allyJammer ? -Math.sign(allyJammer.coords.lateral || 1) * 0.85 : 1.05;
      }
    } else if (formation === 'bridge') {
      if (idx < 2) {
        slotS = wrapS(packS + (isHome ? -3.4 : 3.4));
        slotLat = idx === 0 ? -0.75 : 0.75;
      } else {
        slotS = wrapS(packS + (isHome ? 2.6 : -2.6));
        slotLat = (idx === 2 ? -0.85 : 0.85) + jamLat * 0.3;
      }
    } else {
      const leadS = allyJammer ? allyJammer.coords.s : packS;
      slotS = wrapS(leadS + 2.8 + (idx % 2) * 1.1);
      slotLat = idx < 2 ? -1.1 + idx * 0.65 : 0.5 + (idx - 2) * 0.65;
    }

    slotLat = Math.max(-1.48, Math.min(1.48, slotLat + sk.aiLateralBias * 0.12));

    if (oppJammer && !oppJammer.inBox && formation !== 'sweep') {
      const gapBehind = signedTrackDelta(oppJammer.coords.s, slotS);
      if (gapBehind > -1.0 && gapBehind < 5.5) {
        const pull = (1 - Math.abs(gapBehind) / 5.5) * 0.45;
        slotLat = THREE.MathUtils.lerp(slotLat, jamLat, pull);
      }
    }

    return { s: slotS, lateral: slotLat };
  }

  private updateJammerAi(
    jammer: SkaterEntity,
    _opposingBlockers: SkaterEntity[],
    packS: number,
    dt: number,
    jev: AwayJammerDecision | null,
  ): void {
    // Follow Jev's chosen lane along the curved oval (except while airborne in a legal apex jump)
    const targetLat = jev ? jev.targetLateralM : jammer.aiLateralBias;
    const lookAheadS = wrapS(jammer.coords.s + 3.4);

    const nearPack = Math.abs(signedTrackDelta(jammer.coords.s, packS)) < 7.0;
    const wantSprint = jev ? jev.sprint : false;
    if (wantSprint && jammer.stamina > 12) {
      jammer.stamina = Math.max(0, jammer.stamina - 16 * dt);
    } else {
      jammer.stamina = Math.min(jammer.maxStamina, jammer.stamina + 20 * dt);
    }

    const targetSpeed = wantSprint ? (nearPack ? 8.1 : 9.1) : (nearPack ? 6.6 : 7.4);
    if (!jammer.grounded) {
      jammer.position.x += jammer.velocity.x * dt;
      jammer.position.z += jammer.velocity.z * dt;
      clampToArena(jammer.position, jammer.velocity);
      return;
    }
    this.steerAlongTrack(jammer, lookAheadS, targetLat, targetSpeed, dt);
  }

  /**
   * Track-locked curved navigation: ALL velocity is built in the local (tangent, outwardNormal)
   * frame so AI skaters smoothly hug turns and NEVER cut across the center infield.
   */
  private steerAlongTrack(
    sk: SkaterEntity,
    targetS: number,
    targetLat: number,
    maxSpeed: number,
    dt: number,
  ): void {
    const c = worldToTrackCoords(sk.position.x, sk.position.z);
    sk.coords = c;
    const ds = signedTrackDelta(c.s, targetS);
    const halfW = Math.max(0.8, c.width * 0.5 - 0.44);
    const clampedLat = Math.max(-halfW, Math.min(halfW, targetLat));

    const tanSampleS = ds > 0.2 ? wrapS(c.s + 0.6) : c.s;
    const tan = getTrackTangent(tanSampleS, this.tempTangent);
    const out = getTrackOutwardNormal(c.s, this.tempOutNormal);

    const vAlong = Math.max(-maxSpeed * 0.45, Math.min(maxSpeed, ds * 2.8));
    const vLat = Math.max(-4.2, Math.min(4.2, (clampedLat - c.lateral) * 4.2));

    let desiredVx = tan.x * vAlong + out.x * vLat;
    let desiredVz = tan.z * vAlong + out.z * vLat;
    const dMag = Math.hypot(desiredVx, desiredVz);
    if (dMag > maxSpeed && dMag > 1e-4) {
      const s = maxSpeed / dMag;
      desiredVx *= s;
      desiredVz *= s;
    }

    const blend = 1 - Math.exp(-9.0 * dt);
    sk.velocity.x += (desiredVx - sk.velocity.x) * blend;
    sk.velocity.z += (desiredVz - sk.velocity.z) * blend;

    sk.position.x += sk.velocity.x * dt;
    sk.position.z += sk.velocity.z * dt;

    // Strict infield & outer boundary guardrail for active non-stumbling AI skaters
    if (sk.stumbleTimer <= 0 && !sk.inBox && sk.grounded) {
      const after = worldToTrackCoords(sk.position.x, sk.position.z);
      const afterHalfW = Math.max(0.8, after.width * 0.5 - 0.44);
      if (Math.abs(after.lateral) > afterHalfW + 0.08) {
        const safeLat = Math.max(-afterHalfW, Math.min(afterHalfW, after.lateral));
        const clampedPos = trackToWorld(after.s, safeLat, this.tempTarget);
        sk.position.x = clampedPos.x;
        sk.position.z = clampedPos.z;
        const nOut = getTrackOutwardNormal(after.s, this.tempOutNormal);
        const radialVel = sk.velocity.x * nOut.x + sk.velocity.z * nOut.z;
        if ((after.lateral < 0 && radialVel < 0) || (after.lateral > 0 && radialVel > 0)) {
          sk.velocity.x -= nOut.x * radialVel;
          sk.velocity.z -= nOut.z * radialVel;
        }
        sk.coords = worldToTrackCoords(sk.position.x, sk.position.z);
      } else {
        sk.coords = after;
      }
    }

    const speed = Math.hypot(sk.velocity.x, sk.velocity.z);
    if (speed > 0.35) {
      const desiredYaw = Math.atan2(sk.velocity.x, sk.velocity.z);
      sk.yaw += normalizeAngleDiff(desiredYaw, sk.yaw) * (1 - Math.exp(-9.0 * dt));
    }
  }

  private steerTo(sk: SkaterEntity, target: THREE.Vector3, maxSpeed: number, dt: number): void {
    const dx = target.x - sk.position.x;
    const dz = target.z - sk.position.z;
    const dist = Math.hypot(dx, dz);

    let desiredVx = 0;
    let desiredVz = 0;
    if (dist > 0.12) {
      const spd = Math.min(maxSpeed, dist * 3.8);
      desiredVx = (dx / dist) * spd;
      desiredVz = (dz / dist) * spd;
    }

    const blend = 1 - Math.exp(-7.5 * dt);
    sk.velocity.x += (desiredVx - sk.velocity.x) * blend;
    sk.velocity.z += (desiredVz - sk.velocity.z) * blend;

    sk.position.x += sk.velocity.x * dt;
    sk.position.z += sk.velocity.z * dt;
    clampToArena(sk.position, sk.velocity);

    const speed = Math.hypot(sk.velocity.x, sk.velocity.z);
    if (speed > 0.35) {
      const desiredYaw = Math.atan2(sk.velocity.x, sk.velocity.z);
      sk.yaw += normalizeAngleDiff(desiredYaw, sk.yaw) * (1 - Math.exp(-8.5 * dt));
    }
  }

  private applyRigSync(sk: SkaterEntity, dt: number): void {
    const spd = Math.hypot(sk.velocity.x, sk.velocity.z);
    const visualYaw =
      sk.spinTimer > 0
        ? sk.yaw + (1 - sk.spinTimer / 0.44) * Math.PI * 2
        : sk.yaw;

    const yawDelta = normalizeAngleDiff(sk.yaw, sk.prevYaw);
    sk.prevYaw = sk.yaw;
    const rawLean = dt > 1e-4 ? (-yawDelta / dt) * 0.12 : 0;
    const carveBias = sk.coords.isTurn && sk.grounded && spd > 2.0 ? -0.08 : 0;
    const clampedLean =
      sk.inBox || !sk.grounded || sk.spinTimer > 0
        ? 0
        : Math.max(-0.26, Math.min(0.26, rawLean + carveBias));

    sk.rig.setTurnLean?.(clampedLean);
    sk.rig.setWheelSpeed(sk.inBox && sk.pose === 'box' ? 0 : spd);
    sk.rig.updateAnimation(sk.pose, dt, Math.min(1.4, spd / 6.5));
    sk.rig.group.position.copy(sk.position);
    sk.rig.group.rotation.set(0, visualYaw, 0);
  }
}

export function getPenaltyDisplayName(type: PenaltyType): string {
  switch (type) {
    case 'back_block':
      return 'BACK BLOCK';
    case 'cut_track':
      return 'CUT TRACK';
    case 'oob_block':
      return 'OUT-OF-BOUNDS BLOCK';
    case 'multiplayer':
      return 'MULTIPLAYER BLOCK';
  }
}
