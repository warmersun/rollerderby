import * as THREE from 'three';
import {
  APEX_JUMP_SPEED,
  COOLDOWN_JUMP,
  COOLDOWN_JUKE,
  COOLDOWN_SPIN,
  GRAVITY,
  PACK_CRUISE_SPEED,
  WHIP_BOOST_SECONDS,
  applyWhipBoost,
  clampToArena,
  keepOutsidePenaltyBox,
  type SkaterEntity,
} from '../entities/playerController';
import {
  getPenaltyBoxSeats,
  getPenaltyBoxSitPosition,
  getTrackOutwardNormal,
  getTrackTangent,
  signedTrackDelta,
  trackToWorld,
  worldToTrackCoords,
  wrapS,
} from '../track/geometry';
import type {
  AssistId,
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
  fallbackRefereeDecision,
  queryAwayDefenseJev,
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
const REF_JEV_TIMEOUT_MS = 3500;

export interface AiHitEvent {
  attacker: SkaterEntity;
  target: SkaterEntity;
  approachDotIntoBack: number;
  isBackBlock: boolean;
  isOobBlock: boolean;
  isDirectionFoul?: boolean;
  isHeavy: boolean;
  contactPoint: THREE.Vector3;
}

export interface AiUpdateResult {
  hits: AiHitEvent[];
  aiLandings: SkaterEntity[];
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
  private powerJamRecovery = 0;

  // TypeSafe Jev Away Defense state
  private awayDefStatus: JevAgentStatus = createInitialStatus('Standing by');
  private awayDefPollTimer = 0.55;
  private awayDefInFlight = false;
  private awayDefAbort: AbortController | null = null;

  // TypeSafe Jev Referee state
  private refereeStatus: JevAgentStatus = createInitialStatus('Watching line');
  private refWatchFocus: RefWatchFocusOption = 'home_jammer';
  private refPollTimer = 0.9;
  private refFlowInFlight = false;
  private refFlowAbort: AbortController | null = null;
  private readonly refIncidentAborts = new Set<AbortController>();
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

  private activeAssist: AssistId | null = null;
  private assistTimer = 0;
  private assistElapsed = 0;
  private whipHelperId: string | null = null;
  private goatTargetId: string | null = null;
  private readonly assistCooldown: Record<AssistId, number> = { whip: 0, clear: 0, goat: 0 };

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
      awayDefense: { ...this.awayDefStatus },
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
    this.powerJamRecovery = 0;
    this.jammerStatus = createInitialStatus('Standing by');

    this.awayDefAbort?.abort();
    this.awayDefAbort = null;
    this.awayDefInFlight = false;
    this.awayDefPollTimer = 0.55;
    this.awayFormation = 'wall';
    this.awayDefStatus = createInitialStatus('Standing by');

    this.refFlowAbort?.abort();
    this.refFlowAbort = null;
    this.refFlowInFlight = false;
    for (const ctrl of this.refIncidentAborts) {
      ctrl.abort();
    }
    this.refIncidentAborts.clear();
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
    this.clearAssist();
    this.homeAutoStatus = {
      ...this.homeAutoStatus,
      status: 'idle',
      label: this.homeAutoStatus.label === 'Manual' ? 'Manual' : 'Standing by',
      lastError: null,
    };
  }

  getActiveAssist(): AssistId | null {
    return this.assistTimer > 0 ? this.activeAssist : null;
  }

  callAssist(
    assist: AssistId,
    skaters: SkaterEntity[],
  ): { ok: boolean; message: string } {
    const jammer = skaters.find(
      (s) => s.team === 'home' && s.identity.role === 'jammer' && !s.inBox && !s.fouledOut,
    );
    if (!jammer) {
      return { ok: false, message: 'Assists need your jammer on the track.' };
    }
    if (this.assistCooldown[assist] > 0) {
      return { ok: false, message: `${assist.toUpperCase()} is still resetting.` };
    }

    const helpers = skaters.filter(
      (s) =>
        s.team === 'home' &&
        s.identity.role !== 'jammer' &&
        !s.identity.isUser &&
        !s.inBox &&
        !s.fouledOut,
    );
    if (helpers.length === 0) {
      return { ok: false, message: 'No teammates free to run that assist.' };
    }

    if (assist === 'whip') {
      const helper = helpers
        .slice()
        .sort((a, b) => a.position.distanceTo(jammer.position) - b.position.distanceTo(jammer.position))[0];
      if (!helper || helper.position.distanceTo(jammer.position) > 4.6) {
        return { ok: false, message: 'Get a teammate close for a whip.' };
      }
      this.activeAssist = 'whip';
      this.assistTimer = 1.15;
      this.assistElapsed = 0;
      this.whipHelperId = helper.id;
      this.assistCooldown.whip = 4.6;
      jammer.whipBoostTimer = WHIP_BOOST_SECONDS;
      applyWhipBoost(jammer, 0);
      helper.pose = 'hit';
      helper.hitActiveTimer = 0.28;
      return { ok: true, message: `5 WHIP — ${helper.identity.name} swings you forward!` };
    }

    if (assist === 'clear') {
      this.activeAssist = 'clear';
      this.assistTimer = 4.0;
      this.assistElapsed = 0;
      this.whipHelperId = null;
      this.goatTargetId = null;
      this.assistCooldown.clear = 6.5;
      return { ok: true, message: '6 CLEAR — Offense opens a hole!' };
    }

    const goat = this.pickGoat(skaters);
    if (!goat) {
      return { ok: false, message: 'No opposing blocker to goat.' };
    }
    this.activeAssist = 'goat';
    this.assistTimer = 5.4;
    this.assistElapsed = 0;
    this.whipHelperId = null;
    this.goatTargetId = goat.id;
    this.assistCooldown.goat = 7.2;
    return { ok: true, message: `7 GOAT — Hold ${goat.identity.name} and weave!` };
  }

  private clearAssist(): void {
    this.activeAssist = null;
    this.assistTimer = 0;
    this.assistElapsed = 0;
    this.whipHelperId = null;
    this.goatTargetId = null;
    this.assistCooldown.whip = 0;
    this.assistCooldown.clear = 0;
    this.assistCooldown.goat = 0;
  }

  private pickGoat(skaters: SkaterEntity[]): SkaterEntity | null {
    const away = skaters.filter(
      (s) => s.team === 'away' && s.identity.role !== 'jammer' && !s.inBox && !s.fouledOut,
    );
    if (away.length === 0) return null;
    return away.find((s) => s.identity.role === 'pivot') ?? away[0];
  }

  dispose(): void {
    this.disposed = true;
    this.jammerAbort?.abort();
    this.awayDefAbort?.abort();
    this.refFlowAbort?.abort();
    for (const ctrl of this.refIncidentAborts) {
      ctrl.abort();
    }
    this.refIncidentAborts.clear();
    this.coachAbort?.abort();
    this.homeAutoAbort?.abort();
    this.cancelCoachSpeech();
  }

  /**
   * Event-triggered async Referee Jev incident review.
   * Runs per-incident concurrently so newer incidents NEVER abort active reviews.
   * Falls back deterministically if Jev errors, 403s, times out, or returns null.
   */
  submitRefereeIncident(
    incident: RefereeIncidentDetails,
    ctx: RefereeContextSnapshot,
    onVerdict: (result: RefereeJevResult) => void,
    options?: { updateStatusLabel?: boolean },
  ): void {
    if (this.disposed) return;

    // Cancel only a stale low-priority flow check; NEVER abort active incident reviews.
    if (this.refFlowInFlight && this.refFlowAbort) {
      this.refFlowAbort.abort();
      this.refFlowAbort = null;
      this.refFlowInFlight = false;
    }

    const state: RefereeJevState = {
      review_kind: 'incident',
      incident,
      track_state: this.buildTrackState(ctx),
    };

    const abort = new AbortController();
    let timedOut = false;
    let settled = false;
    this.refIncidentAborts.add(abort);

    const timer = window.setTimeout(() => {
      if (settled || this.disposed || abort.signal.aborted) return;
      timedOut = true;
      abort.abort();
      this.refIncidentAborts.delete(abort);
      settled = true;
      const fallback = fallbackRefereeDecision(state);
      this.refWatchFocus = fallback.watchFocus;
      this.refereeStatus = {
        ...this.refereeStatus,
        status: 'error',
        label: `${fallback.label} (Local)`,
        lastError: `Referee Jev timeout (${REF_JEV_TIMEOUT_MS}ms)`,
      };
      if (fallback.packCallout && this.packCalloutCooldown <= 0) {
        this.pendingPackCallout = fallback.packCallout;
        this.packCalloutCooldown = 8.0;
      }
      onVerdict(fallback);
    }, REF_JEV_TIMEOUT_MS);

    if (options?.updateStatusLabel !== false) {
      this.refereeStatus = {
        ...this.refereeStatus,
        status: this.refereeStatus.calls > 0 ? this.refereeStatus.status : 'connecting',
        label: incident.incident_type === 'contact' ? 'Reviewing Hit…' : 'Reviewing Landing…',
      };
    }

    void queryRefereeJev(state, { signal: abort.signal })
      .then((result) => {
        if (settled || this.disposed || abort.signal.aborted) return;
        settled = true;
        window.clearTimeout(timer);
        this.refIncidentAborts.delete(abort);
        const resolved = result ?? fallbackRefereeDecision(state);
        this.refWatchFocus = resolved.watchFocus;
        this.refereeStatus = {
          status: result ? 'live' : 'error',
          label: result ? resolved.label : `${resolved.label} (Local)`,
          latencyMs: result ? resolved.latencyMs : null,
          calls: this.refereeStatus.calls + (result ? 1 : 0),
          lastError: result ? null : 'Empty Jev referee response',
        };
        if (resolved.packCallout && this.packCalloutCooldown <= 0) {
          this.pendingPackCallout = resolved.packCallout;
          this.packCalloutCooldown = 8.0;
        }
        onVerdict(resolved);
      })
      .catch((err: unknown) => {
        if (settled || this.disposed || (abort.signal.aborted && !timedOut)) return;
        settled = true;
        window.clearTimeout(timer);
        this.refIncidentAborts.delete(abort);
        const msg = err instanceof Error ? err.message : String(err);
        const fallback = fallbackRefereeDecision(state);
        this.refWatchFocus = fallback.watchFocus;
        this.refereeStatus = {
          ...this.refereeStatus,
          status: 'error',
          label: `${fallback.label} (Local)`,
          lastError: msg,
        };
        if (fallback.packCallout && this.packCalloutCooldown <= 0) {
          this.pendingPackCallout = fallback.packCallout;
          this.packCalloutCooldown = 8.0;
        }
        onVerdict(fallback);
      });
  }

  /**
   * Immediately reflects a Cut-Track penalty call on the Referee Jev HUD and fires
   * a non-aborting async Jev incident confirmation with the exact passed-while-OOB count.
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
      { updateStatusLabel: false },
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
        score_diff_away_minus_home: awayScore - homeScore,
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
        if (!jammer.inBox && !jammer.fouledOut && jammer.stumbleTimer <= 0) {
          jammer.aiLateralBias = result.targetLateralM;
          if (result.callOff && jammer.isLead && !homeJammerInBox && !this.powerJamRecovery) {
            this.pendingAwayCallOff = true;
            jammer.callOffTimer = 1.4;
          } else if (result.maneuver === 'slice_juke') {
            this.tryAiJuke(jammer, Math.sign(result.targetLateralM - jammer.coords.lateral) || 1);
          } else if (result.maneuver === 'mohawk_spin') {
            this.tryAiSpin(jammer);
          } else if (result.maneuver === 'apex_jump') {
            this.tryAiApexJump(jammer);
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
    if (this.disposed || this.refFlowInFlight || this.refIncidentAborts.size > 0) return;
    const abort = new AbortController();
    let timedOut = false;
    let settled = false;
    this.refFlowAbort = abort;
    this.refFlowInFlight = true;
    if (this.refereeStatus.status === 'idle') {
      this.refereeStatus = { ...this.refereeStatus, status: 'connecting', label: 'Scanning pack…' };
    }

    const state: RefereeJevState = {
      review_kind: 'flow_check',
      incident: null,
      track_state: this.buildTrackState(ctx),
    };

    const timer = window.setTimeout(() => {
      if (settled || this.disposed) return;
      timedOut = true;
      abort.abort();
      this.refFlowInFlight = false;
      this.refFlowAbort = null;
      settled = true;
      const fallback = fallbackRefereeDecision(state);
      this.refWatchFocus = fallback.watchFocus;
      this.refereeStatus = {
        ...this.refereeStatus,
        status: 'error',
        label: `${fallback.label} (Local)`,
        lastError: `Referee Jev timeout (${REF_JEV_TIMEOUT_MS}ms)`,
      };
      if (fallback.packCallout && this.packCalloutCooldown <= 0) {
        this.pendingPackCallout = fallback.packCallout;
        this.packCalloutCooldown = 8.0;
      }
    }, REF_JEV_TIMEOUT_MS);

    void queryRefereeJev(state, { signal: abort.signal })
      .then((result) => {
        if (settled || this.disposed || abort.signal.aborted) return;
        settled = true;
        window.clearTimeout(timer);
        this.refFlowInFlight = false;
        this.refFlowAbort = null;
        const resolved = result ?? fallbackRefereeDecision(state);
        this.refWatchFocus = resolved.watchFocus;
        this.refereeStatus = {
          status: result ? 'live' : 'error',
          label: result ? resolved.label : `${resolved.label} (Local)`,
          latencyMs: result ? resolved.latencyMs : null,
          calls: this.refereeStatus.calls + (result ? 1 : 0),
          lastError: result ? null : 'Empty Jev referee response',
        };
        if (resolved.packCallout && this.packCalloutCooldown <= 0) {
          this.pendingPackCallout = resolved.packCallout;
          this.packCalloutCooldown = 8.0;
        }
      })
      .catch((err: unknown) => {
        if (settled || this.disposed || (abort.signal.aborted && !timedOut)) return;
        settled = true;
        window.clearTimeout(timer);
        this.refFlowInFlight = false;
        this.refFlowAbort = null;
        const msg = err instanceof Error ? err.message : String(err);
        const fallback = fallbackRefereeDecision(state);
        this.refWatchFocus = fallback.watchFocus;
        this.refereeStatus = {
          ...this.refereeStatus,
          status: 'error',
          label: `${fallback.label} (Local)`,
          lastError: msg,
        };
        if (fallback.packCallout && this.packCalloutCooldown <= 0) {
          this.pendingPackCallout = fallback.packCallout;
          this.packCalloutCooldown = 8.0;
        }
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
        score_diff_home_minus_away: homeScore - awayScore,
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

  private pollAwayDefenseJev(
    homeJammer: SkaterEntity | undefined,
    awayJammer: SkaterEntity | undefined,
    homeBlockers: SkaterEntity[],
    packS: number,
    packFrontS: number,
    jamClock: number,
    awayScore: number,
    homeScore: number,
    leadTeam: 'home' | 'away' | null,
  ): void {
    if (this.disposed || this.awayDefInFlight) return;

    const homeDistBehind = homeJammer
      ? signedTrackDelta(homeJammer.coords.s, packS)
      : 16;
    const homeLat = homeJammer
      ? homeJammer.coords.lateral < -0.55
        ? 'inside_apex'
        : homeJammer.coords.lateral > 0.55
          ? 'outside_rail'
          : 'middle_seam'
      : 'middle_seam';

    const awayBlocked = awayJammer
      ? homeBlockers.some((b) => {
          const ds = signedTrackDelta(awayJammer.coords.s, b.coords.s);
          return ds > 0.2 && ds < 2.35 && Math.abs(b.coords.lateral - awayJammer.coords.lateral) < 0.9;
        })
      : false;
    const awayDistBehind = awayJammer ? signedTrackDelta(awayJammer.coords.s, packS) : 0;

    // Frame the shared defense schema from Away's perspective:
    // opposing threat = Home Jammer, own jammer = Away Jammer, diff = away - home.
    const state: HomeDefenseJevState = {
      jam_situation: {
        jam_clock_sec: Number(jamClock.toFixed(1)),
        home_is_lead: leadTeam === 'away',
        away_is_lead: leadTeam === 'home',
        score_diff_home_minus_away: awayScore - homeScore,
        home_jammer_in_box: Boolean(awayJammer?.inBox),
        away_jammer_in_box: Boolean(homeJammer?.inBox),
        current_home_formation: this.awayFormation,
      },
      away_jammer_threat: {
        in_pack: Boolean(homeJammer && !homeJammer.inBox && Math.abs(homeDistBehind) < 4.5),
        distance_behind_pack_m: Number(homeDistBehind.toFixed(2)),
        speed_mps: homeJammer ? Number(Math.hypot(homeJammer.velocity.x, homeJammer.velocity.z).toFixed(2)) : 0,
        lane: homeLat,
      },
      home_jammer_status: {
        in_pack: Boolean(awayJammer && !awayJammer.inBox && Math.abs(awayDistBehind) < 4.5),
        blocked_ahead: awayBlocked,
        distance_behind_pack_m: Number(signedTrackDelta(awayJammer?.coords.s ?? packS, packFrontS).toFixed(2)),
        stamina_pct: awayJammer ? Math.round((awayJammer.stamina / awayJammer.maxStamina) * 100) : 100,
      },
    };

    const abort = new AbortController();
    this.awayDefAbort = abort;
    this.awayDefInFlight = true;
    if (this.awayDefStatus.status === 'idle') {
      this.awayDefStatus = { ...this.awayDefStatus, status: 'connecting', label: 'Reading jam…' };
    }

    void queryAwayDefenseJev(state, { signal: abort.signal })
      .then((result) => {
        if (this.disposed || abort.signal.aborted) return;
        this.awayDefInFlight = false;
        this.awayDefAbort = null;
        this.awayFormation = result.formation;
        this.awayDefStatus = {
          status: 'live',
          label: result.label,
          latencyMs: result.latencyMs,
          calls: this.awayDefStatus.calls + 1,
          lastError: null,
        };
      })
      .catch((err: unknown) => {
        if (this.disposed || abort.signal.aborted) return;
        this.awayDefInFlight = false;
        this.awayDefAbort = null;
        const msg = err instanceof Error ? err.message : String(err);
        this.awayDefStatus = {
          ...this.awayDefStatus,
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
        score_diff_home_minus_away: homeScore - awayScore,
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
        score_diff_away_minus_home: homeScore - awayScore,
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

        if (!homeJammer.inBox && !homeJammer.fouledOut && homeJammer.stumbleTimer <= 0) {
          homeJammer.aiLateralBias = result.targetLateralM;
          if (result.callOff && homeJammer.isLead && !awayJammerInBox && !this.powerJamRecovery) {
            this.pendingHomeCallOff = true;
            homeJammer.callOffTimer = 1.4;
          } else if (result.maneuver === 'slice_juke') {
            this.tryAiJuke(homeJammer, Math.sign(result.targetLateralM - homeJammer.coords.lateral) || 1);
          } else if (result.maneuver === 'mohawk_spin') {
            this.tryAiSpin(homeJammer);
          } else if (result.maneuver === 'apex_jump') {
            this.tryAiApexJump(homeJammer);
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
    this.assistCooldown.whip = Math.max(0, this.assistCooldown.whip - safeDt);
    this.assistCooldown.clear = Math.max(0, this.assistCooldown.clear - safeDt);
    this.assistCooldown.goat = Math.max(0, this.assistCooldown.goat - safeDt);
    if (this.assistTimer > 0) {
      this.assistTimer = Math.max(0, this.assistTimer - safeDt);
      this.assistElapsed += safeDt;
      if (this.assistTimer <= 0) {
        this.activeAssist = null;
        this.whipHelperId = null;
        this.goatTargetId = null;
      }
    }
    const hits: AiHitEvent[] = [];
    const aiLandings: SkaterEntity[] = [];
    const awayCallOffRequested = this.pendingAwayCallOff;
    this.pendingAwayCallOff = false;
    const homeCallOffRequested = this.pendingHomeCallOff;
    this.pendingHomeCallOff = false;
    const jevHomeFormation = this.pendingJevHomeFormation;
    this.pendingJevHomeFormation = undefined;

    this.packCalloutCooldown = Math.max(0, this.packCalloutCooldown - safeDt);
    const packCallout = this.pendingPackCallout;
    this.pendingPackCallout = null;

    const homeBlockers = skaters.filter(
      (s) => s.team === 'home' && s.identity.role !== 'jammer' && !s.inBox && !s.fouledOut,
    );
    // Opponents must see the player pivot, but she doesn't occupy an AI slot.
    const homeFormationSkaters = homeBlockers.filter((s) => !s.identity.isUser);
    const awayBlockers = skaters.filter(
      (s) => s.team === 'away' && s.identity.role !== 'jammer' && !s.inBox && !s.fouledOut,
    );
    const userJammer =
      skaters.find((s) => s.identity.isUser && !s.fouledOut) ??
      skaters.find((s) => s.team === 'home' && s.identity.role === 'jammer' && !s.fouledOut);
    const awayJammer = skaters.find((s) => s.team === 'away' && s.identity.role === 'jammer' && !s.fouledOut);
    const homeJammer = skaters.find((s) => s.team === 'home' && s.identity.role === 'jammer' && !s.fouledOut);

    // Don't end a power jam on the very frame a jammer gets control back.
    this.powerJamRecovery = homeJammer?.inBox || awayJammer?.inBox
      ? 5 : Math.max(0, this.powerJamRecovery - safeDt);

    if (isPlaying) {
      // Schedule Away Defense Jev decisions (replaces random formation cycling!)
      this.awayDefPollTimer -= safeDt;
      if (this.awayDefPollTimer <= 0 && !this.awayDefInFlight) {
        this.awayDefPollTimer = 2.1;
        this.pollAwayDefenseJev(
          homeJammer,
          awayJammer,
          homeBlockers,
          packS,
          packFrontS,
          jamClock,
          awayScore,
          homeScore,
          leadTeam,
        );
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

      // Schedule Referee Jev periodic flow checks (every 2.2s when no flow check or incident is in flight)
      this.refPollTimer -= safeDt;
      if (this.refPollTimer <= 0 && !this.refFlowInFlight && this.refIncidentAborts.size === 0) {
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
      sk.hitRecoveryTimer = Math.max(0, sk.hitRecoveryTimer - safeDt);
      sk.aiCooldown = Math.max(0, sk.aiCooldown - safeDt);

      // Seated / fouled out / traveling to Penalty Box
      if (sk.inBox || sk.fouledOut) {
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
          sk.position.lerp(getPenaltyBoxSitPosition(seat), 1 - Math.exp(-9 * safeDt));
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

      // Gravity/landing physics for jumping AI skaters (e.g. Jammer apex jump)
      if (!sk.grounded) {
        sk.velocity.y -= GRAVITY * safeDt;
        sk.position.y += sk.velocity.y * safeDt;

        const midCoords = worldToTrackCoords(sk.position.x, sk.position.z);
        if (sk.hadApexTakeoff && !midCoords.inBounds && midCoords.lateral < 0) {
          sk.wentOverInfieldInAir = true;
        }

        if (sk.position.y <= 0) {
          sk.position.y = 0;
          sk.velocity.y = 0;
          sk.grounded = true;
          aiLandings.push(sk);
          this.particles.emitSkateDust(sk.position, sk.velocity, 0.7);
        }
      }

      if (sk.stumbleTimer > 0) {
        sk.velocity.x *= Math.exp(-3.5 * safeDt);
        sk.velocity.z *= Math.exp(-3.5 * safeDt);
        sk.position.x += sk.velocity.x * safeDt;
        sk.position.z += sk.velocity.z * safeDt;
        clampToArena(sk.position, sk.velocity);
        keepOutsidePenaltyBox(sk);
        sk.pose = 'stumble';
        this.applyRigSync(sk, safeDt);
        continue;
      }

      if (sk.identity.role === 'jammer') {
        const opposingBlockers = sk.team === 'away' ? homeBlockers : awayBlockers;
        const oppJammerInBox = sk.team === 'away' ? Boolean(homeJammer?.inBox) : Boolean(awayJammer?.inBox);
        const useJev =
          sk.team === 'away'
            ? this.jammerDecision !== null
            : controlMode === 'defense' && this.homeJammerDecision !== null;
        const decision = sk.team === 'away' ? this.jammerDecision : this.homeJammerDecision;
        this.updateJammerAi(
          sk,
          opposingBlockers,
          packS,
          safeDt,
          useJev ? decision : null,
          oppJammerInBox,
          jamClock,
          sk.team === 'away' ? awayJamScore : homeJamScore,
          sk.team === 'away' ? awayScore - homeScore : homeScore - awayScore,
        );
        if (sk.team === 'home') applyWhipBoost(sk, safeDt);
      } else {
        // Blocker / Pivot AI
        const isHome = sk.team === 'home';
        const squad = isHome ? homeFormationSkaters : awayBlockers;
        const idx = squad.indexOf(sk);
        const formation = isHome ? homeFormation : this.awayFormation;
        const oppJammer = isHome ? awayJammer : homeJammer;
        const allyJammer = isHome ? homeJammer : awayJammer;

        const slot = this.computeBlockerSlot(
          formation,
          idx < 0 ? 0 : idx,
          squad.length,
          packS,
          packValid,
          isHome,
          oppJammer,
          allyJammer,
          sk,
          skaters,
        );

        let maxSpd = formation === 'sweep' && isHome ? 6.6 : oppJammer ? 6.2 : 5.4;
        if (isHome && this.activeAssist && this.assistTimer > 0) {
          const assistSlot = this.computeAssistSlot(
            sk,
            idx < 0 ? 0 : idx,
            squad,
            allyJammer,
            skaters,
          );
          if (assistSlot) {
            slot.s = assistSlot.s;
            slot.lateral = assistSlot.lateral;
            maxSpd = assistSlot.maxSpd;
          }
        }
        this.steerAlongTrack(sk, slot.s, slot.lateral, maxSpd, safeDt);

        // Attempt readable legal hip checks against the opposing jammer OR nearby opposing blockers.
        // Only initiate when legally in bounds, in play, moving CCW, and NOT stumbling.
        if (
          packValid && !sk.boxQueued &&
          sk.cooldowns.block <= 0 &&
          sk.aiCooldown <= 0 &&
          sk.coords.inBounds &&
          sk.outOfPlayTimer <= 0 &&
          sk.reverseTimer <= 0 &&
          sk.stumbleTimer <= 0
        ) {
          let hitTarget: SkaterEntity | null = null;
          let bestDist = Infinity;

          // Challenge the jammer or clear a teammate's path, not every passing blocker.
          const allyGap = allyJammer && !allyJammer.inBox ? signedTrackDelta(allyJammer.coords.s, sk.coords.s) : 0;
          const clearingLane =
            (allyJammer && allyGap > 0 && allyGap < 3.5) ||
            (isHome && this.activeAssist === 'clear' && this.assistTimer > 0);
          for (const opp of skaters) {
            if (opp.team === sk.team || opp.inBox || opp.fouledOut) continue;
            if (!opp.coords.inBounds || opp.stumbleTimer > 0 || opp.hitRecoveryTimer > 0) continue;
            if (opp.identity.role !== 'jammer' &&
                (!clearingLane || !allyJammer || Math.abs(opp.coords.lateral - allyJammer.coords.lateral) > 0.9)) continue;
            if (opp.evadeTimer > 0 || opp.spinTimer > 0 || !opp.grounded) continue;
            const dxC = opp.position.x - sk.position.x;
            const dzC = opp.position.z - sk.position.z;
            const d = Math.hypot(dxC, dzC);
            const range =
              opp.identity.role === 'jammer'
                ? opp.identity.isUser
                  ? 1.45
                  : 1.55
                : 1.25;
            if (d >= range) continue;

            // Skip targets facing directly away so AI blockers don't intentionally throw back blocks
            const invD = 1 / Math.max(0.01, d);
            const approachDotCand =
              dxC * invD * Math.sin(opp.yaw) + dzC * invD * Math.cos(opp.yaw);
            if (approachDotCand > 0.62) continue;

            // Prioritize opposing jammer if in range, otherwise closest opposing blocker
            const score = opp.identity.role === 'jammer' ? d - 0.8 : d;
            if (score < bestDist) {
              bestDist = score;
              hitTarget = opp;
            }
          }

          if (hitTarget) {
            sk.cooldowns.block =
              hitTarget.identity.role === 'jammer'
                ? 2.6 + Math.random() * 1.4
                : 4.2 + Math.random() * 1.8;
            sk.aiCooldown = 1.2;
            sk.hitActiveTimer = 0.28;

            const dx = hitTarget.position.x - sk.position.x;
            const dz = hitTarget.position.z - sk.position.z;
            const d = Math.max(0.01, Math.hypot(dx, dz));
            const nx = dx / d;
            const nz = dz / d;

            const attackerSpd = Math.hypot(sk.velocity.x, sk.velocity.z);
            const relClosing =
              (sk.velocity.x - hitTarget.velocity.x) * nx +
              (sk.velocity.z - hitTarget.velocity.z) * nz;
            const isHeavy = relClosing > 5.2 || attackerSpd > 6.4;

            const push = isHeavy ? 6.5 : 4.2;
            hitTarget.velocity.x += nx * push;
            hitTarget.velocity.z += nz * push;
            hitTarget.stumbleTimer = isHeavy ? 0.4 : 0.22;
            hitTarget.hitRecoveryTimer = 0.5;
            hitTarget.rig.recoil(nx, nz, isHeavy ? 'heavy' : 'light');

            const contact = new THREE.Vector3(
              (sk.position.x + hitTarget.position.x) * 0.5,
              1.0,
              (sk.position.z + hitTarget.position.z) * 0.5,
            );
            this.tempNormal.set(nx, 0.2, nz).normalize();
            this.particles.emitImpactSparks(contact, this.tempNormal, isHeavy ? 1.15 : 0.8);
            if (hitTarget.identity.isUser) {
              this.sound.play(isHeavy ? 'hit_heavy' : 'hit_light', 0.9);
            }

            const oppFwdX = Math.sin(hitTarget.yaw);
            const oppFwdZ = Math.cos(hitTarget.yaw);
            const approachDotIntoBack = nx * oppFwdX + nz * oppFwdZ;
            const isBackBlock = approachDotIntoBack > 0.72 && d > 0.3;
            const skTan = getTrackTangent(sk.coords.s, this.tempTangent);
            const isDirectionFoul =
              sk.reverseTimer >= 0.8 &&
              sk.stumbleTimer <= 0 &&
              attackerSpd > 1.8 &&
              (sk.velocity.x * skTan.x + sk.velocity.z * skTan.z) / attackerSpd < -0.65;

            hits.push({
              attacker: sk,
              target: hitTarget,
              approachDotIntoBack,
              isBackBlock,
              isOobBlock: !sk.coords.inBounds && sk.coords.distOutside > 0.25,
              isDirectionFoul,
              isHeavy,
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

    // Update 2 Zebra Referees — BOTH positioned inside the infield (authentic WFTDA placement,
    // completely clear of the outside penalty box!) and steered by Referee Jev's watch focus.
    for (const ref of refs) {
      ref.signalTimer = Math.max(0, ref.signalTimer - safeDt);
      if (ref.signalTimer <= 0) ref.signal = 'none';

      let targetS = packS;
      let lateral = -3.85;
      if (ref.kind === 'inside_pack') {
        if (this.refWatchFocus === 'pack_front') targetS = packFrontS;
        else if (this.refWatchFocus === 'pack_rear') targetS = packRearS;
        else if (this.refWatchFocus === 'away_jammer' && awayJammer && !awayJammer.inBox) {
          targetS = awayJammer.coords.s;
        } else {
          targetS = packS;
        }
      } else {
        lateral = -2.75;
        if (this.refWatchFocus === 'away_jammer' && awayJammer && !awayJammer.inBox) {
          targetS = awayJammer.coords.s;
        } else if (homeJammer && !homeJammer.inBox) {
          targetS = homeJammer.coords.s;
        } else if (awayJammer && !awayJammer.inBox) {
          targetS = awayJammer.coords.s;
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

    return {
      hits,
      aiLandings,
      awayCallOffRequested: awayCallOffRequested && this.powerJamRecovery === 0,
      homeCallOffRequested: homeCallOffRequested && this.powerJamRecovery === 0,
      jevHomeFormation,
      packCallout,
    };
  }

  private tryAiJuke(sk: SkaterEntity, strafeDir: number): boolean {
    if (sk.cooldowns.juke > 0 || sk.stumbleTimer > 0 || sk.stamina < 12) return false;
    sk.cooldowns.juke = COOLDOWN_JUKE;
    sk.evadeTimer = 0.36;
    sk.stamina = Math.max(0, sk.stamina - 12);
    const tan = getTrackTangent(sk.coords.s, this.tempTangent);
    const out = getTrackOutwardNormal(sk.coords.s, this.tempOutNormal);
    const dir = strafeDir < 0 ? -1 : 1;
    sk.velocity.x = sk.velocity.x * 0.6 + out.x * dir * 7.8 + tan.x * 2.2;
    sk.velocity.z = sk.velocity.z * 0.6 + out.z * dir * 7.8 + tan.z * 2.2;
    this.particles.emitBurst(
      this.tempTarget.set(sk.position.x, sk.position.y + 0.15, sk.position.z),
      '#fbbf24',
      8,
      3.0,
      0.8,
      0.1,
      0.32,
    );
    return true;
  }

  private tryAiSpin(sk: SkaterEntity): boolean {
    if (sk.cooldowns.spin > 0 || sk.stumbleTimer > 0 || sk.stamina < 14) return false;
    sk.cooldowns.spin = COOLDOWN_SPIN;
    sk.spinTimer = 0.44;
    sk.evadeTimer = Math.max(sk.evadeTimer, 0.32);
    sk.stamina = Math.max(0, sk.stamina - 14);
    const tan = getTrackTangent(sk.coords.s, this.tempTangent);
    const spd = Math.hypot(sk.velocity.x, sk.velocity.z);
    sk.velocity.x = tan.x * Math.max(spd, 8.8);
    sk.velocity.z = tan.z * Math.max(spd, 8.8);
    this.particles.emitBurst(
      this.tempTarget.set(sk.position.x, sk.position.y + 0.7, sk.position.z),
      '#fda4af',
      10,
      3.4,
      1.0,
      0.1,
      0.34,
    );
    return true;
  }

  private tryAiApexJump(sk: SkaterEntity): boolean {
    if (
      !sk.grounded ||
      sk.cooldowns.jump > 0 ||
      sk.stumbleTimer > 0 ||
      !sk.coords.isApexZone ||
      !sk.coords.inBounds ||
      sk.coords.lateral >= 0.35
    ) {
      return false;
    }
    sk.cooldowns.jump = COOLDOWN_JUMP;
    sk.grounded = false;
    sk.velocity.y = APEX_JUMP_SPEED;
    sk.hadApexTakeoff = true;
    sk.apexTakeoffS = sk.coords.s;
    sk.apexTakeoffUnwrappedS = sk.unwrappedS;
    sk.wentOverInfieldInAir = false;
    // Aim along a chord to an in-bounds landing. Launching straight along the
    // tangent carried the jammer off the outside rail on almost every turn.
    const flight = 2 * APEX_JUMP_SPEED / GRAVITY;
    const landing = trackToWorld(sk.coords.s + (sk.isSprinting ? 6.8 : 5.6), -0.65, this.tempTarget);
    sk.velocity.x = (landing.x - sk.position.x) / flight;
    sk.velocity.z = (landing.z - sk.position.z) / flight;
    this.particles.emitSkateDust(sk.position, sk.velocity, 1.0);
    return true;
  }

  private computeAssistSlot(
    sk: SkaterEntity,
    idx: number,
    squad: SkaterEntity[],
    allyJammer: SkaterEntity | undefined,
    allSkaters: SkaterEntity[],
  ): { s: number; lateral: number; maxSpd: number } | null {
    if (!this.activeAssist || this.assistTimer <= 0) return null;

    if (this.activeAssist === 'whip') {
      if (sk.id !== this.whipHelperId || !allyJammer || allyJammer.inBox) return null;
      return {
        s: wrapS(allyJammer.coords.s - 0.35),
        lateral: allyJammer.coords.lateral,
        maxSpd: 8.4,
      };
    }

    if (this.activeAssist === 'clear') {
      if (!allyJammer || allyJammer.inBox) return null;
      const threats = allSkaters
        .filter((opp) => {
          if (opp.team === 'home' || opp.inBox || opp.fouledOut || opp.identity.role === 'jammer') {
            return false;
          }
          const ahead = signedTrackDelta(allyJammer.coords.s, opp.coords.s);
          return ahead > -0.4 && ahead < 5.2;
        })
        .sort(
          (a, b) =>
            Math.abs(a.coords.lateral - allyJammer.coords.lateral) -
            Math.abs(b.coords.lateral - allyJammer.coords.lateral),
        );
      const target = threats[idx] ?? threats[0];
      if (!target) {
        return {
          s: wrapS(allyJammer.coords.s + 1.6),
          lateral: allyJammer.coords.lateral + (idx - (squad.length - 1) * 0.5) * 0.7,
          maxSpd: 7.4,
        };
      }
      const side = idx % 2 === 0 ? -0.55 : 0.55;
      return {
        s: wrapS(target.coords.s + 0.15),
        lateral: THREE.MathUtils.clamp(target.coords.lateral + side, -1.4, 1.4),
        maxSpd: 7.6,
      };
    }

    const goat = allSkaters.find((s) => s.id === this.goatTargetId && !s.inBox && !s.fouledOut);
    if (!goat) return null;
    const weave = Math.sin(this.assistElapsed * 3.4);
    if (idx === squad.length - 1 && allyJammer && !allyJammer.inBox) {
      return {
        s: wrapS(allyJammer.coords.s + 0.9),
        lateral: THREE.MathUtils.clamp(-allyJammer.coords.lateral + weave * 0.55, -1.35, 1.35),
        maxSpd: 7.2,
      };
    }
    const holdLat = idx === 0 ? 0 : idx === 1 ? -0.82 : 0.82;
    const holdS = idx === 0 ? -0.55 : 0.12;
    return {
      s: wrapS(goat.coords.s + holdS),
      lateral: THREE.MathUtils.clamp(goat.coords.lateral + holdLat, -1.4, 1.4),
      maxSpd: 4.4,
    };
  }

  private computeBlockerSlot(
    formation: FormationId,
    idx: number,
    count: number,
    packS: number,
    packValid: boolean,
    isHome: boolean,
    oppJammer: SkaterEntity | undefined,
    allyJammer: SkaterEntity | undefined,
    sk: SkaterEntity,
    allSkaters: SkaterEntity[],
  ): { s: number; lateral: number } {
    // When NO PACK, actively converge on the mean blocker position to reform immediately
    if (!packValid) {
      const activeBlockers = allSkaters.filter(
        (b) => !b.inBox && !b.fouledOut && b.identity.role !== 'jammer' && b.coords.inBounds,
      );
      let reformS = packS;
      if (activeBlockers.length > 0) {
        let sumDelta = 0;
        for (const b of activeBlockers) {
          sumDelta += signedTrackDelta(packS, b.coords.s);
        }
        reformS = wrapS(packS + sumDelta / activeBlockers.length);
      }
      const center = (count - 1) * 0.5;
      const spread = 0.88;
      const slotLat = Math.max(-1.1, Math.min(1.1, (idx - center) * spread));
      return {
        s: wrapS(reformS + (isHome ? -0.55 : 0.55)),
        lateral: slotLat,
      };
    }

    // If out of play or drifting near the engagement zone edge, sprint back to the pack
    const distFromPack = Math.abs(signedTrackDelta(packS, sk.coords.s));
    if (sk.outOfPlayTimer > 0 || distFromPack > 5.2) {
      const center = (count - 1) * 0.5;
      return {
        s: packS,
        lateral: Math.max(-1.0, Math.min(1.0, (idx - center) * 0.85)),
      };
    }

    // Keep Home and Away walls tightly linked (1.7m separation < 3.048m PACK_PROXIMITY_M)
    const teamOffsetS = isHome ? -0.85 : 0.85;
    const anchorS = wrapS(packS + teamOffsetS);
    const jamLat =
      oppJammer && !oppJammer.inBox ? Math.max(-1.4, Math.min(1.4, oppJammer.coords.lateral)) : 0;

    let slotS = anchorS;
    let slotLat = 0;

    if (formation === 'wall') {
      const spread = 0.98;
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
        const support = allyJammer && !allyJammer.inBox ? allyJammer : null;
        const gap = support ? signedTrackDelta(packS, support.coords.s) : 0;
        slotS = wrapS(packS + THREE.MathUtils.clamp(gap + 1.6, -1.9, 1.9));
        slotLat = support ? -Math.sign(support.coords.lateral || 1) * 0.85 : 1.05;
      }
    } else if (formation === 'bridge') {
      // Compact bridge spanning ~2.5m so it stays linked inside 3.048m pack proximity
      if (idx < 2) {
        slotS = wrapS(packS + (isHome ? -1.35 : 1.35));
        slotLat = idx === 0 ? -0.75 : 0.75;
      } else {
        slotS = wrapS(packS + (isHome ? 1.15 : -1.15));
        slotLat = (idx === 2 ? -0.85 : 0.85) + jamLat * 0.3;
      }
    } else {
      // Sweep across the threat when short-handed; never chase a boxed or distant jammer.
      const supportGap = allyJammer && !allyJammer.inBox ? signedTrackDelta(packS, allyJammer.coords.s) : 0;
      const sweep = THREE.MathUtils.clamp(supportGap + 1.5, -1.4, 1.4);
      slotS = wrapS(packS + sweep + (idx % 2) - 0.5);
      slotLat = idx < 2 ? -1.1 + idx * 0.65 : 0.5 + (idx - 2) * 0.65;
    }

    // Safety clamp keeping every blocker slot comfortably inside the 20 ft (6.096 m) engagement zone
    const finalDelta = Math.max(-4.6, Math.min(4.6, signedTrackDelta(packS, slotS)));
    slotS = wrapS(packS + finalDelta);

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
    opposingBlockers: SkaterEntity[],
    packS: number,
    dt: number,
    jev: AwayJammerDecision | null,
    oppJammerInBox: boolean,
    jamClock: number,
    jamScore: number,
    scoreDiff: number,
  ): void {
    const nearPack = Math.abs(signedTrackDelta(jammer.coords.s, packS)) < 7.0;
    let targetLat: number;
    let wantSprint: boolean;

    if (jev) {
      targetLat = jev.targetLateralM;
      wantSprint = jev.sprint;
    } else {
      // Capable offline/fallback heuristic: weave around blockers, use juke/spin/apex jump,
      // and call off tactically when Lead + ahead (never throwing away a Power Jam).
      const candidates = [-1.35, -0.68, 0, 0.68, 1.35];
      let bestLat = jammer.coords.isTurn ? -1.1 : jammer.aiLateralBias;
      let bestScore = -Infinity;

      for (const lat of candidates) {
        let minClear = 4.5;
        for (const b of opposingBlockers) {
          const ds = signedTrackDelta(jammer.coords.s, b.coords.s);
          if (ds > -0.5 && ds < 4.8) {
            const metric = Math.abs(lat - b.coords.lateral) + Math.max(0, ds - 0.8) * 0.28;
            if (metric < minClear) minClear = metric;
          }
        }
        const insideBonus = jammer.coords.isTurn ? -lat * 0.14 : 0;
        const stayBonus = -Math.abs(lat - jammer.coords.lateral) * 0.06;
        const total = minClear + insideBonus + stayBonus;
        if (total > bestScore) {
          bestScore = total;
          bestLat = lat;
        }
      }

      targetLat = bestLat;
      jammer.aiLateralBias = bestLat;

      const blockedClose = opposingBlockers.some((b) => {
        const ds = signedTrackDelta(jammer.coords.s, b.coords.s);
        return ds > 0.15 && ds < 2.2 && Math.abs(b.coords.lateral - jammer.coords.lateral) < 0.85;
      });
      wantSprint = jammer.stamina > 25 && (!blockedClose || bestScore > 1.25);

      if (jammer.grounded && jammer.stumbleTimer <= 0) {
        if (nearPack && jammer.coords.isApexZone && jammer.coords.inBounds && jammer.coords.lateral < 0.35) {
          this.tryAiApexJump(jammer);
        } else if (blockedClose) {
          if (bestScore >= 0.95) {
            this.tryAiJuke(jammer, Math.sign(bestLat - jammer.coords.lateral) || 1);
          } else {
            this.tryAiSpin(jammer);
          }
        }
      }

      if (
        jammer.isLead &&
        !oppJammerInBox && !this.powerJamRecovery &&
        (jamScore >= 4 || (jamClock < 25 && scoreDiff >= 0) || (jamScore >= 2 && scoreDiff > 6))
      ) {
        if (jammer.team === 'away') this.pendingAwayCallOff = true;
        else this.pendingHomeCallOff = true;
        jammer.callOffTimer = 1.4;
      }
    }

    const lookAheadS = wrapS(jammer.coords.s + 3.4);
    jammer.isSprinting = wantSprint && jammer.stamina > 12;
    if (jammer.isSprinting) {
      jammer.stamina = Math.max(0, jammer.stamina - 16 * dt);
    } else {
      jammer.stamina = Math.min(jammer.maxStamina, jammer.stamina + 20 * dt);
    }

    const targetSpeed = jammer.isSprinting ? (nearPack ? 8.1 : 9.1) : (nearPack ? 6.6 : 7.4);
    if (!jammer.grounded) {
      jammer.position.x += jammer.velocity.x * dt;
      jammer.position.z += jammer.velocity.z * dt;
      clampToArena(jammer.position, jammer.velocity);
      keepOutsidePenaltyBox(jammer);
      return;
    }
    this.steerAlongTrack(jammer, lookAheadS, targetLat, targetSpeed, dt);
  }

  /**
   * Track-locked curved steering: velocity is built in the local (tangent, outwardNormal) frame
   * with strong inward steering near track edges, but NO hard in-bounds teleport clamping —
   * heavy hits can knock AI skaters OOB just like the player!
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

    // A formation slot moves with the pack. Match its pace first, then close the
    // gap. Blockers ahead of their slot coast instead of charging clockwise.
    let vAlong = sk.identity.role === 'jammer'
      ? Math.min(maxSpeed, ds * 2.8)
      : THREE.MathUtils.clamp(PACK_CRUISE_SPEED + ds * 1.6, 0, maxSpeed);
    // Strong inward pull when close to or outside the track edge (replaces teleport clamp)
    const edgeExcess = Math.max(0, Math.abs(c.lateral) - (halfW - 0.25));
    let returnBoost = edgeExcess > 0 ? Math.sign(-c.lateral) * Math.min(3.5, edgeExcess * 4.5) : 0;
    // If bumped OOB with opponents ahead, yield forward speed and re-enter behind them (avoid cut_track)
    if (sk.oobActive && sk.oobAheadIds.size > 0) {
      vAlong = Math.min(vAlong, 0.8);
      returnBoost *= 1.65;
    }
    const vLat = Math.max(-5.8, Math.min(5.8, (clampedLat - c.lateral) * 4.2 + returnBoost));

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
    clampToArena(sk.position, sk.velocity);
    keepOutsidePenaltyBox(sk);
    sk.coords = worldToTrackCoords(sk.position.x, sk.position.z);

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
    case 'out_of_play':
      return 'OUT OF PLAY';
    case 'direction':
      return 'DIRECTION (CLOCKWISE)';
    case 'failure_to_reform':
      return 'FAILURE TO REFORM';
  }
}
