import type { RefereeSignal, SkaterPose, SkaterRole, TeamSide } from '../types';

export interface ReplaySkaterFrame {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pose: SkaterPose;
  speed: number;
  role: SkaterRole;
  isLead: boolean;
  inBox: boolean;
}

export interface ReplayRefFrame {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  signal: RefereeSignal;
}

export interface ReplayFrame {
  t: number;
  jamClock: number;
  homeScore: number;
  awayScore: number;
  leadTeam: TeamSide | null;
  powerJamTeam: TeamSide | null;
  skaters: ReplaySkaterFrame[];
  refs: ReplayRefFrame[];
}

export interface ReplaySample {
  jamClock: number;
  homeScore: number;
  awayScore: number;
  leadTeam: TeamSide | null;
  powerJamTeam: TeamSide | null;
  skaters: ReplaySkaterFrame[];
  refs: ReplayRefFrame[];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function samplePair<T extends { id: string; x: number; y: number; z: number; yaw: number }>(
  prev: T[],
  next: T[],
  alpha: number,
): T[] {
  const nextById = new Map(next.map((item) => [item.id, item]));
  return prev.map((item) => {
    const other = nextById.get(item.id) ?? item;
    return {
      ...item,
      x: lerp(item.x, other.x, alpha),
      y: lerp(item.y, other.y, alpha),
      z: lerp(item.z, other.z, alpha),
      yaw: lerpAngle(item.yaw, other.yaw, alpha),
    };
  });
}

export class JamReplayRecorder {
  private frames: ReplayFrame[] = [];
  private recording = false;
  private elapsed = 0;

  start(): void {
    this.frames = [];
    this.recording = true;
    this.elapsed = 0;
  }

  isRecording(): boolean {
    return this.recording;
  }

  hasReplay(): boolean {
    return this.frames.length >= 2;
  }

  duration(): number {
    return this.frames.length > 0 ? this.frames[this.frames.length - 1].t : 0;
  }

  capture(dt: number, frame: Omit<ReplayFrame, 't'>): void {
    if (!this.recording) return;
    this.elapsed += Math.max(0, dt);
    this.frames.push({ ...frame, t: this.elapsed });
  }

  finish(): void {
    this.recording = false;
  }

  clear(): void {
    this.frames = [];
    this.recording = false;
    this.elapsed = 0;
  }

  sample(time: number): ReplaySample | null {
    if (this.frames.length === 0) return null;
    const clamped = Math.max(0, Math.min(this.duration(), time));
    let hi = this.frames.findIndex((frame) => frame.t >= clamped);
    if (hi <= 0) {
      const frame = this.frames[0];
      return {
        jamClock: frame.jamClock,
        homeScore: frame.homeScore,
        awayScore: frame.awayScore,
        leadTeam: frame.leadTeam,
        powerJamTeam: frame.powerJamTeam,
        skaters: frame.skaters,
        refs: frame.refs,
      };
    }
    if (hi < 0) hi = this.frames.length - 1;
    const prev = this.frames[hi - 1];
    const next = this.frames[hi];
    const span = Math.max(1e-4, next.t - prev.t);
    const alpha = (clamped - prev.t) / span;
    const poseSrc = alpha < 0.5 ? prev : next;
    return {
      jamClock: lerp(prev.jamClock, next.jamClock, alpha),
      homeScore: next.homeScore,
      awayScore: next.awayScore,
      leadTeam: next.leadTeam,
      powerJamTeam: next.powerJamTeam,
      skaters: samplePair(prev.skaters, next.skaters, alpha).map((sk, i) => ({
        ...sk,
        pose: poseSrc.skaters[i]?.pose ?? sk.pose,
        speed: lerp(prev.skaters[i]?.speed ?? sk.speed, next.skaters[i]?.speed ?? sk.speed, alpha),
        role: poseSrc.skaters[i]?.role ?? sk.role,
        isLead: poseSrc.skaters[i]?.isLead ?? sk.isLead,
        inBox: poseSrc.skaters[i]?.inBox ?? sk.inBox,
      })),
      refs: samplePair(prev.refs, next.refs, alpha).map((ref, i) => ({
        ...ref,
        signal: poseSrc.refs[i]?.signal ?? ref.signal,
      })),
    };
  }
}
