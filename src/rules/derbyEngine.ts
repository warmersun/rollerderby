import type { SkaterEntity } from '../entities/playerController';
import {
  TRACK_CONSTANTS,
  TRACK_LENGTH,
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
export const PERIOD_DURATION_SEC = 600; // 10:00 period (snappy playable bout!)
export const TOTAL_PERIODS = 2;
export const FOUL_OUT_LIMIT = 7;
export const USER_BOX_SECONDS = 5.0; // Brisk 5s sit in the box once seated (representing 30s)
export const AI_BOX_SECONDS = 24.0;
const PACK_CLUSTER_GAP_M = 3.2; // ~10.5 ft WFTDA proximity gap between adjacent blockers

export interface PersistentStats {
  apexJumps: number;
  bigHits: number;
  jukesAndSpins: number;
  leadJams: number;
  homePenalties: number;
  awayPenalties: number;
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
  message: string;
}

export class DerbyEngine {
  mode: GameMode = 'title';
  period = 1;
  jamNumber = 1;
  jamClock = JAM_DURATION_SEC;
  boutClock = PERIOD_DURATION_SEC;
  preJamCountdown = 3.0;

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
      this.hasSavedBout = this.jamNumber > 1 || this.homeScore > 0 || this.awayScore > 0 || this.period > 1;
      return parsed;
    } catch {
      return null;
    }
  }

  hasResumableBout(): boolean {
    return this.hasSavedBout;
  }

  save(roster: BoutRoster, userJammerName: string, userJammerNumber: string): void {
    try {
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
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      this.hasSavedBout = this.jamNumber > 1 || this.homeScore > 0 || this.awayScore > 0 || this.period > 1;
    } catch {
      // Ignore storage quota errors in restricted sandboxes
    }
  }

  resetBout(): void {
    this.period = 1;
    this.jamNumber = 1;
    this.jamClock = JAM_DURATION_SEC;
    this.boutClock = PERIOD_DURATION_SEC;
    this.preJamCountdown = 2.6;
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

  /** Line up all 10 skaters legally at Jammer/Pivot lines before whistle. */
  lineupSkaters(skaters: SkaterEntity[]): void {
    const homeBlockers = skaters.filter((s) => s.team === 'home' && s.identity.role !== 'jammer');
    const awayBlockers = skaters.filter((s) => s.team === 'away' && s.identity.role !== 'jammer');
    const homeJammer = skaters.find((s) => s.team === 'home' && s.identity.role === 'jammer');
    const awayJammer = skaters.find((s) => s.team === 'away' && s.identity.role === 'jammer');

    // Home blockers line up between Jammer & Pivot lines (s ∈ [1.4, 8.6]) matching chosen homeFormation
    homeBlockers.forEach((sk, i) => {
      let s = 2.6;
      let lat = 0;
      if (this.homeFormation === 'wall') {
        s = 3.2 + (i === 1 || i === 2 ? 0.12 : -0.12);
        lat = (i - 1.5) * 0.85;
      } else if (this.homeFormation === 'tripod') {
        if (i === 0) {
          s = 2.55;
          lat = 0;
        } else if (i === 1) {
          s = 3.55;
          lat = -0.9;
        } else if (i === 2) {
          s = 3.55;
          lat = 0.9;
        } else {
          s = 4.65;
          lat = 0.95;
        }
      } else if (this.homeFormation === 'bridge') {
        if (i < 2) {
          s = 1.85;
          lat = i === 0 ? -0.8 : 0.8;
        } else {
          s = 4.45;
          lat = i === 2 ? -0.8 : 0.8;
        }
      } else {
        // 'sweep': aggressive front line ready to clear lanes ahead of user jammer
        s = 4.05 + (i % 2) * 0.7;
        lat = (i - 1.5) * 0.82;
      }
      this.placeAt(sk, s, lat);
      sk.unwrappedS = s;
      sk.lastTrackedS = sk.coords.s;
    });

    awayBlockers.forEach((sk, i) => {
      const s = 5.9 + (i < 2 ? 0 : 1.15);
      const lat = i % 2 === 0 ? -0.95 : 0.95;
      this.placeAt(sk, s, lat);
      sk.unwrappedS = s;
      sk.lastTrackedS = sk.coords.s;
    });

    if (homeJammer) {
      this.placeAt(homeJammer, wrapS(-0.65), -0.95);
      homeJammer.unwrappedS = -0.65;
      homeJammer.lastTrackedS = homeJammer.coords.s;
    }
    if (awayJammer) {
      this.placeAt(awayJammer, wrapS(-0.65), 0.95);
      awayJammer.unwrappedS = -0.65;
      awayJammer.lastTrackedS = awayJammer.coords.s;
    }

    for (const sk of skaters) {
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
      sk.oobExitS = 0;
      sk.oobAheadIds.clear();
      sk.oobBypassTimer = 0;
      sk.hadApexTakeoff = false;
      sk.apexTakeoffUnwrappedS = 0;
      sk.wentOverInfieldInAir = false;
      sk.lastSafeInBoundsS = sk.coords.s;
      sk.wasInBounds = true;
      sk.prevYaw = sk.yaw;
      sk.stumbleTimer = 0;
      sk.evadeTimer = 0;
      sk.spinTimer = 0;
      sk.hitActiveTimer = 0;
      sk.callOffTimer = 0;
      sk.hitFlashTimer = 0;
      sk.rig.setHitFlash(false);
      sk.pose = 'idle';
      sk.inBox = false;
      sk.boxTimer = 0;
      sk.stamina = sk.maxStamina;
      sk.rig.group.position.copy(sk.position);
      sk.rig.group.rotation.set(0, sk.yaw, 0);
    }

    const lineupBlockers = [...homeBlockers, ...awayBlockers];
    if (lineupBlockers.length > 0) {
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
    } else {
      this.packUnwrappedS = 4.6;
      this.packFrontUnwrappedS = 6.9;
      this.packRearUnwrappedS = 2.4;
      this.packS = 4.6;
      this.packFrontS = 6.9;
      this.packRearS = 2.4;
    }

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
    this.jamClock = JAM_DURATION_SEC;
    this.packS = 4.6;
    this.packFrontS = 6.9;
    this.packRearS = 2.4;
    this.packValid = true;
  }

  private placeAt(sk: SkaterEntity, s: number, lateral: number): void {
    const pos = trackToWorld(s, lateral);
    sk.position.set(pos.x, 0, pos.z);
    sk.yaw = Math.PI * 0.5; // Bottom straightaway faces +X
    sk.coords = worldToTrackCoords(pos.x, pos.z);
  }

  beginPreJam(skaters: SkaterEntity[]): void {
    this.mode = 'pre_jam';
    this.preJamCountdown = 2.2;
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

  updatePackAndTrackCoords(skaters: SkaterEntity[]): void {
    const blockers: SkaterEntity[] = [];
    for (const sk of skaters) {
      const prevS = sk.lastTrackedS;
      const newCoords = worldToTrackCoords(sk.position.x, sk.position.z);
      if (!sk.inBox) {
        sk.unwrappedS += signedTrackDelta(prevS, newCoords.s);
      }
      sk.lastTrackedS = newCoords.s;
      sk.coords = newCoords;
      if (sk.coords.inBounds) {
        sk.lastSafeInBoundsS = sk.coords.s;
      }
      if (!sk.inBox && sk.identity.role !== 'jammer' && sk.coords.inBounds) {
        blockers.push(sk);
      }
    }

    if (blockers.length < 2) {
      this.packValid = false;
      return;
    }

    // Find largest connected cluster of in-bounds blockers within PACK_CLUSTER_GAP_M
    const visited = new Set<number>();
    let bestCluster: SkaterEntity[] = [];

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
          if (gap <= PACK_CLUSTER_GAP_M) {
            visited.add(j);
            queue.push(j);
          }
        }
      }

      if (cluster.length > bestCluster.length) {
        bestCluster = cluster;
      }
    }

    if (bestCluster.length < 2) {
      this.packValid = false;
      return;
    }

    let minU = Infinity;
    let maxU = -Infinity;
    for (const b of bestCluster) {
      if (b.unwrappedS < minU) minU = b.unwrappedS;
      if (b.unwrappedS > maxU) maxU = b.unwrappedS;
    }

    this.packValid = true;
    this.packRearUnwrappedS = minU;
    this.packFrontUnwrappedS = maxU;
    this.packUnwrappedS = 0.5 * (minU + maxU);
    this.packRearS = wrapS(minU);
    this.packFrontS = wrapS(maxU);
    this.packS = wrapS(this.packUnwrappedS);
  }

  /** Step clocks, penalty box timers, Lead Jammer check, and scoring passes. */
  step(dt: number, skaters: SkaterEntity[]): RuleEvent[] {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    const events: RuleEvent[] = [];

    if (this.mode !== 'playing') return events;

    // Clocks
    this.jamClock = Math.max(0, this.jamClock - safeDt);
    this.boutClock = Math.max(0, this.boutClock - safeDt);

    this.updatePackAndTrackCoords(skaters);

    // Tick Penalty Box timers (only once skater has actually reached chair & sat down)
    for (const sk of skaters) {
      if (!sk.inBox) continue;
      if (sk.pose !== 'box') continue;
      sk.boxTimer = Math.max(0, sk.boxTimer - safeDt);
      if (sk.boxTimer <= 0) {
        sk.inBox = false;
        const releaseS = wrapS(this.packRearS - 2.5);
        const reenter = trackToWorld(releaseS, sk.team === 'home' ? -1.4 : 1.4);
        const tangent = getTrackTangent(releaseS);
        sk.position.set(reenter.x, 0, reenter.z);
        sk.velocity.set(0, 0, 0);
        sk.yaw = Math.atan2(tangent.x, tangent.z);
        sk.pose = 'skate';
        sk.coords = worldToTrackCoords(sk.position.x, sk.position.z);
        sk.lastTrackedS = sk.coords.s;
        if (sk.identity.role === 'jammer') {
          const maxAllowed =
            this.packRearUnwrappedS + sk.scoringTrip * TRACK_LENGTH - 2.5;
          sk.unwrappedS = this.snapToPhaseNear(Math.min(sk.unwrappedS, maxAllowed), releaseS);
        } else {
          sk.unwrappedS = this.snapToPhaseNear(this.packRearUnwrappedS - 2.5, releaseS);
        }
        events.push({
          kind: 'box_release',
          team: sk.team,
          skater: sk,
          message: sk.identity.isUser
            ? 'Back on the track!'
            : `${sk.identity.name} released from Penalty Box`,
        });
      }
    }

    // Strict WFTDA OOB / Cut-Track detection for both Jammers (inside infield OR outside edge!)
    for (const sk of skaters) {
      if (sk.inBox || sk.identity.role !== 'jammer') continue;

      const oppTeam: TeamSide = sk.team === 'home' ? 'away' : 'home';
      const oppActive = skaters.filter((o) => o.team === oppTeam && !o.inBox);

      // Stepping out of bounds while grounded
      if (sk.wasInBounds && !sk.coords.inBounds && sk.grounded && !sk.hadApexTakeoff) {
        sk.oobActive = true;
        sk.oobExitS = sk.lastSafeInBoundsS;
        sk.oobBypassTimer = 0;
        sk.oobAheadIds.clear();
        for (const o of oppActive) {
          if (o.unwrappedS > sk.unwrappedS - 0.35) {
            sk.oobAheadIds.add(o.id);
          }
        }
      }

      // While out of bounds: catch blatant mid-bypass cutting immediately
      if (!sk.coords.inBounds && sk.oobActive && sk.grounded) {
        let overtakenWhileOob = 0;
        for (const o of oppActive) {
          if (sk.oobAheadIds.has(o.id) && sk.unwrappedS > o.unwrappedS + 0.5) {
            overtakenWhileOob++;
          }
        }
        if (overtakenWhileOob >= 1 && sk.coords.distOutside > 0.6) {
          sk.oobBypassTimer += safeDt;
        }
        if (
          overtakenWhileOob >= 2 ||
          (overtakenWhileOob >= 1 && sk.coords.distOutside > 0.6 && sk.oobBypassTimer >= 0.45)
        ) {
          const pen = this.issuePenalty(sk, skaters, 'cut_track');
          events.push({ ...pen, penaltyCountPassed: overtakenWhileOob } as RuleEvent & {
            penaltyCountPassed?: number;
          });
          sk.oobActive = false;
          sk.oobAheadIds.clear();
          sk.oobBypassTimer = 0;
          continue;
        }
      }

      // Re-entering in bounds: if ANY opposing skater who was ahead is now behind -> immediate Cut Track!
      if (!sk.wasInBounds && sk.coords.inBounds && sk.grounded && sk.oobActive) {
        let cutCount = 0;
        for (const o of oppActive) {
          if (sk.oobAheadIds.has(o.id) && sk.unwrappedS > o.unwrappedS + 0.35) {
            cutCount++;
          }
        }
        sk.oobActive = false;
        sk.oobAheadIds.clear();
        sk.oobBypassTimer = 0;
        if (cutCount > 0) {
          const pen = this.issuePenalty(sk, skaters, 'cut_track');
          events.push(pen);
          continue;
        }
      }
    }

    // Power Jam check (one jammer in box, other out)
    const homeJammer = skaters.find((s) => s.team === 'home' && s.identity.role === 'jammer');
    const awayJammer = skaters.find((s) => s.team === 'away' && s.identity.role === 'jammer');
    if (homeJammer?.inBox && !awayJammer?.inBox) {
      this.powerJamTeam = 'away';
    } else if (awayJammer?.inBox && !homeJammer?.inBox) {
      this.powerJamTeam = 'home';
    } else {
      this.powerJamTeam = null;
    }

    // Evaluate Initial Pass -> Lead Jammer & Scoring Passes using exact continuous unwrappedS!
    for (const jammer of [homeJammer, awayJammer]) {
      if (!jammer || jammer.inBox) continue;

      const oppTeam: TeamSide = jammer.team === 'home' ? 'away' : 'home';
      const oppBlockers = skaters.filter((s) => s.team === oppTeam && s.identity.role !== 'jammer');
      const oppBoxBlockers = oppBlockers.filter((b) => b.inBox);
      const legallyInBounds = jammer.coords.inBounds && !jammer.oobActive;

      if (!this.initialTripDone[jammer.team]) {
        // Initial Pass: Jammer must genuinely pass opposing blockers forward in-bounds
        for (const b of oppBlockers) {
          if (b.inBox) continue;
          if (jammer.unwrappedS > b.unwrappedS + 0.35 && legallyInBounds) {
            jammer.initialPassedIds.add(b.id);
          }
        }

        const needed = Math.max(2, oppBlockers.length - oppBoxBlockers.length);
        const passedAllActive = jammer.initialPassedIds.size >= needed;
        const exitedFront =
          jammer.unwrappedS > this.packFrontUnwrappedS + 1.6 &&
          this.jamClock < JAM_DURATION_SEC - 2.0;

        if (legallyInBounds && passedAllActive && exitedFront) {
          this.initialTripDone[jammer.team] = true;
          jammer.scoringTrip = 1;
          jammer.passedIdsThisPass.clear();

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
        // Scoring Pass k >= 1: compare against blocker's unwrappedS + k * TRACK_LENGTH
        const k = Math.max(1, jammer.scoringTrip);
        for (const b of oppBlockers) {
          if (b.inBox) continue;
          const lapTarget = b.unwrappedS + k * TRACK_LENGTH + 0.35;
          if (jammer.unwrappedS > lapTarget && legallyInBounds && !jammer.passedIdsThisPass.has(b.id)) {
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

        // Bonus point for opposing blockers currently seated in the Penalty Box during a legal scoring pass
        if (legallyInBounds && jammer.passedIdsThisPass.size > 0) {
          for (const boxB of oppBoxBlockers) {
            if (!jammer.passedIdsThisPass.has(boxB.id)) {
              jammer.passedIdsThisPass.add(boxB.id);
              this.addScore(jammer.team, 1);
              events.push({
                kind: 'score',
                team: jammer.team,
                skater: jammer,
                points: 1,
                message:
                  jammer.team === 'home'
                    ? `+1 BOX POINT!`
                    : `AWAY +1 BOX POINT`,
              });
            }
          }
        }

        // Pass completion: exit front of pack on lap k to begin scoring trip k + 1
        if (
          jammer.unwrappedS > this.packFrontUnwrappedS + k * TRACK_LENGTH + 2.2 &&
          jammer.passedIdsThisPass.size > 0
        ) {
          jammer.scoringTrip += 1;
          jammer.passedIdsThisPass.clear();
        }
      }
    }

    // Track last in-bounds flag for cut-track detection
    for (const sk of skaters) {
      sk.wasInBounds = sk.coords.inBounds;
    }

    // Jam clock expired
    if (this.jamClock <= 0) {
      const ev = this.endJam(skaters, this.boutClock <= 0 && this.period >= TOTAL_PERIODS ? 'bout_end' : 'clock');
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
      // Legal Apex Jump: credit opposing blockers cleanly jumped without triggering oobActive
      user.oobActive = false;
      user.oobAheadIds.clear();
      user.oobBypassTimer = 0;
      const oppTeam: TeamSide = user.team === 'home' ? 'away' : 'home';
      const takeoffU = user.apexTakeoffUnwrappedS;
      const k = this.initialTripDone[user.team] ? Math.max(1, user.scoringTrip) : 0;
      for (const b of skaters) {
        if (b.team !== oppTeam || b.inBox || b.identity.role === 'jammer') continue;
        const bRef = b.unwrappedS + k * TRACK_LENGTH;
        if (bRef > takeoffU - 0.35 && bRef < user.unwrappedS + 0.35) {
          if (!this.initialTripDone[user.team]) {
            user.initialPassedIds.add(b.id);
          }
        }
      }
      return {
        kind: 'apex_jump',
        event: {
          kind: 'apex_jump',
          team: 'home',
          skater: user,
          message: crossedInfield ? 'CLEAN APEX JUMP! +STYLE!' : 'HIGH APEX LEAP!',
        },
      };
    }

    if (!user.coords.inBounds && user.coords.lateral < 0 && jumpDist > 2.0) {
      const skippedOpp = skaters.some(
        (b) =>
          b.team !== user.team &&
          !b.inBox &&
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

  issuePenalty(skater: SkaterEntity, allSkaters: SkaterEntity[], type: PenaltyType): RuleEvent {
    const seatsTaken = new Set(
      allSkaters.filter((s) => s.team === skater.team && s.inBox).map((s) => s.boxSeatIndex),
    );
    let seatIdx = 0;
    while (seatsTaken.has(seatIdx) && seatIdx < 2) seatIdx++;

    skater.inBox = true;
    skater.boxSeatIndex = seatIdx;
    skater.boxTimer = skater.identity.isUser ? USER_BOX_SECONDS : AI_BOX_SECONDS;
    skater.penaltiesCount += 1;
    skater.jamPenaltiesCount += 1;
    skater.lastPenalty = type;
    skater.oobActive = false;
    skater.oobAheadIds.clear();
    skater.oobBypassTimer = 0;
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

    const label =
      type === 'back_block'
        ? 'BACK BLOCK'
        : type === 'cut_track'
          ? 'CUT TRACK'
          : type === 'oob_block'
            ? 'OOB BLOCK'
            : 'PENALTY';

    if (skater.penaltiesCount >= FOUL_OUT_LIMIT && skater.identity.isUser) {
      return {
        kind: 'foul_out',
        team: skater.team,
        skater,
        penalty: type,
        message: `${label} — FOUL OUT WARNING (${skater.penaltiesCount}/${FOUL_OUT_LIMIT})!`,
      };
    }

    return {
      kind: 'penalty',
      team: skater.team,
      skater,
      penalty: type,
      message: skater.identity.isUser
        ? `PENALTY: ${label} — BOX (${USER_BOX_SECONDS}s)`
        : `${skater.team.toUpperCase()} PENALTY: ${label}`,
    };
  }

  /** Attempt a legal WFTDA Star Pass from user's Jammer to nearby in-bounds Home Pivot. */
  tryStarPass(skaters: SkaterEntity[]): RuleEvent | null {
    const user = skaters.find((s) => s.identity.isUser);
    if (!user || user.identity.role !== 'jammer' || user.inBox || this.leadTeam === 'home') {
      return null;
    }
    const pivot = skaters.find(
      (s) => s.team === 'home' && s.identity.role === 'pivot' && !s.inBox && s.coords.inBounds,
    );
    if (!pivot) return null;

    const dist = user.position.distanceTo(pivot.position);
    if (dist > 2.8) return null;

    // Swap roles, helmet covers, and transfer user control to the new Jammer!
    user.identity.role = 'blocker';
    user.identity.isUser = false;
    user.rig.setHelmetCover('blocker');
    user.rig.setUserRing(false);
    user.rig.setLeadGlow(false);

    pivot.identity.role = 'jammer';
    pivot.identity.isUser = true;
    pivot.rig.setHelmetCover('jammer');
    pivot.rig.setUserRing(true);
    pivot.scoringTrip = user.scoringTrip;
    pivot.passedIdsThisPass = new Set(user.passedIdsThisPass);
    pivot.unwrappedS = user.unwrappedS + signedTrackDelta(user.coords.s, pivot.coords.s);
    pivot.lastTrackedS = pivot.coords.s;

    this.starPassDone.home = true;
    return {
      kind: 'star_pass',
      team: 'home',
      skater: pivot,
      message: `STAR PASS! Now skating as ${pivot.identity.name} #${pivot.identity.number}!`,
    };
  }

  canStarPass(skaters: SkaterEntity[]): boolean {
    if (this.mode !== 'playing' || this.leadTeam === 'home') return false;
    const user = skaters.find((s) => s.identity.isUser);
    if (!user || user.identity.role !== 'jammer' || user.inBox) return false;
    const pivot = skaters.find(
      (s) => s.team === 'home' && s.identity.role === 'pivot' && !s.inBox && s.coords.inBounds,
    );
    if (!pivot) return false;
    return user.position.distanceTo(pivot.position) <= 2.8;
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

  getRulesSnapshot(): RulesSnapshot {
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
      homePenaltiesInBox: 0,
      awayPenaltiesInBox: 0,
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
