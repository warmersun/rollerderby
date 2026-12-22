import type * as THREE from 'three';

export type TeamSide = 'home' | 'away';

export type SkaterRole = 'jammer' | 'pivot' | 'blocker';

export type ControlMode = 'both' | 'offense' | 'defense';

export type FormationId = 'wall' | 'tripod' | 'bridge' | 'sweep';

export type AssistId = 'whip' | 'clear' | 'goat';

export type SkaterPose =
  | 'idle'
  | 'skate'
  | 'sprint'
  | 'juke'
  | 'spin'
  | 'jump'
  | 'hit'
  | 'stumble'
  | 'calloff'
  | 'box';

export type GameMode = 'title' | 'pre_jam' | 'playing' | 'jam_summary' | 'bout_over';

export type PenaltyType =
  | 'back_block'
  | 'cut_track'
  | 'oob_block'
  | 'multiplayer'
  | 'out_of_play'
  | 'direction'
  | 'failure_to_reform';

export type AudioCue =
  | 'whistle_start'
  | 'whistle_lead'
  | 'whistle_jam_end'
  | 'whistle_penalty'
  | 'juke'
  | 'spin'
  | 'jump'
  | 'land'
  | 'hit_light'
  | 'hit_heavy'
  | 'score'
  | 'apex_jump'
  | 'star_pass'
  | 'formation'
  | 'crowd_cheer'
  | 'countdown_tick'
  | 'coach_shout';

export type ToastTone = 'info' | 'score' | 'lead' | 'warning' | 'penalty' | 'trick';

export type RefereeSignal = 'none' | 'lead' | 'penalty' | 'jam_end';

export interface TeamPalette {
  primary: string;
  secondary: string;
  accent: string;
  text: string;
}

export interface SkaterIdentity {
  id: string;
  team: TeamSide;
  role: SkaterRole;
  name: string;
  number: string;
  isUser: boolean;
  hairColor: string;
  skinTone: string;
  heightScale: number;
}

export interface TeamRoster {
  side: TeamSide;
  name: string;
  shortName: string;
  palette: TeamPalette;
  skaters: SkaterIdentity[];
}

export interface BoutRoster {
  home: TeamRoster;
  away: TeamRoster;
}

export interface SkaterRig {
  group: THREE.Group;
  setHelmetCover(role: SkaterRole): void;
  setLeadGlow(active: boolean): void;
  setUserRing(active: boolean): void;
  recoil(nx: number, nz: number, impact: 'bump' | 'light' | 'heavy'): void;
  setWheelSpeed(speed: number): void;
  setTurnLean?(leanRad: number): void;
  updateAnimation(pose: SkaterPose, dt: number, intensity?: number, phase?: number): void;
  dispose(): void;
}

export interface RefereeRig {
  group: THREE.Group;
  updateAnimation(speed: number, dt: number, signaling?: RefereeSignal): void;
  dispose(): void;
}

export interface SoundSystem {
  unlock(): void;
  play(cue: AudioCue, intensity?: number): void;
  speakCoach?(text: string): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  setMasterVolume(vol: number): void;
  dispose(): void;
}

export interface ParticleSystem {
  emitBurst(
    position: THREE.Vector3,
    color: string | number,
    count: number,
    speed?: number,
    spread?: number,
    size?: number,
    life?: number,
  ): void;
  emitImpactSparks(position: THREE.Vector3, normal?: THREE.Vector3, intensity?: number): void;
  emitSkateDust(position: THREE.Vector3, velocity: THREE.Vector3, intensity?: number): void;
  emitApexBurst(position: THREE.Vector3, color?: string | number): void;
  emitScoreConfetti(position: THREE.Vector3, primaryColor: string | number, accentColor: string | number): void;
  emitStarPassGlint(position: THREE.Vector3): void;
  update(dt: number): void;
  dispose(): void;
}

export interface TrackCoords {
  s: number;
  lateral: number;
  width: number;
  inBounds: boolean;
  distOutside: number;
  isTurn: boolean;
  isApexZone: boolean;
}

export interface TrackBoundsSample {
  inner: THREE.Vector3;
  outer: THREE.Vector3;
  center: THREE.Vector3;
  width: number;
  rIn: number;
  rOut: number;
  normal: THREE.Vector3;
  tangent: THREE.Vector3;
}

export interface PenaltyBoxSeat {
  index: number;
  team: TeamSide;
  position: THREE.Vector3;
  yaw: number;
}

export interface RadarBlip {
  id: string;
  team: TeamSide;
  role: SkaterRole;
  isUser: boolean;
  x: number;
  z: number;
  yaw: number;
  inBox: boolean;
  isLead: boolean;
  inBounds: boolean;
  number: string;
}

export interface ActionPrompt {
  key: string;
  label: string;
  tone: ToastTone;
  active: boolean;
}

export interface RulesSnapshot {
  period: number;
  jamNumber: number;
  jamClock: number;
  jamDuration: number;
  boutClock: number;
  leadTeam: TeamSide | null;
  powerJamTeam: TeamSide | null;
  homeScore: number;
  awayScore: number;
  homeJamScore: number;
  awayJamScore: number;
  homePenaltiesInBox: number;
  awayPenaltiesInBox: number;
  homeFormation: FormationId;
  awayFormation: FormationId;
  packS: number;
  packFrontS: number;
  packRearS: number;
  packValid: boolean;
  starPassDone: Record<TeamSide, boolean>;
  initialTripDone: Record<TeamSide, boolean>;
}

