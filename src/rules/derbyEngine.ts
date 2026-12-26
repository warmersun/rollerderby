import type { SkaterEntity } from '../entities/playerController';
import {
  TRACK_CONSTANTS,
  TRACK_LENGTH,
  getPenaltyBoxSeats,
  getPenaltyBoxSitPosition,
  getTrackTangent,
  signedTrackDelta,
  trackToWorld,
  worldToTrackCoords,
  wrapS,
} from '../track/geometry';
import type {
  BoutRoster,
  BoutState,
  FormationId,
  GameMode,
  JamSummary,
  PenaltyType,
  RulesSnapshot,
  TeamSide,
} from '../types';

export const STORAGE_KEY = 'rollerderby_bout_v1';
export const JAM_DURATION_SEC = 120; // 2:00 WFTDA jam
export const PERIOD_DURATION_SEC = 600; // 10:00 period (snappy playable bout)
export const TOTAL_PERIODS = 2;
export const FOUL_OUT_LIMIT = 7;
export const PRE_JAM_COUNTDOWN_SEC = 2.2;
export const PENALTY_BOX_SECONDS = 30.0; // Uniform WFTDA 30s penalty box serve time
const JAMMER_MIN_SWAP_SECONDS = 10.0; // WFTDA jammer box swap minimum serve time
const STAR_PASS_PROXIMITY_M = 1.6;
const OUT_OF_PLAY_WARN_SEC = 2.5;
const OUT_OF_PLAY_PENALTY_SEC = 6.0;
/** Ignore tiny boundary jitter; anything deeper starts a cut-track trip. */
const OUT_OF_BOUNDS_TRACK_M = 0.04;
const REVERSE_SPEED_THRESHOLD = -1.6;
const REVERSE_WARN_SEC = 1.5;
const REVERSE_PENALTY_SEC = 3.2;
const NO_PACK_PENALTY_SEC = 7.0;

export interface PersistentStats {
  apexJumps: number;
  bigHits: number;
  jukesAndSpins: number;
  leadJams: number;
  homePenalties: number;
  awayPenalties: number;
}

export interface SavedSkaterPenalty {
  penaltiesCount: number;
  fouledOut: boolean;
}

export interface SavedBoutData {
  version: 1;
  period: number;
  jamNumber: number;
  boutClock: number;
  homeScore: number;
  awayScore: number;
  roster: BoutRoster;
  userJammerName: string;
  userJammerNumber: string;
  stats: PersistentStats;
  jamHistory: JamSummary[];
  skaterPenalties?: Record<string, SavedSkaterPenalty>;
}

export interface RuleEvent {
  kind:
    | 'lead'
    | 'score'
    | 'apex_jump'
    | 'penalty'
    | 'box_release'
    | 'star_pass'
    | 'calloff'
    | 'jam_end'
    | 'foul_out';
  team?: TeamSide;
  skater?: SkaterEntity;
  points?: number;
  penalty?: PenaltyType;
  penaltyCountPassed?: number;
  message: string;
}

function penaltyLabel(type: PenaltyType): string {
  switch (type) {
    case 'back_block':
      return 'BACK BLOCK';
    case 'cut_track':
      return 'CUT TRACK';
    case 'oob_block':
      return 'OOB BLOCK';
    case 'multiplayer':
      return 'MULTIPLAYER BLOCK';
    case 'out_of_play':
      return 'OUT OF PLAY';
    case 'direction':
      return 'DIRECTION OF GAMEPLAY';
    case 'failure_to_reform':
      return 'FAILURE TO REFORM';
  }
}

export class DerbyEngine {
  mode: GameMode = 'title';
  period = 1;
  jamNumber = 1;
  jamClock = JAM_DURATION_SEC;
  boutClock = PERIOD_DURATION_SEC;
  preJamCountdown = PRE_JAM_COUNTDOWN_SEC;

  homeScore = 0;
  awayScore = 0;
  homeJamScore = 0;
  awayJamScore = 0;
  homeJamPenalties = 0;
  awayJamPenalties = 0;
  homeJamApex = 0;
  homeJamHits = 0;

  leadTeam: TeamSide | null = null;
  powerJamTeam: TeamSide | null = null;
  starPassDone: Record<TeamSide, boolean> = { home: false, away: false };
  initialTripDone: Record<TeamSide, boolean> = { home: false, away: false };
  homeFormation: FormationId = 'wall';
  awayFormation: FormationId = 'wall';

  packValid = true;
  packS = 4.6;
  packFrontS = 7.4;
  packRearS = 2.0;
  packUnwrappedS = 4.6;
  packFrontUnwrappedS = 6.9;
  packRearUnwrappedS = 2.4;

  winner: TeamSide | 'tie' | null = null;
  lastJamSummary: JamSummary | null = null;
  jamHistory: JamSummary[] = [];
  stats: PersistentStats = {
    apexJumps: 0,
    bigHits: 0,
    jukesAndSpins: 0,
    leadJams: 0,
    homePenalties: 0,
    awayPenalties: 0,
  };

  private hasSavedBout = false;
  private simTime = 0;
  private noPackTimer = 0;
  private homeInBoxCount = 0;
  private awayInBoxCount = 0;
  private prevWorldPositions = new Map<string, { x: number; z: number }>();
  private savedPenalties: Record<string, SavedSkaterPenalty> | null = null;
  private emptyTrackLapMarker: Record<TeamSide, number> = { home: 0, away: 0 };