export interface TrickCooldowns {
  juke: number;
  jukeMax: number;
  spin: number;
  spinMax: number;
  jump: number;
  jumpMax: number;
  block: number;
  blockMax: number;
  callOffReady: boolean;
  starPassReady: boolean;
}

export interface UserTelemetry {
  id: string;
  name: string;
  number: string;
  team: TeamSide;
  role: SkaterRole;
  speed: number;
  maxSpeed: number;
  stamina: number;
  maxStamina: number;
  isLead: boolean;
  inBounds: boolean;
  isAirborne: boolean;
  inPenaltyBox: boolean;
  penaltyTimeLeft: number;
  lastPenalty: PenaltyType | null;
  scoringTrip: number;
  pointsThisJam: number;
  lapProgress: number;
  comboCount: number;
  trickName: string | null;
  trickTimer: number;
  formation: FormationId;
  penaltiesCount: number;
  fouledOut: boolean;
  penaltySeated: boolean;
  outOfPlayWarning: boolean;
  directionWarning: boolean;
}

export interface JamSummary {
  period: number;
  jamNumber: number;
  homeJamPoints: number;
  awayJamPoints: number;
  homeTotalPoints: number;
  awayTotalPoints: number;
  leadTeam: TeamSide | null;
  endedBy: 'calloff' | 'clock' | 'bout_end';
  homePenalties: number;
  awayPenalties: number;
  apexJumps: number;
  bigHits: number;
  mvpLine: string;
}

export interface BoutState {
  mode: GameMode;
  period: number;
  totalPeriods: number;
  jamNumber: number;
  homeScore: number;
  awayScore: number;
  homeName: string;
  awayName: string;
  homeShort: string;
  awayShort: string;
  winner: TeamSide | 'tie' | null;
  preJamCountdown: number;
}

export type JevConnectionStatus = 'idle' | 'connecting' | 'live' | 'error';

export interface JevAgentStatus {
  status: JevConnectionStatus;
  label: string;
  latencyMs: number | null;
  calls: number;
  lastError: string | null;
}

export interface CoachShoutout {
  keyHint: string;
  shout: string;
  detail: string;
  urgency: 'high' | 'normal';
  seq: number;
}

export interface JevTelemetrySnapshot {
  jammer: JevAgentStatus;
  awayDefense: JevAgentStatus;
  referee: JevAgentStatus;
  coach: JevAgentStatus;
  homeAuto: JevAgentStatus;
}

export interface HudSnapshot {
  mode: GameMode;
  bout: BoutState;
  rules: RulesSnapshot;
  user: UserTelemetry;
  cooldowns: TrickCooldowns;
  radar: RadarBlip[];
  radarReferees: Array<{ id: string; role: 'jam_ref' | 'pack_ref'; x: number; z: number; yaw: number }>;
  homePalette: TeamPalette;
  awayPalette: TeamPalette;
  prompts: ActionPrompt[];
  jamSummary: JamSummary | null;
  muted: boolean;
  roleChoice: SkaterRole;
  controlMode: ControlMode;
  controlsHintVisible: boolean;
  paused: boolean;
  cameraLabel: string;
  packGapMeters: number;
  packAheadLabel: string;
  speedKph: number;
  jev: JevTelemetrySnapshot;
  coachEnabled: boolean;
  coachShoutout: CoachShoutout | null;
  penaltyTakeoverAvailable: boolean;
  penaltyTakeoverActive: boolean;
  penaltyDefensePhase: 'reporting' | 'seated' | 'handoff' | 'pack' | null;
  jammerReturnNotice: boolean;
  boxedJammerTimeLeft: number;
  boxedJammerSeated: boolean;
  activeAssist: AssistId | null;
  assistAvailable: boolean;
}

export interface JumbotronState {
  homeName: string;
  awayName: string;
  homeColor: string;
  awayColor: string;
  homeScore: number;
  awayScore: number;
  period: number;
  jamNumber: number;
  jamClock: number;
  boutClock: number;
  leadTeam: TeamSide | null;
  powerJamTeam: TeamSide | null;
  mode: GameMode;
  bannerText?: string;
}

export interface DebugApi {
  getState: () => HudSnapshot;
  getSkaters: () => Array<{
    id: string;
    team: TeamSide;
    role: SkaterRole;
    x: number;
    y: number;
    z: number;
    s: number;
    lateral: number;
    speed: number;
    inBox: boolean;
    isLead: boolean;
    isUser: boolean;
    pose: SkaterPose;
  }>;
  setMode: (mode: GameMode) => void;
  startJam: () => void;
  callOffJam: () => void;
  triggerFormation: (formation: FormationId) => void;
  triggerAssist: (assist: AssistId) => void;
  triggerStarPass: () => void;
  sendToPenaltyBox: (id: string, type?: PenaltyType) => void;
  setJamClock: (seconds: number) => void;
  teleportUser: (s: number, lateral?: number, y?: number) => void;
  addScore: (team: TeamSide, points: number) => void;
  setCameraPreset: (preset: 'chase' | 'broadcast' | 'apex' | 'overhead') => void;
  getTrackInfo: () => { length: number; pivotS: number; jammerS: number };
  getJevStatus: () => JevTelemetrySnapshot;
  setCoachEnabled?: (enabled: boolean) => void;
  setControlMode?: (mode: ControlMode) => void;
  togglePenaltyDefenseTakeover?: () => boolean;
}

declare global {
  interface Window {
    __DERBY_DEBUG__?: DebugApi;
  }
}