  loadSaved(): SavedBoutData | null {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as SavedBoutData;
      if (!parsed || parsed.version !== 1 || !parsed.roster?.home || !parsed.roster?.away) {
        return null;
      }
      this.period = Math.max(1, Math.min(TOTAL_PERIODS, parsed.period || 1));
      this.jamNumber = Math.max(1, parsed.jamNumber || 1);
      this.boutClock =
        typeof parsed.boutClock === 'number' && parsed.boutClock > 0
          ? parsed.boutClock
          : PERIOD_DURATION_SEC;
      this.homeScore = Math.max(0, parsed.homeScore || 0);
      this.awayScore = Math.max(0, parsed.awayScore || 0);
      this.stats = {
        apexJumps: parsed.stats?.apexJumps || 0,
        bigHits: parsed.stats?.bigHits || 0,
        jukesAndSpins: parsed.stats?.jukesAndSpins || 0,
        leadJams: parsed.stats?.leadJams || 0,
        homePenalties: parsed.stats?.homePenalties || 0,
        awayPenalties: parsed.stats?.awayPenalties || 0,
      };
      this.jamHistory = Array.isArray(parsed.jamHistory) ? parsed.jamHistory : [];
      this.savedPenalties =
        parsed.skaterPenalties && typeof parsed.skaterPenalties === 'object'
          ? parsed.skaterPenalties
          : null;
      this.hasSavedBout =
        this.jamNumber > 1 || this.homeScore > 0 || this.awayScore > 0 || this.period > 1;
      return parsed;
    } catch {
      return null;
    }
  }

  /** Restore saved penaltiesCount and fouledOut flags onto freshly built skater entities. */
  restoreSkaterPenalties(skaters: SkaterEntity[], saved?: SavedBoutData | null): void {
    const map = saved?.skaterPenalties ?? this.savedPenalties;
    if (!map) return;
    for (const sk of skaters) {
      const entry = map[sk.id];
      if (!entry) continue;
      sk.penaltiesCount = Math.max(0, entry.penaltiesCount || 0);
      sk.fouledOut = Boolean(entry.fouledOut) || sk.penaltiesCount >= FOUL_OUT_LIMIT;
      if (sk.fouledOut) {
        this.parkFouledOut(sk);
      }
    }
  }

  hasResumableBout(): boolean {
    return this.hasSavedBout;
  }

  save(
    roster: BoutRoster,
    userJammerName: string,
    userJammerNumber: string,
    skaters?: SkaterEntity[],
  ): void {
    try {
      const skaterPenalties: Record<string, SavedSkaterPenalty> | undefined = skaters
        ? Object.fromEntries(
            skaters.map((sk) => [
              sk.id,
              { penaltiesCount: sk.penaltiesCount, fouledOut: sk.fouledOut },
            ]),
          )
        : this.savedPenalties ?? undefined;

      const data: SavedBoutData = {
        version: 1,
        period: this.period,
        jamNumber: this.jamNumber,
        boutClock: this.boutClock,
        homeScore: this.homeScore,
        awayScore: this.awayScore,
        roster,
        userJammerName,
        userJammerNumber,
        stats: this.stats,
        jamHistory: this.jamHistory.slice(-24),
        skaterPenalties,
      };
      this.savedPenalties = skaterPenalties ?? null;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      this.hasSavedBout =
        this.jamNumber > 1 || this.homeScore > 0 || this.awayScore > 0 || this.period > 1;
    } catch {
      // Ignore storage quota errors in restricted sandboxes
    }
  }

  resetBout(): void {
    this.period = 1;
    this.jamNumber = 1;
    this.jamClock = JAM_DURATION_SEC;
    this.boutClock = PERIOD_DURATION_SEC;
    this.preJamCountdown = PRE_JAM_COUNTDOWN_SEC;
    this.homeScore = 0;
    this.awayScore = 0;
    this.homeJamScore = 0;
    this.awayJamScore = 0;
    this.homeJamPenalties = 0;
    this.awayJamPenalties = 0;
    this.homeJamApex = 0;
    this.homeJamHits = 0;
    this.leadTeam = null;
    this.powerJamTeam = null;
    this.starPassDone = { home: false, away: false };
    this.initialTripDone = { home: false, away: false };
    this.winner = null;
    this.lastJamSummary = null;
    this.jamHistory = [];
    this.simTime = 0;
    this.noPackTimer = 0;
    this.homeInBoxCount = 0;
    this.awayInBoxCount = 0;
    this.prevWorldPositions.clear();
    this.savedPenalties = null;
    this.emptyTrackLapMarker = { home: 0, away: 0 };
    this.stats = {
      apexJumps: 0,
      bigHits: 0,
      jukesAndSpins: 0,
      leadJams: 0,
      homePenalties: 0,
      awayPenalties: 0,
    };
    this.hasSavedBout = false;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // noop
    }
  }

  getSeatedSeconds(sk: SkaterEntity): number {
    return sk.inBox && sk.boxServedStart >= 0 ? this.simTime - sk.boxServedStart : 0;
  }

  private parkFouledOut(sk: SkaterEntity): void {
    sk.inBox = false;
    sk.boxQueued = false;
    sk.boxTimer = 0;
    sk.boxSeatIndex = -1;
    sk.boxServedStart = -1;
    sk.isLead = false;
    sk.rig.setLeadGlow(false);
    sk.velocity.set(0, 0, 0);
    sk.position.set(sk.team === 'home' ? -14.2 : 14.2, 0, -10.5);
    sk.yaw = 0;
    sk.pose = 'box';
    sk.coords = worldToTrackCoords(sk.position.x, sk.position.z);
    sk.rig.group.position.copy(sk.position);
    sk.rig.group.rotation.set(0, sk.yaw, 0);
    sk.rig.group.visible = false;
  }

  private seatCarryoverSkater(sk: SkaterEntity, allSkaters: SkaterEntity[]): void {
    const seats = getPenaltyBoxSeats(sk.team);
    const isJammer = sk.identity.role === 'jammer';
    if (isJammer) {
      sk.boxSeatIndex = 0;
      sk.boxQueued = false;
    } else {
      const taken = new Set(
        allSkaters
          .filter(
            (o) =>
              o !== sk &&
              o.team === sk.team &&
              o.inBox &&
              !o.boxQueued &&
              o.identity.role !== 'jammer' &&
              o.boxSeatIndex >= 1,
          )
          .map((o) => o.boxSeatIndex),
      );
      if (!taken.has(1)) {
        sk.boxSeatIndex = 1;
        sk.boxQueued = false;
      } else if (!taken.has(2)) {
        sk.boxSeatIndex = 2;
        sk.boxQueued = false;
      } else {
        // Carryover 3rd blocker stays queued on the track until a blocker chair opens
        sk.inBox = false;
        sk.boxSeatIndex = -1;
        sk.boxQueued = true;
      }
    }

    if (sk.inBox && !sk.boxQueued) {
      const seat = seats.find((st) => st.index === sk.boxSeatIndex) ?? seats[0];
      sk.position.copy(getPenaltyBoxSitPosition(seat));
      sk.yaw = seat.yaw;
      sk.pose = 'box';
      if (sk.boxServedStart < 0) {
        sk.boxServedStart = this.simTime;
      }
    } else {
      // Queued 3rd blocker waits off-track beside their team's box side until a chair opens
      sk.position.set(sk.team === 'home' ? -3.85 : 3.85, 0, -10.55);
      sk.yaw = 0;
      sk.pose = 'idle';
      sk.boxServedStart = -1;
    }
    sk.velocity.set(0, 0, 0);
    sk.grounded = true;
    sk.coords = worldToTrackCoords(sk.position.x, sk.position.z);
    sk.lastTrackedS = sk.coords.s;
    sk.rig.group.position.copy(sk.position);
    sk.rig.group.rotation.set(0, sk.yaw, 0);
    sk.rig.group.visible = true;
  }

  /** Line up all active skaters legally at Jammer/Pivot lines before whistle. */
  lineupSkaters(skaters: SkaterEntity[]): void {
    // Restore canonical roster roles across jams so Star Pass never permanently removes the Pivot
    if (this.starPassDone.home) {
      const homeUser = skaters.find((s) => s.team === 'home' && s.identity.isUser);
      const canonJammer = skaters.find((s) => s.team === 'home' && s.canonicalRole === 'jammer');
      if (homeUser && canonJammer && homeUser !== canonJammer && !canonJammer.fouledOut) {
        homeUser.identity.isUser = false;
        homeUser.rig.setUserRing(false);
        canonJammer.identity.isUser = true;
        canonJammer.rig.setUserRing(true);
      }
    }

    for (const sk of skaters) {
      sk.identity.role = sk.canonicalRole;
      sk.rig.setHelmetCover(sk.canonicalRole);
      if (sk.fouledOut) {
        this.parkFouledOut(sk);
        continue;
      }
      sk.rig.group.visible = true;
    }

    // Carry over active penalties across jam ends; keep penalized skaters seated in their chairs
    const carryoverIds = new Set<string>();
    for (const sk of skaters) {
      if (!sk.fouledOut && (sk.inBox || sk.boxQueued) && sk.boxTimer > 0) {
        if (sk.inBox) carryoverIds.add(sk.id);
      } else if (!sk.fouledOut) {
        sk.inBox = false;
        sk.boxQueued = false;
        sk.boxTimer = 0;
        sk.boxSeatIndex = -1;
        sk.boxServedStart = -1;
      }
    }

    const active = skaters.filter((s) => !s.fouledOut && !carryoverIds.has(s.id));
    const homePivot = active.find((s) => s.team === 'home' && s.identity.role === 'pivot');
    const awayPivot = active.find((s) => s.team === 'away' && s.identity.role === 'pivot');
    const homeWall = active.filter((s) => s.team === 'home' && s.identity.role === 'blocker');
    const awayWall = active.filter((s) => s.team === 'away' && s.identity.role === 'blocker');
    const homeJammer = active.find((s) => s.team === 'home' && s.identity.role === 'jammer');
    const awayJammer = active.find((s) => s.team === 'away' && s.identity.role === 'jammer');

    // Home blockers line up between Jammer & Pivot lines with middle-pair spacing >= 0.96 m (> minDist 0.88 m)
    const homeCount = homeWall.length;
    homeWall.forEach((sk, i) => {
      let s = 3.2;
      let lat = 0;
      if (this.homeFormation === 'wall') {
        s = 3.25 + (homeCount === 3 ? (i === 1 ? 0.14 : -0.1) : i === 1 || i === 2 ? 0.14 : -0.1);
        lat = (i - (homeCount - 1) * 0.5) * 1.02;
      } else if (this.homeFormation === 'tripod') {
        if (i === 0) {
          s = 2.6;
          lat = 0;
        } else if (i === 1) {
          s = 3.65;
          lat = -0.98;
        } else if (i === 2) {
          s = 3.65;
          lat = 0.98;
        } else {
          s = 4.7;
          lat = 0.98;
        }
      } else if (this.homeFormation === 'bridge') {
        if (i < 2) {
          s = 1.95;
          lat = i === 0 ? -0.96 : 0.96;
        } else {
          s = 4.5;
          lat = i === 2 ? -0.96 : 0.96;
        }
      } else {
        // 'sweep': aggressive front line ready to clear lanes ahead of user jammer
        s = 4.15 + (i % 2) * 0.72;
        lat = (i - (homeCount - 1) * 0.5) * 1.0;
      }
      this.placeAt(sk, s, lat);
      sk.unwrappedS = s;
      sk.lastTrackedS = sk.coords.s;
    });

    // Away blockers line up in front of Home wall, >= 0.96 m apart
    awayWall.forEach((sk, i) => {
      const s = i < 2 ? 5.95 : 7.05;
      const lat = i === 0 ? -0.98 : i === 1 ? 0.98 : 0.0;
      this.placeAt(sk, s, lat);
      sk.unwrappedS = s;
      sk.lastTrackedS = sk.coords.s;
    });

    // Place Home & Away Pivots near PIVOT_LINE_S (s = 8.4-8.8, strictly in-bounds behind Pivot line)
    if (homePivot) {
      const s = 8.45;
      this.placeAt(homePivot, s, -0.98);
      homePivot.unwrappedS = s;
      homePivot.lastTrackedS = homePivot.coords.s;
    }
    if (awayPivot) {
      const s = 8.75;
      this.placeAt(awayPivot, s, 0.98);
      awayPivot.unwrappedS = s;
      awayPivot.lastTrackedS = awayPivot.coords.s;
    }

    if (homeJammer) {
      this.placeAt(homeJammer, wrapS(-0.65), -0.98);
      homeJammer.unwrappedS = -0.65;
      homeJammer.lastTrackedS = homeJammer.coords.s;
    }
    if (awayJammer) {
      this.placeAt(awayJammer, wrapS(-0.65), 0.98);
      awayJammer.unwrappedS = -0.65;
      awayJammer.lastTrackedS = awayJammer.coords.s;
    }

    // Reset per-jam tracking fields for all skaters
    for (const sk of skaters) {
      if (sk.fouledOut) continue;
      sk.velocity.set(0, 0, 0);
      sk.grounded = true;
      sk.isLead = false;
      sk.rig.setLeadGlow(false);
      sk.rig.setTurnLean?.(0);
      sk.scoringTrip = 0;
      sk.passedIdsThisPass.clear();
      sk.jamPenaltiesCount = 0;
      sk.initialPassedIds.clear();
      sk.oobActive = false;
      sk.oobExitS = sk.coords.s;
      sk.oobAheadIds.clear();
      sk.oobBypassTimer = 0;
      sk.hadApexTakeoff = false;
      sk.apexTakeoffUnwrappedS = 0;
      sk.wentOverInfieldInAir = false;
      sk.outOfPlayTimer = 0;
      sk.outOfPlayWarned = false;
      sk.reverseTimer = 0;
      sk.reverseWarned = false;
      sk.wasInBounds = sk.coords.inBounds;
      sk.prevYaw = sk.yaw;
      sk.stumbleTimer = 0;
      sk.evadeTimer = 0;
      sk.spinTimer = 0;
      sk.hitActiveTimer = 0;
      sk.callOffTimer = 0;
      sk.hitRecoveryTimer = 0;
      sk.stamina = sk.maxStamina;
      if (carryoverIds.has(sk.id)) {
        this.seatCarryoverSkater(sk, skaters);
      } else {
        sk.pose = 'idle';
        sk.rig.group.position.copy(sk.position);
        sk.rig.group.rotation.set(0, sk.yaw, 0);
      }
      this.prevWorldPositions.set(sk.id, { x: sk.position.x, z: sk.position.z });
    }

    // Compute pack bounds strictly from lined-up active blockers/pivots (no hardcoded overwrite)
    const lineupBlockers = [
      ...homeWall,
      ...awayWall,
      ...(homePivot ? [homePivot] : []),
      ...(awayPivot ? [awayPivot] : []),
    ];
    const hasHome = lineupBlockers.some((b) => b.team === 'home');
    const hasAway = lineupBlockers.some((b) => b.team === 'away');
    if (hasHome && hasAway) {
      let minU = Infinity;
      let maxU = -Infinity;
      for (const b of lineupBlockers) {
        if (b.unwrappedS < minU) minU = b.unwrappedS;
        if (b.unwrappedS > maxU) maxU = b.unwrappedS;
      }
      this.packRearUnwrappedS = minU;
      this.packFrontUnwrappedS = maxU;
      this.packUnwrappedS = 0.5 * (minU + maxU);
      this.packRearS = wrapS(minU);
      this.packFrontS = wrapS(maxU);
      this.packS = wrapS(this.packUnwrappedS);
      this.packValid = true;
    } else {
      this.packValid = false;
    }

    this.homeInBoxCount = skaters.filter((s) => s.team === 'home' && s.inBox && !s.fouledOut).length;
    this.awayInBoxCount = skaters.filter((s) => s.team === 'away' && s.inBox && !s.fouledOut).length;

    this.homeJamScore = 0;
    this.awayJamScore = 0;
    this.homeJamPenalties = 0;
    this.awayJamPenalties = 0;
    this.homeJamApex = 0;
    this.homeJamHits = 0;
    this.leadTeam = null;
    this.powerJamTeam = null;
    this.starPassDone = { home: false, away: false };
    this.initialTripDone = { home: false, away: false };
    this.noPackTimer = 0;
    this.emptyTrackLapMarker = { home: 0, away: 0 };
    this.jamClock = JAM_DURATION_SEC;
  }

  private placeAt(sk: SkaterEntity, s: number, lateral: number): void {
    const pos = trackToWorld(s, lateral);
    sk.position.set(pos.x, 0, pos.z);
    sk.yaw = Math.PI * 0.5; // Bottom straightaway faces +X
    sk.coords = worldToTrackCoords(pos.x, pos.z);
  }

  beginPreJam(skaters: SkaterEntity[]): void {
    this.mode = 'pre_jam';
    this.preJamCountdown = PRE_JAM_COUNTDOWN_SEC;
    this.lineupSkaters(skaters);
  }

  startJamNow(): void {
    this.mode = 'playing';
    this.preJamCountdown = 0;
    this.jamClock = JAM_DURATION_SEC;
  }

  private snapToPhaseNear(targetUnwrapped: number, phaseS: number): number {
    const k = Math.round((targetUnwrapped - phaseS) / TRACK_LENGTH);
    return k * TRACK_LENGTH + phaseS;
  }

  private refreshInBoxCounts(skaters: SkaterEntity[]): void {
    this.homeInBoxCount = skaters.filter((s) => s.team === 'home' && s.inBox && !s.fouledOut).length;
    this.awayInBoxCount = skaters.filter((s) => s.team === 'away' && s.inBox && !s.fouledOut).length;
  }

  updatePackAndTrackCoords(skaters: SkaterEntity[]): void {
    const blockers: SkaterEntity[] = [];
    for (const sk of skaters) {
      if (sk.fouledOut) continue;
      const prevS = sk.lastTrackedS;
      const prevPos = this.prevWorldPositions.get(sk.id);
      const newCoords = worldToTrackCoords(sk.position.x, sk.position.z);

      if (!sk.inBox) {
        let delta = signedTrackDelta(prevS, newCoords.s);
        // Prevent wrap-around jumps (~27 m) when crossing straight across the infield center
        if (prevPos && !newCoords.inBounds && newCoords.lateral < 0) {
          const dx = sk.position.x - prevPos.x;
          const dz = sk.position.z - prevPos.z;
          const moveDist = Math.hypot(dx, dz);
          if (Math.abs(delta) > Math.max(1.8, moveDist * 2.5)) {
            const tan = getTrackTangent(prevS);
            const proj = dx * tan.x + dz * tan.z;
            delta = Math.max(-moveDist, Math.min(moveDist, proj));
          }
        }
        sk.unwrappedS += delta;
      }

      this.prevWorldPositions.set(sk.id, { x: sk.position.x, z: sk.position.z });
      sk.lastTrackedS = newCoords.s;
      sk.coords = newCoords;
      if (sk.coords.inBounds) {
        sk.oobExitS = sk.coords.s;
      }
      if (!sk.inBox && sk.identity.role !== 'jammer' && sk.coords.inBounds) {
        blockers.push(sk);
      }
    }

    this.refreshInBoxCounts(skaters);

    if (blockers.length < 2) {
      this.packValid = false;
      return;
    }

    // WFTDA pack: largest connected cluster of in-bounds blockers within PACK_PROXIMITY_M (10 ft)
    // containing at least 1 blocker from EACH team. Ties => NO PACK.
    const visited = new Set<number>();
    let bestCluster: SkaterEntity[] = [];
    let bestSize = 0;
    let isTie = false;

    for (let i = 0; i < blockers.length; i++) {
      if (visited.has(i)) continue;
      const cluster: SkaterEntity[] = [];
      const queue = [i];
      visited.add(i);

      while (queue.length > 0) {
        const cur = queue.shift()!;
        cluster.push(blockers[cur]);
        for (let j = 0; j < blockers.length; j++) {
          if (visited.has(j)) continue;
          const gap = Math.abs(signedTrackDelta(blockers[cur].coords.s, blockers[j].coords.s));
          if (gap <= TRACK_CONSTANTS.PACK_PROXIMITY_M) {
            visited.add(j);
            queue.push(j);
          }
        }
      }

      const hasHome = cluster.some((b) => b.team === 'home');
      const hasAway = cluster.some((b) => b.team === 'away');
      if (!hasHome || !hasAway) continue;

      if (cluster.length > bestSize) {
        bestSize = cluster.length;
        bestCluster = cluster;
        isTie = false;
      } else if (cluster.length === bestSize) {
        isTie = true;
      }
    }

    if (bestSize < 2 || isTie) {
      this.packValid = false;
      return;
    }

    let minU = Infinity;
    let maxU = -Infinity;
    // Blockers beside each other can have different lap counts after a
    // split. Measure this cluster on one lap, even across the start line.
    const anchor = this.snapToPhaseNear(this.packUnwrappedS, bestCluster[0].coords.s);
    for (const b of bestCluster) {
      const position = this.snapToPhaseNear(anchor, b.coords.s);
      minU = Math.min(minU, position);
      maxU = Math.max(maxU, position);
    }

    this.packValid = true;
    this.packRearUnwrappedS = minU;
    this.packFrontUnwrappedS = maxU;
    this.packUnwrappedS = 0.5 * (minU + maxU);
    this.packRearS = wrapS(minU);
    this.packFrontS = wrapS(maxU);
    this.packS = wrapS(this.packUnwrappedS);
  }

  private promoteQueuedBoxSkaters(team: TeamSide, allSkaters: SkaterEntity[]): void {
    const taken = new Set(
      allSkaters
        .filter(
          (o) =>
            o.team === team &&
            o.inBox &&
            !o.fouledOut &&
            !o.boxQueued &&
            o.identity.role !== 'jammer' &&
            o.boxSeatIndex >= 1,
        )
        .map((o) => o.boxSeatIndex),
    );
    const queued = allSkaters.filter(
      (o) => o.team === team && o.boxQueued && !o.inBox && !o.fouledOut,
    );
    const seats = getPenaltyBoxSeats(team);
    for (const sk of queued) {
      let seatIdx = -1;
      if (!taken.has(1)) seatIdx = 1;
      else if (!taken.has(2)) seatIdx = 2;
      if (seatIdx < 0) break;
      taken.add(seatIdx);
      sk.inBox = true;
      sk.boxQueued = false;
      sk.boxSeatIndex = seatIdx;
      sk.boxServedStart = -1;
      const seat = seats.find((st) => st.index === seatIdx);
      if (seat) {
        sk.position.copy(getPenaltyBoxSitPosition(seat));
        sk.yaw = seat.yaw;
      }
      sk.pose = 'box';
      sk.rig.group.position.copy(sk.position);
      sk.rig.group.rotation.set(0, sk.yaw, 0);
    }
  }

  private releaseFromBox(
    sk: SkaterEntity,
    skaters: SkaterEntity[],
    events: RuleEvent[],
    releaseOffsetIdx = 0,
    reasonOverride?: string,
  ): void {
    sk.inBox = false;
    sk.boxQueued = false;
    sk.boxSeatIndex = -1;
    sk.boxServedStart = -1;
    sk.boxTimer = 0;

    const baseS = this.packValid ? this.packRearS - 2.5 : sk.coords.s;
    let releaseS = wrapS(baseS - releaseOffsetIdx * 1.15);
    const baseLat = sk.team === 'home' ? -1.4 : 1.4;
    const latOffset = releaseOffsetIdx % 2 === 0 ? 0 : sk.team === 'home' ? 0.55 : -0.55;
    let reenter = trackToWorld(releaseS, baseLat + latOffset);

    // Prevent multiple simultaneously released or nearby skaters from stacking
    for (let attempt = 0; attempt < 5; attempt++) {
      const collides = skaters.some(
        (o) =>
          o !== sk &&
          !o.inBox &&
          !o.fouledOut &&
          o.position.distanceTo(reenter) < 1.05,
      );
      if (!collides) break;
      releaseS = wrapS(releaseS - 1.2);
      reenter = trackToWorld(releaseS, baseLat + (attempt % 2 === 0 ? 0.4 : -0.4));
    }

    const tangent = getTrackTangent(releaseS);
    sk.position.set(reenter.x, 0, reenter.z);
    sk.velocity.set(0, 0, 0);
    sk.yaw = Math.atan2(tangent.x, tangent.z);
    sk.pose = 'skate';
    sk.coords = worldToTrackCoords(sk.position.x, sk.position.z);
    sk.lastTrackedS = sk.coords.s;
    sk.wasInBounds = sk.coords.inBounds;
    sk.oobActive = false;
    sk.oobAheadIds.clear();
    sk.oobBypassTimer = 0;
    sk.outOfPlayTimer = 0;
    sk.outOfPlayWarned = false;
    sk.reverseTimer = 0;
    sk.reverseWarned = false;

    if (sk.identity.role === 'jammer') {
      const targetU = this.packValid
        ? this.packRearUnwrappedS - 2.5 + sk.scoringTrip * TRACK_LENGTH
        : sk.unwrappedS;
      sk.unwrappedS = this.snapToPhaseNear(targetU, releaseS);
    } else {
      const targetU = this.packValid
        ? this.packRearUnwrappedS - 2.5 - releaseOffsetIdx * 1.15
        : sk.unwrappedS;
      sk.unwrappedS = this.snapToPhaseNear(targetU, releaseS);
    }

    this.prevWorldPositions.set(sk.id, { x: sk.position.x, z: sk.position.z });
    this.promoteQueuedBoxSkaters(sk.team, skaters);
    this.refreshInBoxCounts(skaters);

    events.push({
      kind: 'box_release',
      team: sk.team,
      skater: sk,
      message:
        reasonOverride ??
        (sk.identity.isUser
          ? 'Back on the track!'
          : `${sk.identity.name} released from Penalty Box`),
    });
  }

  /** Step clocks, penalty box timers, Lead Jammer check, scoring passes, and officiating violations. */
  step(dt: number, skaters: SkaterEntity[]): RuleEvent[] {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    const events: RuleEvent[] = [];

    if (this.mode !== 'playing') return events;

    this.simTime += safeDt;
    this.jamClock = Math.max(0, this.jamClock - safeDt);
    this.boutClock = Math.max(0, this.boutClock - safeDt);

    this.updatePackAndTrackCoords(skaters);

    // Tick Penalty Box timers (only once skater is actually seated in their chair, not queued)
    const releaseBatchCount: Record<TeamSide, number> = { home: 0, away: 0 };
    for (const sk of skaters) {
      if (sk.fouledOut || !sk.inBox || sk.boxQueued) continue;
      if (sk.pose !== 'box') continue;

      // First frame seated: stamp boxServedStart & apply WFTDA Jammer box swap/release rule
      if (sk.boxServedStart < 0) {
        sk.boxServedStart = this.simTime;
        if (sk.identity.role === 'jammer') {
          const oppJammer = skaters.find(
            (o) =>
              o.team !== sk.team &&
              o.identity.role === 'jammer' &&
              !o.fouledOut &&
              o.inBox &&
              o.pose === 'box' &&
              o.boxTimer > 0,
          );
          if (oppJammer) {
            const served = Math.max(0, PENALTY_BOX_SECONDS - oppJammer.boxTimer);
            sk.boxTimer = Math.max(
              JAMMER_MIN_SWAP_SECONDS,
              Math.min(PENALTY_BOX_SECONDS, served),
            );
            const relIdx = releaseBatchCount[oppJammer.team]++;
            this.releaseFromBox(
              oppJammer,
              skaters,
              events,
              relIdx,
              oppJammer.identity.isUser
                ? 'JAMMER SWAP — RELEASED!'
                : `${oppJammer.identity.name} released on jammer swap`,
            );
          }
        }
      }

      sk.boxTimer = Math.max(0, sk.boxTimer - safeDt);
      if (sk.boxTimer <= 0) {
        const relIdx = releaseBatchCount[sk.team]++;
        this.releaseFromBox(sk, skaters, events, relIdx);
      }
    }

    // Strict WFTDA OOB / Cut-Track detection for ALL active skaters (both inside & outside edges, incl. airborne)
    for (const sk of skaters) {
      if (sk.inBox || sk.fouledOut) continue;

      const oppTeam: TeamSide = sk.team === 'home' ? 'away' : 'home';
      const oppActive = skaters.filter((o) => o.team === oppTeam && !o.inBox && !o.fouledOut);

      // Arm on a real exit even if the first off-track frame was only a shallow clip.
      // wasInBounds flips on that first frame, so this must keep checking while OOB.
      if (!sk.oobActive && !sk.coords.inBounds && sk.coords.distOutside > OUT_OF_BOUNDS_TRACK_M) {
        sk.oobActive = true;
        sk.oobBypassTimer = 0;
        sk.oobAheadIds.clear();
        for (const o of oppActive) {
          if (o.unwrappedS > sk.unwrappedS + 0.2) {
            sk.oobAheadIds.add(o.id);
          }
        }
      }

      // While out of bounds grounded: only catch blatant deep shortcuts before re-entry
      if (!sk.coords.inBounds && sk.oobActive && sk.grounded) {
        let overtakenWhileOob = 0;
        for (const o of oppActive) {
          if (sk.oobAheadIds.has(o.id) && sk.unwrappedS > o.unwrappedS + 0.5) {
            overtakenWhileOob++;
          }
        }
        if (overtakenWhileOob >= 2 && sk.coords.distOutside > 1.4) {
          sk.oobBypassTimer += safeDt;
        }
        if (overtakenWhileOob >= 2 && sk.coords.distOutside > 1.4 && sk.oobBypassTimer >= 1.4) {
          const pen = this.issuePenalty(sk, skaters, 'cut_track');
          if (pen) events.push({ ...pen, penaltyCountPassed: overtakenWhileOob });
          continue;
        }
      }

      // Re-entering in bounds grounded: if ANY opposing skater who was genuinely ahead is now behind -> Cut Track
      // Wait until grounded so an airborne crossing still counts on landing.
      // (Legal apex jumps clear oobActive in evaluateUserLandingForReview before this check fires.)
      if (sk.oobActive && sk.coords.inBounds && sk.grounded) {
        let cutCount = 0;
        for (const o of oppActive) {
          if (sk.oobAheadIds.has(o.id) && sk.unwrappedS > o.unwrappedS + 0.45) {
            cutCount++;
          }
        }
        sk.oobActive = false;
        sk.oobAheadIds.clear();
        sk.oobBypassTimer = 0;
        if (cutCount > 0) {
          const pen = this.issuePenalty(sk, skaters, 'cut_track');
          if (pen) events.push({ ...pen, penaltyCountPassed: cutCount });
          continue;
        }
      }
    }

    // Out-of-Play detection (>20 ft ahead/behind pack when pack is valid) for blockers/pivots
    for (const sk of skaters) {
      if (sk.inBox || sk.fouledOut || sk.identity.role === 'jammer') {
        sk.outOfPlayTimer = 0;
        sk.outOfPlayWarned = false;
        continue;
      }
      if (!this.packValid) {
        sk.outOfPlayTimer = 0;
        sk.outOfPlayWarned = false;
        continue;
      }
      const position = this.snapToPhaseNear(this.packUnwrappedS, sk.coords.s);
      const behind = this.packRearUnwrappedS - position;
      const ahead = position - this.packFrontUnwrappedS;
      const outOfPlay =
        behind > TRACK_CONSTANTS.ENGAGEMENT_ZONE_BACK_M ||
        ahead > TRACK_CONSTANTS.ENGAGEMENT_ZONE_FRONT_M;

      if (outOfPlay && sk.stumbleTimer <= 0) {
        sk.outOfPlayTimer += safeDt;
        if (sk.outOfPlayTimer >= OUT_OF_PLAY_WARN_SEC) {
          sk.outOfPlayWarned = true;
        }
        const blockedOutOfPlay = sk.hitActiveTimer > 0 && sk.outOfPlayTimer > 0.5;
        if (blockedOutOfPlay || sk.outOfPlayTimer >= OUT_OF_PLAY_PENALTY_SEC) {
          sk.outOfPlayTimer = 0;
          sk.outOfPlayWarned = false;
          const pen = this.issuePenalty(sk, skaters, 'out_of_play');
          if (pen) events.push(pen);
        }
      } else {
        sk.outOfPlayTimer = Math.max(0, sk.outOfPlayTimer - safeDt * 2.0);
        if (sk.outOfPlayTimer < 0.2) sk.outOfPlayWarned = false;
      }
    }

    // Direction of Gameplay (sustained clockwise skating) detection for all active skaters
    for (const sk of skaters) {
      if (sk.inBox || sk.fouledOut) {
        sk.reverseTimer = 0;
        sk.reverseWarned = false;
        continue;
      }
      if (sk.stumbleTimer > 0) {
        continue;
      }
      const tan = getTrackTangent(sk.coords.s);
      const fwdDot = sk.velocity.x * tan.x + sk.velocity.z * tan.z;
      if (fwdDot < REVERSE_SPEED_THRESHOLD) {
        sk.reverseTimer += safeDt;
        if (sk.reverseTimer >= REVERSE_WARN_SEC) {
          sk.reverseWarned = true;
        }
        if (sk.reverseTimer >= REVERSE_PENALTY_SEC) {
          sk.reverseTimer = 0;
          sk.reverseWarned = false;
          const pen = this.issuePenalty(sk, skaters, 'direction');
          if (pen) events.push(pen);
        }
      } else {
        sk.reverseTimer = Math.max(0, sk.reverseTimer - safeDt * 1.5);
        if (sk.reverseTimer < 0.25) sk.reverseWarned = false;
      }
    }

    // Failure to Reform / persistent No-Pack detection
    // Only evaluate when BOTH teams actually have an active in-bounds blocker on track.
    const activeBlockers = skaters.filter(
      (s) => !s.inBox && !s.fouledOut && s.identity.role !== 'jammer' && s.coords.inBounds,
    );
    const hasHomeActiveBlocker = activeBlockers.some((b) => b.team === 'home');
    const hasAwayActiveBlocker = activeBlockers.some((b) => b.team === 'away');
    if (
      !this.packValid &&
      this.jamClock < JAM_DURATION_SEC - 2.0 &&
      hasHomeActiveBlocker &&
      hasAwayActiveBlocker
    ) {
      this.noPackTimer += safeDt;
      if (this.noPackTimer >= NO_PACK_PENALTY_SEC) {
        // Grace window so both teams have time to reform before another call
        this.noPackTimer = -3.0;
        const avgU =
          activeBlockers.reduce((sum, b) => sum + b.unwrappedS, 0) / activeBlockers.length;
        let culprit = activeBlockers[0];
        let maxDist = -1;
        for (const b of activeBlockers) {
          const d = Math.abs(b.unwrappedS - avgU);
          if (d > maxDist) {
            maxDist = d;
            culprit = b;
          }
        }
        const pen = this.issuePenalty(culprit, skaters, 'failure_to_reform');
        if (pen) events.push(pen);
      }
    } else {
      this.noPackTimer = 0;
    }

    // Power Jam check (one jammer in box or fouled out, other active)
    const homeJammer = skaters.find(
      (s) => s.team === 'home' && s.identity.role === 'jammer' && !s.fouledOut,
    );
    const awayJammer = skaters.find(
      (s) => s.team === 'away' && s.identity.role === 'jammer' && !s.fouledOut,
    );
    if ((!homeJammer || homeJammer.inBox) && awayJammer && !awayJammer.inBox) {
      this.powerJamTeam = 'away';
    } else if ((!awayJammer || awayJammer.inBox) && homeJammer && !homeJammer.inBox) {
      this.powerJamTeam = 'home';
    } else {
      this.powerJamTeam = null;
    }

    // Evaluate Initial Pass -> Lead Jammer & Scoring Passes using exact continuous unwrappedS
    for (const jammer of [homeJammer, awayJammer]) {
      if (!jammer || jammer.inBox || jammer.fouledOut) continue;

      const oppTeam: TeamSide = jammer.team === 'home' ? 'away' : 'home';
      const oppJammer = jammer.team === 'home' ? awayJammer : homeJammer;
      const oppBlockers = skaters.filter((s) => s.team === oppTeam && s.identity.role !== 'jammer');
      const oppActiveBlockers = oppBlockers.filter((b) => !b.inBox && !b.fouledOut);
      const oppOnTrackBlockers = oppActiveBlockers.filter((b) => b.coords.inBounds);
      const oppOffTrackBlockers = oppBlockers.filter(
        (b) => b.inBox || b.fouledOut || !b.coords.inBounds,
      );
      const legallyInBounds = jammer.coords.inBounds && !jammer.oobActive;

      if (!this.initialTripDone[jammer.team]) {
        // Initial Pass: count only active non-boxed, non-fouled-out opposing blockers
        for (const b of oppActiveBlockers) {
          if (jammer.unwrappedS > b.unwrappedS + 0.35 && legallyInBounds) {
            jammer.initialPassedIds.add(b.id);
          }
        }

        const needed = oppActiveBlockers.length;
        const passedAllActive = needed === 0 || jammer.initialPassedIds.size >= needed;
        // Never use stale packFrontUnwrappedS when !packValid
        const exitedFront =
          this.packValid
            ? jammer.unwrappedS > this.packFrontUnwrappedS + 1.6 &&
              this.jamClock < JAM_DURATION_SEC - 2.0
            : needed === 0 &&
              jammer.unwrappedS > TRACK_CONSTANTS.PIVOT_LINE_S + 2.0 &&
              this.jamClock < JAM_DURATION_SEC - 2.0;

        if (legallyInBounds && passedAllActive && exitedFront) {
          this.initialTripDone[jammer.team] = true;
          jammer.scoringTrip = 1;
          jammer.passedIdsThisPass.clear();
          this.emptyTrackLapMarker[jammer.team] = jammer.unwrappedS;

          if (!this.leadTeam && !this.starPassDone[jammer.team] && jammer.jamPenaltiesCount === 0) {
            this.leadTeam = jammer.team;
            jammer.isLead = true;
            jammer.rig.setLeadGlow(true);
            if (jammer.team === 'home') {
              this.stats.leadJams += 1;
            }
            events.push({
              kind: 'lead',
              team: jammer.team,
              skater: jammer,
              message:
                jammer.team === 'home'
                  ? `LEAD JAMMER — ${jammer.identity.name}!`
                  : `AWAY WINS LEAD JAMMER`,
            });
          } else {
            events.push({
              kind: 'score',
              team: jammer.team,
              skater: jammer,
              points: 0,
              message:
                jammer.team === 'home'
                  ? 'INITIAL PASS COMPLETE — SCORING LAP!'
                  : 'Away begins scoring lap',
            });
          }
        }
      } else {
        // Scoring Pass k >= 1
        const k = Math.max(1, jammer.scoringTrip);

        // 1 pt per active on-track opposing blocker passed
        for (const b of oppOnTrackBlockers) {
          const lapTarget = b.unwrappedS + k * TRACK_LENGTH + 0.35;
          if (
            jammer.unwrappedS > lapTarget &&
            legallyInBounds &&
            !jammer.passedIdsThisPass.has(b.id)
          ) {
            jammer.passedIdsThisPass.add(b.id);
            this.addScore(jammer.team, 1);
            events.push({
              kind: 'score',
              team: jammer.team,
              skater: jammer,
              points: 1,
              message:
                jammer.team === 'home'
                  ? `+1 POINT (${jammer.identity.name})`
                  : `AWAY +1 POINT`,
            });
          }
        }

        const passedPackOnEmptyTrack =
          oppOnTrackBlockers.length === 0 &&
          ((this.packValid && jammer.unwrappedS > this.packFrontUnwrappedS + k * TRACK_LENGTH + 1.2) ||
            jammer.unwrappedS - this.emptyTrackLapMarker[jammer.team] >= TRACK_LENGTH * 0.85);

        const triggerOffTrackPoints =
          legallyInBounds && (jammer.passedIdsThisPass.size > 0 || passedPackOnEmptyTrack);

        // Automatic "not on the track" points for opposing blockers in box, OOB, or fouled out
        if (triggerOffTrackPoints) {
          for (const offB of oppOffTrackBlockers) {
            if (!jammer.passedIdsThisPass.has(offB.id)) {
              jammer.passedIdsThisPass.add(offB.id);
              this.addScore(jammer.team, 1);
              events.push({
                kind: 'score',
                team: jammer.team,
                skater: jammer,
                points: 1,
                message: offB.inBox
                  ? jammer.team === 'home'
                    ? '+1 BOX POINT!'
                    : 'AWAY +1 BOX POINT'
                  : jammer.team === 'home'
                    ? '+1 NOT-ON-TRACK POINT!'
                    : 'AWAY +1 NOT-ON-TRACK POINT',
              });
            }
          }
        }

        // 5th point: lapping the opposing Jammer (or opposing Jammer in box / OOB / fouled out during pass)
        const allOppJammerEnt = skaters.find(
          (s) => s.team === oppTeam && s.identity.role === 'jammer',
        );
        if (
          allOppJammerEnt &&
          legallyInBounds &&
          !jammer.passedIdsThisPass.has(allOppJammerEnt.id)
        ) {
          const oppJammerOffTrack =
            allOppJammerEnt.inBox || allOppJammerEnt.fouledOut || !allOppJammerEnt.coords.inBounds;
          const lappedOppJammer =
            oppJammer &&
            !oppJammerOffTrack &&
            jammer.unwrappedS > oppJammer.unwrappedS + k * TRACK_LENGTH + 0.35;
          if (lappedOppJammer || (oppJammerOffTrack && triggerOffTrackPoints)) {
            jammer.passedIdsThisPass.add(allOppJammerEnt.id);
            this.addScore(jammer.team, 1);
            events.push({
              kind: 'score',
              team: jammer.team,
              skater: jammer,
              points: 1,
              message:
                jammer.team === 'home'
                  ? lappedOppJammer
                    ? '+1 LAP POINT (OPPOSING JAMMER)!'
                    : '+1 JAMMER OFF-TRACK POINT!'
                  : 'AWAY +1 JAMMER POINT',
            });
          }
        }

        // Pass completion: exit front of valid pack (or complete empty-track lap) to start trip k + 1
        const exitFrontScoring =
          (this.packValid && jammer.unwrappedS > this.packFrontUnwrappedS + k * TRACK_LENGTH + 2.2) ||
          passedPackOnEmptyTrack;
        if (exitFrontScoring && jammer.passedIdsThisPass.size > 0) {
          jammer.scoringTrip += 1;
          jammer.passedIdsThisPass.clear();
          this.emptyTrackLapMarker[jammer.team] = jammer.unwrappedS;
        }
      }
    }

    // Track last in-bounds flag for cut-track detection
    for (const sk of skaters) {
      if (!sk.fouledOut) {
        sk.wasInBounds = sk.coords.inBounds;
      }
    }

    // Jam clock expired
    if (this.jamClock <= 0) {
      const ev = this.endJam(
        skaters,
        this.boutClock <= 0 && this.period >= TOTAL_PERIODS ? 'bout_end' : 'clock',
      );
      events.push(ev);
    }

    return events;
  }

  /** Detect legal Apex Jump vs suspect infield landing for Referee Jev review. */
  evaluateUserLandingForReview(
    user: SkaterEntity,
    skaters: SkaterEntity[],
  ):
    | { kind: 'apex_jump'; event: RuleEvent }
    | { kind: 'suspect_infield'; hadApexTakeoff: boolean; skippedOpponents: boolean }
    | null {
    user.coords = worldToTrackCoords(user.position.x, user.position.z);
    const jumpDist = signedTrackDelta(user.apexTakeoffS, user.coords.s);
    const hadApex = user.hadApexTakeoff;
    const crossedInfield = user.wentOverInfieldInAir;
    user.hadApexTakeoff = false;
    user.wentOverInfieldInAir = false;

    if (hadApex && user.coords.inBounds && jumpDist > 2.2 && jumpDist < 12.0) {
      this.stats.apexJumps += 1;
      this.homeJamApex += 1;
      // Legal Apex Jump: clear OOB tracking and credit opposing blockers jumped (both initial & scoring trips!)
      user.oobActive = false;
      user.oobAheadIds.clear();
      user.oobBypassTimer = 0;
      const oppTeam: TeamSide = user.team === 'home' ? 'away' : 'home';
      const takeoffU = user.apexTakeoffUnwrappedS;
      const isScoring = this.initialTripDone[user.team];
      const k = isScoring ? Math.max(1, user.scoringTrip) : 0;
      let apexPoints = 0;

      for (const b of skaters) {
        if (b.team !== oppTeam || b.inBox || b.fouledOut || b.identity.role === 'jammer') continue;
        const bRef = b.unwrappedS + k * TRACK_LENGTH;
        if (bRef > takeoffU - 0.35 && bRef < user.unwrappedS + 0.35) {
          if (!isScoring) {
            user.initialPassedIds.add(b.id);
          } else if (!user.passedIdsThisPass.has(b.id)) {
            user.passedIdsThisPass.add(b.id);
            this.addScore(user.team, 1);
            apexPoints += 1;
          }
        }
      }

      // Also check opposing jammer jumped during a scoring pass
      if (isScoring) {
        const oppJammer = skaters.find(
          (s) => s.team === oppTeam && s.identity.role === 'jammer' && !s.inBox && !s.fouledOut,
        );
        if (oppJammer && !user.passedIdsThisPass.has(oppJammer.id)) {
          const jRef = oppJammer.unwrappedS + k * TRACK_LENGTH;
          if (jRef > takeoffU - 0.35 && jRef < user.unwrappedS + 0.35) {
            user.passedIdsThisPass.add(oppJammer.id);
            this.addScore(user.team, 1);
            apexPoints += 1;
          }
        }
      }

      const ptSuffix = apexPoints > 0 ? ` +${apexPoints} PT!` : '';
      return {
        kind: 'apex_jump',
        event: {
          kind: 'apex_jump',
          team: user.team,
          skater: user,
          points: apexPoints,
          message: crossedInfield
            ? `CLEAN APEX JUMP! +STYLE!${ptSuffix}`
            : `HIGH APEX LEAP!${ptSuffix}`,
        },
      };
    }

    if (!user.coords.inBounds && jumpDist > 2.0) {
      const skippedOpp = skaters.some(
        (b) =>
          b.team !== user.team &&
          !b.inBox &&
          !b.fouledOut &&
          signedTrackDelta(user.apexTakeoffS, b.coords.s) > 0 &&
          signedTrackDelta(b.coords.s, user.coords.s) > 0,
      );
      if (skippedOpp) {
        return {
          kind: 'suspect_infield',
          hadApexTakeoff: hadApex,
          skippedOpponents: true,
        };
      }
    }
    return null;
  }

  /** Synchronous helper preserved for direct/debug calls. */
  evaluateUserLanding(user: SkaterEntity, skaters: SkaterEntity[]): RuleEvent | null {
    const res = this.evaluateUserLandingForReview(user, skaters);
    if (!res) return null;
    if (res.kind === 'apex_jump') return res.event;
    if (!res.hadApexTakeoff && res.skippedOpponents) {
      return this.issuePenalty(user, skaters, 'cut_track');
    }
    return null;
  }

  issuePenalty(skater: SkaterEntity, allSkaters: SkaterEntity[], type: PenaltyType): RuleEvent | null {
    // A third blocker stays on track pending a chair. Don't keep charging her
    // for the same unresolved play or restart a sentence on a late review.
    if (skater.inBox || skater.boxQueued || skater.fouledOut) return null;

    skater.penaltiesCount += 1;
    skater.jamPenaltiesCount += 1;
    skater.lastPenalty = type;
    skater.oobActive = false;
    skater.oobAheadIds.clear();
    skater.oobBypassTimer = 0;
    skater.outOfPlayTimer = 0;
    skater.outOfPlayWarned = false;
    skater.reverseTimer = 0;
    skater.reverseWarned = false;
    skater.isLead = false;
    skater.rig.setLeadGlow(false);

    if (this.leadTeam === skater.team && skater.identity.role === 'jammer') {
      this.leadTeam = null;
    }

    if (skater.team === 'home') {
      this.stats.homePenalties += 1;
      this.homeJamPenalties += 1;
    } else {
      this.stats.awayPenalties += 1;
      this.awayJamPenalties += 1;
    }

    const label = penaltyLabel(type);

    // 7-penalty foul-out expulsion for ANY skater (user, teammate, or Away)
    if (skater.penaltiesCount >= FOUL_OUT_LIMIT) {
      skater.fouledOut = true;
      this.parkFouledOut(skater);
      this.promoteQueuedBoxSkaters(skater.team, allSkaters);
      this.refreshInBoxCounts(allSkaters);
      return {
        kind: 'foul_out',
        team: skater.team,
        skater,
        penalty: type,
        message: skater.identity.isUser
          ? `FOULED OUT (${skater.penaltiesCount}/${FOUL_OUT_LIMIT}) — ${label}!`
          : `${skater.identity.name} #${skater.identity.number} FOULED OUT (${skater.penaltiesCount}/${FOUL_OUT_LIMIT})!`,
      };
    }

    // Reserve seatIdx 0 for Jammers and seats 1, 2 for at most 2 Blockers/Pivots per team
    if (skater.identity.role === 'jammer') {
      skater.boxSeatIndex = 0;
      skater.boxQueued = false;
    } else {
      const takenBlockerSeats = new Set(
        allSkaters
          .filter(
            (s) =>
              s !== skater &&
              s.team === skater.team &&
              s.inBox &&
              !s.fouledOut &&
              !s.boxQueued &&
              s.identity.role !== 'jammer' &&
              s.boxSeatIndex >= 1,
          )
          .map((s) => s.boxSeatIndex),
      );
      if (!takenBlockerSeats.has(1)) {
        skater.boxSeatIndex = 1;
        skater.boxQueued = false;
      } else if (!takenBlockerSeats.has(2)) {
        skater.boxSeatIndex = 2;
        skater.boxQueued = false;
      } else {
        // WFTDA 4.4: 3rd blocker stays queued on the track until a blocker chair opens
        skater.boxSeatIndex = -1;
        skater.boxQueued = true;
      }
    }

    skater.inBox = !skater.boxQueued;
    skater.boxTimer = PENALTY_BOX_SECONDS;
    skater.boxServedStart = -1; // stamped on first seated frame in step()
    this.refreshInBoxCounts(allSkaters);

    const queueNote = skater.boxQueued ? ' (QUEUED — STAY ON TRACK)' : ` (${PENALTY_BOX_SECONDS}s)`;
    return {
      kind: 'penalty',
      team: skater.team,
      skater,
      penalty: type,
      message: skater.identity.isUser
        ? `PENALTY: ${label} — BOX${queueNote}`
        : `${skater.team.toUpperCase()} PENALTY: ${label}${skater.boxQueued ? ' (QUEUED)' : ''}`,
    };
  }

  /** Attempt a legal WFTDA Star Pass from user's Jammer to nearby in-bounds Home Pivot. */
  tryStarPass(skaters: SkaterEntity[]): RuleEvent | null {
    if (this.mode !== 'playing') return null;
    const user = skaters.find((s) => s.identity.isUser);
    if (!user || user.identity.role !== 'jammer' || user.inBox || user.fouledOut || !user.coords.inBounds) {
      return null;
    }
    const pivot = skaters.find(
      (s) =>
        s.team === 'home' &&
        s.identity.role === 'pivot' &&
        !s.inBox &&
        !s.fouledOut &&
        s.coords.inBounds,
    );
    if (!pivot) return null;

    if (user.position.distanceTo(pivot.position) > STAR_PASS_PROXIMITY_M) return null;

    const wasLead = this.leadTeam === 'home' || user.isLead;
    if (wasLead) {
      // Star Pass while holding Lead forfeits Lead per WFTDA
      this.leadTeam = null;
    }

    const jammerUnwrapped = user.unwrappedS;
    const jammerCoordS = user.coords.s;
    const prevTrip = user.scoringTrip;
    const prevPassed = new Set(user.passedIdsThisPass);
    const prevInitialPassed = new Set(user.initialPassedIds);
    const packAnchorU = this.packValid ? this.packUnwrappedS : pivot.unwrappedS;

    // Swap roles, helmet covers, and transfer user control to the new Jammer
    user.identity.role = 'blocker';
    user.identity.isUser = false;
    user.isLead = false;
    user.scoringTrip = 0;
    user.passedIdsThisPass.clear();
    user.rig.setHelmetCover('blocker');
    user.rig.setUserRing(false);
    user.rig.setLeadGlow(false);
    user.unwrappedS = this.snapToPhaseNear(packAnchorU, user.coords.s);
    user.lastTrackedS = user.coords.s;

    pivot.identity.role = 'jammer';
    pivot.identity.isUser = true;
    pivot.isLead = false;
    pivot.rig.setHelmetCover('jammer');
    pivot.rig.setUserRing(true);
    pivot.rig.setLeadGlow(false);
    pivot.scoringTrip = prevTrip;
    pivot.passedIdsThisPass = prevPassed;
    if (!this.initialTripDone.home) {
      pivot.initialPassedIds = prevInitialPassed;
    }
    pivot.unwrappedS = jammerUnwrapped + signedTrackDelta(jammerCoordS, pivot.coords.s);
    pivot.lastTrackedS = pivot.coords.s;

    this.starPassDone.home = true;
    return {
      kind: 'star_pass',
      team: 'home',
      skater: pivot,
      message: wasLead
        ? `STAR PASS (LEAD FORFEITED)! Now skating as ${pivot.identity.name} #${pivot.identity.number}!`
        : `STAR PASS! Now skating as ${pivot.identity.name} #${pivot.identity.number}!`,
    };
  }

  canStarPass(skaters: SkaterEntity[]): boolean {
    if (this.mode !== 'playing') return false;
    const user = skaters.find((s) => s.identity.isUser);
    if (!user || user.identity.role !== 'jammer' || user.inBox || user.fouledOut || !user.coords.inBounds) {
      return false;
    }
    const pivot = skaters.find(
      (s) =>
        s.team === 'home' &&
        s.identity.role === 'pivot' &&
        !s.inBox &&
        !s.fouledOut &&
        s.coords.inBounds,
    );
    if (!pivot) return false;
    return user.position.distanceTo(pivot.position) <= STAR_PASS_PROXIMITY_M;
  }

  addScore(team: TeamSide, points: number): void {
    if (points <= 0) return;
    if (team === 'home') {
      this.homeScore += points;
      this.homeJamScore += points;
    } else {
      this.awayScore += points;
      this.awayJamScore += points;
    }
  }

  endJam(skaters: SkaterEntity[], endedBy: 'calloff' | 'clock' | 'bout_end'): RuleEvent {
    const isFinalJam = this.boutClock <= 0 && this.period >= TOTAL_PERIODS;
    const actualReason = isFinalJam ? 'bout_end' : endedBy;

    const mvp =
      this.homeJamScore > this.awayJamScore
        ? `Home dominated +${this.homeJamScore - this.awayJamScore}`
        : this.awayJamScore > this.homeJamScore
          ? `Away edged +${this.awayJamScore - this.homeJamScore}`
          : 'Dead heat — tie jam!';

    this.lastJamSummary = {
      period: this.period,
      jamNumber: this.jamNumber,
      homeJamPoints: this.homeJamScore,
      awayJamPoints: this.awayJamScore,
      homeTotalPoints: this.homeScore,
      awayTotalPoints: this.awayScore,
      leadTeam: this.leadTeam,
      endedBy: actualReason,
      homePenalties: this.homeJamPenalties,
      awayPenalties: this.awayJamPenalties,
      apexJumps: this.homeJamApex,
      bigHits: this.homeJamHits,
      mvpLine: mvp,
    };
    this.jamHistory.push(this.lastJamSummary);

    for (const sk of skaters) {
      if (sk.isLead) {
        sk.callOffTimer = 1.1;
      }
      sk.velocity.multiplyScalar(0.25);
    }

    if (actualReason === 'bout_end') {
      this.mode = 'bout_over';
      this.winner =
        this.homeScore > this.awayScore
          ? 'home'
          : this.awayScore > this.homeScore
            ? 'away'
            : 'tie';
    } else {
      this.mode = 'jam_summary';
    }

    return {
      kind: 'jam_end',
      message:
        actualReason === 'calloff'
          ? 'JAM CALLED OFF!'
          : actualReason === 'bout_end'
            ? 'FINAL WHISTLE — BOUT COMPLETE!'
            : 'TIME — JAM COMPLETE!',
    };
  }

  advanceToNextJam(): void {
    if (this.boutClock <= 0 && this.period < TOTAL_PERIODS) {
      this.period += 1;
      this.boutClock = PERIOD_DURATION_SEC;
      this.jamNumber = 1;
    } else {
      this.jamNumber += 1;
    }
  }

  getRulesSnapshot(skaters?: SkaterEntity[]): RulesSnapshot {
    const homePenaltiesInBox = skaters
      ? skaters.filter((s) => s.team === 'home' && s.inBox && !s.fouledOut).length
      : this.homeInBoxCount;
    const awayPenaltiesInBox = skaters
      ? skaters.filter((s) => s.team === 'away' && s.inBox && !s.fouledOut).length
      : this.awayInBoxCount;

    return {
      period: this.period,
      jamNumber: this.jamNumber,
      jamClock: this.jamClock,
      jamDuration: JAM_DURATION_SEC,
      boutClock: this.boutClock,
      leadTeam: this.leadTeam,
      powerJamTeam: this.powerJamTeam,
      homeScore: this.homeScore,
      awayScore: this.awayScore,
      homeJamScore: this.homeJamScore,
      awayJamScore: this.awayJamScore,
      homePenaltiesInBox,
      awayPenaltiesInBox,
      homeFormation: this.homeFormation,
      awayFormation: this.awayFormation,
      packS: this.packS,
      packFrontS: this.packFrontS,
      packRearS: this.packRearS,
      packValid: this.packValid,
      starPassDone: { ...this.starPassDone },
      initialTripDone: { ...this.initialTripDone },
    };
  }

  getBoutState(roster: BoutRoster): BoutState {
    return {
      mode: this.mode,
      period: this.period,
      totalPeriods: TOTAL_PERIODS,
      jamNumber: this.jamNumber,
      homeScore: this.homeScore,
      awayScore: this.awayScore,
      homeName: roster.home.name,
      awayName: roster.away.name,
      homeShort: roster.home.shortName,
      awayShort: roster.away.shortName,
      winner: this.winner,
      preJamCountdown: this.preJamCountdown,
    };
  }
}

// Re-export geometry constants commonly read alongside rules
export const DERBY_TRACK_LENGTH = TRACK_LENGTH;
export const DERBY_JAMMER_S = TRACK_CONSTANTS.JAMMER_LINE_S;
export const DERBY_PIVOT_S = TRACK_CONSTANTS.PIVOT_LINE_S;
