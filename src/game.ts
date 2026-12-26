import * as THREE from 'three';
import { SkaterAiController, type RefAgent } from './ai/skaterAi';
import { SoundSystemImpl } from './audio/sound';
import { generateBoutRoster, getSuggestedDerbyNames } from './data/derbyNames';
import { CameraRig, type CameraPreset } from './entities/cameraRig';
import {
  PACK_CRUISE_SPEED,
  PlayerController,
  SPRINT_SPEED,
  WHIP_BOOST_SECONDS,
  applyWhipBoost,
  resolveSkaterCollisions,
  type SkaterEntity,
} from './entities/playerController';
import { createRefereeRig, createSkaterRig } from './entities/skaterModel';
import { ParticleSystemImpl } from './fx/particles';
import { DerbyEngine, FOUL_OUT_LIMIT } from './rules/derbyEngine';
import {
  TRACK_CONSTANTS,
  TRACK_LENGTH,
  getTrackTangent,
  signedTrackDelta,
  trackToWorld,
  worldToTrackCoords,
  wrapS,
} from './track/geometry';
import { JamReplayRecorder } from './replay/jamReplay';
import { HudController, type BoutOverStats } from './ui/hud';
import { buildArena, type ArenaHandle } from './world/arena';
import type {
  ActionPrompt,
  AssistId,
  BoutRoster,
  ControlMode,
  DebugApi,
  FormationId,
  GameMode,
  HudSnapshot,
  JevTelemetrySnapshot,
  JumbotronState,
  PenaltyType,
  RadarBlip,
  RefereeSignal,
  SkaterIdentity,
  TeamSide,
} from './types';

const CONTROL_MODE_STORAGE_KEY = 'rollerderby_control_mode';

interface SimDebugAlias {
  startJam: () => void;
  nextJam: () => void;
  resetBout: () => void;
  setUserJammerName: (name: string, number?: string) => void;
  getState: () => HudSnapshot;
  getSkaters: ReturnType<DebugApi['getSkaters']> extends infer R ? () => R : never;
  triggerAction: (action: 'jump' | 'juke' | 'spin' | 'hit' | 'calloff' | 'starpass' | 'recenter') => void;
  setFormation: (formation: FormationId) => void;
  callAssist: (assist: AssistId) => void;
  teleportUser: (s: number, lateral?: number, y?: number) => void;
  issueTestPenalty: (type?: PenaltyType) => void;
  getJevStatus: () => JevTelemetrySnapshot;
  setCoachEnabled: (enabled: boolean) => void;
  setControlMode: (mode: ControlMode) => void;
  togglePenaltyDefenseTakeover: () => boolean;
}

declare global {
  interface Window {
    __DERBY_SIM__?: SimDebugAlias;
  }
}

export class RollerDerbyGame {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly arena: ArenaHandle;
  private readonly sound: SoundSystemImpl;
  private readonly particles: ParticleSystemImpl;
  private readonly cameraRig: CameraRig;
  private readonly player: PlayerController;
  private readonly ai: SkaterAiController;
  private readonly engine: DerbyEngine;
  private readonly hud: HudController;

  private roster: BoutRoster;
  private skaters: SkaterEntity[] = [];
  private refs: RefAgent[] = [];
  private userJammerName = 'Nova Blitz';
  private userJammerNumber = '42';
  private controlMode: ControlMode = 'both';

  private rafId = 0;
  private lastTime = 0;
  private elapsed = 0;
  private lastCountdownWhole = 4;
  private activeTrickLabel: string | null = null;
  private activeTrickTimer = 0;
  private comboCount = 0;
  private comboTimer = 0;
  private hudThrottle = 0;
  private disposed = false;
  private lastCameraPreset: CameraPreset = 'chase';
  private penaltyBoxTakeoverJammerId: string | null = null;
  private jammerReturnNoticeTimer = 0;
  private readonly jamReplay = new JamReplayRecorder();
  private replayActive = false;
  private replayTime = 0;
  private replayCameraPreset: CameraPreset = 'chase';
  private replayPeriod = 1;
  private replayJamNumber = 1;
  private readonly passiveFoulCooldowns = new Map<string, number>();

  private readonly onResize: () => void;
  private readonly onFirstGesture: () => void;
  private readonly onKeyDown: (e: KeyboardEvent) => void;
  private readonly onMouseDown: (e: MouseEvent) => void;
  private readonly onContextMenu: (e: MouseEvent) => void;

  constructor(container: HTMLElement, hudRoot: HTMLElement) {
    this.container = container;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0c111d');
    this.scene.fog = new THREE.FogExp2('#0c111d', 0.0115);

    this.camera = new THREE.PerspectiveCamera(
      56,
      (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight),
      0.15,
      120,
    );

    this.arena = buildArena(this.scene, this.renderer);
    this.sound = new SoundSystemImpl();
    this.particles = new ParticleSystemImpl(this.scene);
    this.cameraRig = new CameraRig(this.camera, this.renderer.domElement);
    this.player = new PlayerController(this.sound, this.particles);
    this.ai = new SkaterAiController(this.sound, this.particles);
    this.engine = new DerbyEngine();

    // Load persisted control mode (default 'both')
    try {
      const savedMode = localStorage.getItem(CONTROL_MODE_STORAGE_KEY);
      if (savedMode === 'both' || savedMode === 'offense' || savedMode === 'defense') {
        this.controlMode = savedMode;
      }
    } catch {
      this.controlMode = 'both';
    }
    this.ai.resetHomeAuto(this.controlMode);

    // Load saved bout or create fresh roster
    const saved = this.engine.loadSaved();
    if (saved) {
      this.roster = saved.roster;
      this.userJammerName = saved.userJammerName || 'Nova Blitz';
      this.userJammerNumber = saved.userJammerNumber || '42';
    } else {
      this.roster = generateBoutRoster(this.userJammerName, this.userJammerNumber);
    }
    this.applyControlModeToRoster(this.controlMode);

    this.buildSkaterRigs();
    this.buildRefRigs();
    this.engine.lineupSkaters(this.skaters);
    this.arena.setTeamNames(
      this.roster.home.shortName,
      this.roster.away.shortName,
      this.roster.home.palette.primary,
      this.roster.away.palette.primary,
    );

    this.hud = new HudController(hudRoot, {
      onStart: (name, number) => this.handleStartFromTitle(name, number),
      onNextJam: () => this.handleNextJam(),
      onResetBout: () => this.handleResetBout(),
      onShuffleRoster: () => this.handleShuffleRoster(),
      onJammerIdentityChange: (name, number) => this.handleJammerIdentityChange(name, number),
      onToggleMute: () => this.handleToggleMute(),
      onToggleCoach: () => this.handleToggleCoach(),
      onTogglePenaltyTakeover: () => this.togglePenaltyBoxDefenseTakeover(),
      onSelectFormation: (formation) => this.handleSelectFormationFromUi(formation),
      onSelectAssist: (assist) => this.handleAssistCall(assist),
      onRewatchJam: () => this.startJamReplay(),
      onExitReplay: () => this.stopJamReplay(),
      onSelectControlMode: (mode) => this.setControlMode(mode),
    });
    this.hud.setRoster(this.roster);
    this.hud.setControlMode(this.controlMode);
    this.hud.setUserJammerInput(this.userJammerName, this.userJammerNumber);
    this.hud.setMuted(this.sound.isMuted());
    this.hud.setCoachEnabled(this.ai.isCoachEnabled());
    this.hud.showTitle(this.engine.hasResumableBout(), this.engine.jamNumber);

    this.onResize = () => {
      const w = Math.max(1, this.container.clientWidth || window.innerWidth);
      const h = Math.max(1, this.container.clientHeight || window.innerHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener('resize', this.onResize);

    this.onFirstGesture = () => {
      this.sound.unlock();
    };
    window.addEventListener('pointerdown', this.onFirstGesture, { once: true });
    window.addEventListener('keydown', this.onFirstGesture, { once: true });

    this.onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (this.replayActive && (e.code === 'Escape' || e.code === 'Space') && !e.repeat) {
        e.preventDefault();
        this.stopJamReplay();
        return;
      }
      if (e.code === 'KeyT' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        this.handleToggleCoach();
      } else if (e.code === 'KeyB' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        this.togglePenaltyBoxDefenseTakeover();
      }
    };
    window.addEventListener('keydown', this.onKeyDown);

    // Act on press, not on the platform-dependent context menu event.
    this.onMouseDown = (e) => {
      if (e.button === 2 && this.engine.mode === 'playing') this.player.queueAction('juke');
    };
    this.onContextMenu = (e) => {
      if (this.engine.mode === 'playing') e.preventDefault();
    };
    this.renderer.domElement.addEventListener('mousedown', this.onMouseDown);
    this.renderer.domElement.addEventListener('contextmenu', this.onContextMenu);

    this.lastCameraPreset = this.cameraRig.getPreset();
    this.arena.setJumbotronVisible(this.lastCameraPreset !== 'overhead');

    this.exposeDebugApis();

    const user = this.getUserSkater();
    this.cameraRig.reset(user.position, Math.PI * 0.5);
    this.cameraRig.updateTitleOrbit(0.016);

    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame((t) => this.loop(t));
  }

  private buildSkaterRigs(): void {
    // Clean up existing rigs
    for (const sk of this.skaters) {
      this.scene.remove(sk.rig.group);
      sk.rig.dispose();
    }
    this.skaters = [];

    const createTeam = (team: TeamSide) => {
      const teamRoster = team === 'home' ? this.roster.home : this.roster.away;
      for (const rawId of teamRoster.skaters) {
        const identity: SkaterIdentity = { ...rawId };
        const rig = createSkaterRig(identity, teamRoster.palette);
        rig.setUserRing(identity.isUser);
        rig.setLeadGlow(false);
        this.scene.add(rig.group);

        this.skaters.push({
          id: identity.id,
          team,
          identity,
          rig,
          position: new THREE.Vector3(),
          velocity: new THREE.Vector3(),
          yaw: Math.PI * 0.5,
          grounded: true,
          isSprinting: false,
          isLead: false,
          inBox: false,
          boxTimer: 0,
          boxSeatIndex: 0,
          canonicalRole: identity.role,
          fouledOut: false,
          boxQueued: false,
          boxServedStart: 0,
          outOfPlayTimer: 0,
          outOfPlayWarned: false,
          reverseTimer: 0,
          reverseWarned: false,
          penaltiesCount: 0,
          lastPenalty: null,
          pose: 'idle',
          stumbleTimer: 0,
          hitRecoveryTimer: 0,
          evadeTimer: 0,
          spinTimer: 0,
          hitActiveTimer: 0,
          callOffTimer: 0,
          stamina: 100,
          maxStamina: 100,
          cooldowns: { juke: 0, spin: 0, jump: 0, block: 0 },
          coords: worldToTrackCoords(0, 5),
          unwrappedS: 0,
          lastTrackedS: 0,
          scoringTrip: 0,
          passedIdsThisPass: new Set<string>(),
          jamPenaltiesCount: 0,
          initialPassedIds: new Set<string>(),
          oobActive: false,
          oobExitS: 0,
          oobAheadIds: new Set<string>(),
          oobBypassTimer: 0,
          hadApexTakeoff: false,
          apexTakeoffS: 0,
          apexTakeoffUnwrappedS: 0,
          wentOverInfieldInAir: false,
          wasInBounds: true,
          prevYaw: Math.PI * 0.5,
          aiCooldown: 0.4 + Math.random() * 0.6,
          aiLateralBias: 0,
          whipBoostTimer: 0,
        });
      }
    };

    createTeam('home');
    createTeam('away');
  }

  private buildRefRigs(): void {
    for (const r of this.refs) {
      this.scene.remove(r.rig.group);
      r.rig.dispose();
    }
    this.refs = [];

    const kinds: Array<'inside_pack' | 'jam_ref'> = ['inside_pack', 'jam_ref'];
    kinds.forEach((kind, idx) => {
      const rig = createRefereeRig(idx);
      const s = kind === 'inside_pack' ? 4.6 : 2.6;
      const lat = kind === 'inside_pack' ? -3.85 : -2.75;
      const pos = trackToWorld(s, lat);
      rig.group.position.set(pos.x, 0, pos.z);
      rig.group.rotation.set(0, Math.PI * 0.5, 0);
      this.scene.add(rig.group);

      this.refs.push({
        rig,
        kind,
        position: new THREE.Vector3(pos.x, 0, pos.z),
        yaw: Math.PI * 0.5,
        s,
        signal: 'none',
        signalTimer: 0,
      });
    });
  }

  private triggerRefSignal(signal: RefereeSignal, duration = 2.0, atPos?: THREE.Vector3): void {
    if (this.refs.length === 0) return;
    if (signal === 'lead') {
      const jamRef = this.refs.find((r) => r.kind === 'jam_ref') ?? this.refs[0];
      jamRef.signal = signal;
      jamRef.signalTimer = duration;
      return;
    }
    if (signal === 'penalty') {
      let chosen = this.refs.find((r) => r.kind === 'inside_pack') ?? this.refs[0];
      if (atPos) {
        let bestDistSq = Infinity;
        for (const ref of this.refs) {
          const dx = ref.position.x - atPos.x;
          const dz = ref.position.z - atPos.z;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            chosen = ref;
          }
        }
      }
      chosen.signal = signal;
      chosen.signalTimer = duration;
      return;
    }
    for (const ref of this.refs) {
      ref.signal = signal;
      ref.signalTimer = duration;
    }
  }

  private getUserSkater(): SkaterEntity {
    return (
      this.skaters.find((s) => s.identity.isUser) ??
      this.skaters.find((s) => s.team === 'home' && s.identity.role === 'jammer') ??
      this.skaters[0]
    );
  }

  private handleJammerIdentityChange(name: string, number: string): void {
    const cleanName = name.trim().slice(0, 22) || 'Nova Blitz';
    const cleanNum = number.trim().replace(/[^0-9A-Za-z]/g, '').slice(0, 4) || '42';
    this.userJammerName = cleanName;
    this.userJammerNumber = cleanNum;

    const homeJammer = this.roster.home.skaters.find((s) => s.isUser);
    if (homeJammer) {
      homeJammer.name = cleanName;
      homeJammer.number = cleanNum;
    }
    this.hud.setRoster(this.roster);

    // Rebuild just the user's 3D rig so jersey CanvasTexture updates immediately
    const userEnt = this.skaters.find((s) => s.identity.isUser);
    if (userEnt && homeJammer) {
      const oldPos = userEnt.position.clone();
      const oldYaw = userEnt.yaw;
      this.scene.remove(userEnt.rig.group);
      userEnt.rig.dispose();
      userEnt.identity = { ...homeJammer };
      userEnt.rig = createSkaterRig(userEnt.identity, this.roster.home.palette);
      userEnt.rig.setUserRing(true);
      userEnt.rig.group.position.copy(oldPos);
      userEnt.rig.group.rotation.set(0, oldYaw, 0);
      this.scene.add(userEnt.rig.group);
    }
  }

  private handleShuffleRoster(): void {
    this.roster = generateBoutRoster(this.userJammerName, this.userJammerNumber);
    this.applyControlModeToRoster(this.controlMode);
    this.buildSkaterRigs();
    this.engine.lineupSkaters(this.skaters);
    this.arena.setTeamNames(
      this.roster.home.shortName,
      this.roster.away.shortName,
      this.roster.home.palette.primary,
      this.roster.away.palette.primary,
    );
    this.hud.setRoster(this.roster);
  }

  private handleStartFromTitle(name: string, number: string): void {
    this.sound.unlock();
    this.returnFromPenaltyBoxTakeover('jam_end', false);
    this.handleJammerIdentityChange(name, number);
    this.engine.save(this.roster, this.userJammerName, this.userJammerNumber);
    this.player.clearInputs();
    this.ai.resetJev();
    this.engine.beginPreJam(this.skaters);
    this.lastCountdownWhole = 4;
    const user = this.getUserSkater();
    this.cameraRig.reset(user.position, Math.PI * 0.5);
    this.hud.showPreJam(this.engine.preJamCountdown);
    this.hud.pushToast(`Jam ${this.engine.jamNumber} — Line up at the Jammer Line!`, 'info');
    this.pushHudSnapshot();
  }

  private handleNextJam(): void {
    this.sound.unlock();
    this.stopJamReplay(false);
    this.returnFromPenaltyBoxTakeover('jam_end', false);
    this.engine.advanceToNextJam();
    this.player.clearInputs();
    this.ai.resetJev();
    this.engine.beginPreJam(this.skaters);
    this.lastCountdownWhole = 4;
    const user = this.getUserSkater();
    this.cameraRig.reset(user.position, Math.PI * 0.5);
    this.hud.showPreJam(this.engine.preJamCountdown);
    this.hud.pushToast(`Period ${this.engine.period} · Jam ${this.engine.jamNumber} — Ready!`, 'info');
    this.pushHudSnapshot();
  }

  private handleResetBout(): void {
    this.sound.unlock();
    this.stopJamReplay(false);
    this.jamReplay.clear();
    this.returnFromPenaltyBoxTakeover('jam_end', false);
    this.jammerReturnNoticeTimer = 0;
    this.engine.resetBout();
    this.roster = generateBoutRoster(this.userJammerName, this.userJammerNumber);
    this.applyControlModeToRoster(this.controlMode);
    this.buildSkaterRigs();
    this.engine.lineupSkaters(this.skaters);
    this.arena.setTeamNames(
      this.roster.home.shortName,
      this.roster.away.shortName,
      this.roster.home.palette.primary,
      this.roster.away.palette.primary,
    );
    this.player.clearInputs();
    this.ai.resetJev();
    this.engine.mode = 'title';
    this.hud.setRoster(this.roster);
    this.hud.setUserJammerInput(this.userJammerName, this.userJammerNumber);
    this.hud.showTitle(false, 1);
    this.hud.pushToast('Bout reset to Period 1 · Jam 1 (0–0)', 'info');
    this.pushHudSnapshot();
  }

  private handleToggleMute(): boolean {
    this.sound.unlock();
    const next = !this.sound.isMuted();
    this.sound.setMuted(next);
    this.hud.setMuted(next);
    return next;
  }

  private handleToggleCoach(): boolean {
    this.sound.unlock();
    return this.setCoachEnabled(!this.ai.isCoachEnabled());
  }

  private setCoachEnabled(enabled: boolean): boolean {
    const next = this.ai.setCoachEnabled(enabled);
    this.hud.setCoachEnabled(next);
    this.hud.pushToast(
      next ? 'Bench Coach ON (Jev live! Press T to toggle)' : 'Bench Coach OFF',
      next ? 'lead' : 'info',
    );
    this.pushHudSnapshot();
    return next;
  }

  private applyControlModeToRoster(mode: ControlMode): void {
    const targetRole = mode === 'defense' ? 'pivot' : 'jammer';
    const home = this.roster.home.skaters;
    const usedNames = new Set(home.map((s) => s.name.toLowerCase()));
    const usedNumbers = new Set(home.map((s) => s.number));
    const fallbackPool = getSuggestedDerbyNames(16);

    const pickDistinct = () => {
      for (const preset of fallbackPool) {
        if (!usedNames.has(preset.name.toLowerCase()) && !usedNumbers.has(preset.number)) {
          usedNames.add(preset.name.toLowerCase());
          usedNumbers.add(preset.number);
          return preset;
        }
      }
      return { name: 'Rookie Flash', number: '88' };
    };

    for (const sk of home) {
      if (sk.isUser && sk.role !== targetRole) {
        sk.isUser = false;
        if (sk.name === this.userJammerName || sk.number === this.userJammerNumber) {
          const replacement = pickDistinct();
          sk.name = replacement.name;
          sk.number = replacement.number;
        }
      } else {
        sk.isUser = false;
      }
    }

    const target = home.find((s) => s.role === targetRole);
    if (target) {
      target.isUser = true;
      target.name = this.userJammerName;
      target.number = this.userJammerNumber;
    }
  }

  private setControlMode(mode: ControlMode): void {
    this.returnFromPenaltyBoxTakeover('jam_end', false);
    this.controlMode = mode;
    try {
      localStorage.setItem(CONTROL_MODE_STORAGE_KEY, mode);
    } catch {
      // ignore restricted storage
    }

    this.applyControlModeToRoster(mode);
    this.ai.resetHomeAuto(mode);

    if (this.engine.mode === 'playing' || this.engine.mode === 'pre_jam') {
      const targetRole = mode === 'defense' ? 'pivot' : 'jammer';
      const nextUser =
        this.skaters.find((s) => s.team === 'home' && !s.fouledOut && s.identity.role === targetRole) ??
        this.skaters.find((s) => s.team === 'home' && !s.fouledOut && s.canonicalRole === targetRole) ??
        this.skaters.find((s) => s.team === 'home' && !s.fouledOut);

      if (nextUser) {
        for (const sk of this.skaters) {
          const isSelected = sk.id === nextUser.id;
          sk.identity.isUser = isSelected;
          sk.rig.setUserRing(isSelected);
        }
        this.player.clearInputs();
        this.hud.setRoster(this.roster);
        this.hud.setControlMode(mode);
        this.cameraRig.recenter(nextUser.position, nextUser.yaw);
        this.pushHudSnapshot();
        return;
      }
    }

    this.buildSkaterRigs();
    this.engine.lineupSkaters(this.skaters);
    this.hud.setRoster(this.roster);
    this.hud.setControlMode(mode);

    const user = this.getUserSkater();
    this.cameraRig.reset(user.position, user.yaw);
    this.pushHudSnapshot();
  }

  private transferUserFromFouledOut(fouledSkater: SkaterEntity): void {
    const replacement =
      this.skaters.find(
        (s) => s.team === 'home' && !s.fouledOut && s.id !== fouledSkater.id && s.identity.role === fouledSkater.identity.role,
      ) ??
      this.skaters.find(
        (s) => s.team === 'home' && !s.fouledOut && s.id !== fouledSkater.id && !s.inBox,
      ) ??
      this.skaters.find((s) => s.team === 'home' && !s.fouledOut && s.id !== fouledSkater.id);

    if (!replacement) {
      this.hud.pushToast('FOULED OUT — No active Home skaters remaining!', 'penalty');
      return;
    }

    for (const sk of this.skaters) {
      const isNext = sk.id === replacement.id;
      sk.identity.isUser = isNext;
      sk.rig.setUserRing(isNext);
    }
    for (const r of this.roster.home.skaters) {
      r.isUser = r.id === replacement.id;
    }
    this.player.clearInputs();
    this.hud.setRoster(this.roster);
    this.cameraRig.recenter(replacement.position, replacement.yaw);
    this.hud.pushToast(
      `FOULED OUT! Switched control to #${replacement.identity.number} ${replacement.identity.name} (${replacement.identity.role.toUpperCase()})`,
      'warning',
    );
  }

  private getPenaltyTakeoverDefender(): SkaterEntity | null {
    return (
      this.skaters.find(
        (s) => s.team === 'home' && !s.inBox && !s.fouledOut && s.identity.role === 'pivot',
      ) ??
      this.skaters.find(
        (s) => s.team === 'home' && !s.inBox && !s.fouledOut && s.identity.role !== 'jammer',
      ) ??
      null
    );
  }

  // Offense keeps ownership of the jammer. Derive the temporary controls from
  // her actual box state, including carryover jams and early jammer swaps.
  private formationOnlyDefense(user = this.getUserSkater()): boolean {
    return this.engine.mode === 'playing' && this.controlMode === 'offense' &&
      user.identity.role === 'jammer' && user.inBox && !user.fouledOut;
  }

  private penaltyDefensePhase(user: SkaterEntity): HudSnapshot['penaltyDefensePhase'] {
    if (!this.formationOnlyDefense(user)) return null;
    if (user.pose !== 'box') return 'reporting';
    // Use time actually served, not a presumed 30s sentence: swaps can shorten it.
    const seated = this.engine.getSeatedSeconds(user);
    if (seated < 0.9) return 'seated';
    return seated < 4 ? 'handoff' : 'pack';
  }

  private isPenaltyTakeoverAvailable(): boolean {
    if (this.engine.mode !== 'playing' || this.controlMode !== 'both') return false;
    if (this.penaltyBoxTakeoverJammerId !== null) return true;
    const user = this.getUserSkater();
    return (
      user.inBox &&
      !user.fouledOut &&
      user.identity.role === 'jammer' &&
      this.getPenaltyTakeoverDefender() !== null
    );
  }

  private togglePenaltyBoxDefenseTakeover(): boolean {
    if (!this.isPenaltyTakeoverAvailable()) return false;

    if (this.penaltyBoxTakeoverJammerId !== null) {
      this.returnFromPenaltyBoxTakeover('manual', true);
      return true;
    }

    const user = this.getUserSkater();
    if (!user.inBox || user.fouledOut || user.identity.role !== 'jammer') {
      return false;
    }

    const defender = this.getPenaltyTakeoverDefender();
    if (!defender) {
      this.hud.pushToast('No active Home defenders available to take over!', 'warning');
      return false;
    }

    this.penaltyBoxTakeoverJammerId = user.id;
    for (const sk of this.skaters) {
      const isSelected = sk.id === defender.id;
      sk.identity.isUser = isSelected;
      sk.rig.setUserRing(isSelected);
    }
    this.player.clearInputs();
    this.cameraRig.recenter(defender.position, defender.yaw);
    this.hud.pushToast(
      `Taking over Defense (#${defender.identity.number} ${defender.identity.name}) — Press B to return to Box`,
      'lead',
    );
    this.pushHudSnapshot();
    return true;
  }

  private returnFromPenaltyBoxTakeover(
    reason: 'released' | 'manual' | 'jam_end' | 'fallback',
    recenter = true,
  ): void {
    if (this.penaltyBoxTakeoverJammerId === null) return;
    const jammer = this.skaters.find((s) => s.id === this.penaltyBoxTakeoverJammerId);
    this.penaltyBoxTakeoverJammerId = null;

    if (jammer && !jammer.fouledOut) {
      for (const sk of this.skaters) {
        const isSelected = sk.id === jammer.id;
        sk.identity.isUser = isSelected;
        sk.rig.setUserRing(isSelected);
      }
      this.player.clearInputs();
      if (recenter) {
        this.cameraRig.recenter(jammer.position, jammer.yaw);
      }
    }

    if (reason === 'released') {
      this.hud.pushToast('Jammer released — back on Offense!', 'lead');
    } else if (reason === 'manual') {
      this.hud.pushToast('Returned view to Penalty Box', 'info');
    } else if (reason === 'fallback') {
      this.hud.pushToast('No active defenders — returned to Penalty Box', 'warning');
    }
  }

  private submitContactIncidentReview(
    attacker: SkaterEntity,
    target: SkaterEntity,
    approachDot: number,
    isHeavy: boolean,
    opts?: { directionClockwise?: boolean; isOutOfPlay?: boolean },
  ): void {
    const targetName = target.identity.name;
    this.ai.submitRefereeIncident(
      {
        incident_type: 'contact',
        actor_team: attacker.team,
        actor_role: attacker.identity.role,
        actor_in_bounds: attacker.coords.inBounds,
        actor_dist_outside_m: Number(attacker.coords.distOutside.toFixed(2)),
        target_team: target.team,
        approach_dot_into_back: Number(approachDot.toFixed(2)),
        is_heavy_hit: isHeavy,
        had_apex_takeoff: false,
        skipped_opponents_infield: false,
        direction_clockwise: opts?.directionClockwise,
        is_out_of_play: opts?.isOutOfPlay,
      },
      {
        packValid: this.engine.packValid,
        packS: this.engine.packS,
        packFrontS: this.engine.packFrontS,
        packRearS: this.engine.packRearS,
        jamClock: this.engine.jamClock,
        leadTeam: this.engine.leadTeam,
        skaters: this.skaters,
      },
      (verdict) => {
        if (this.engine.mode !== 'playing' || attacker.inBox || attacker.fouledOut) return;
        if (verdict.penaltyCall) {
          const pen = this.engine.issuePenalty(attacker, this.skaters, verdict.penaltyCall);
          if (!pen) return;
          this.handleRuleEvent({
            ...pen,
            message: `REF (Jev): ${pen.message}`,
          });
        } else if (verdict.isWarning && attacker.identity.isUser) {
          this.hud.pushToast('REF (Jev): Watch the contact — close call!', 'warning');
        } else if (isHeavy && attacker.identity.isUser) {
          this.hud.pushToast(`REF (Jev): Clean check on ${targetName} — play on!`, 'trick');
        }
      },
    );
  }

  private reviewSkaterLanding(actor: SkaterEntity): void {
    const landRes = this.engine.evaluateUserLandingForReview(actor, this.skaters);
    if (landRes?.kind === 'apex_jump') {
      this.handleRuleEvent(landRes.event);
    } else if (landRes?.kind === 'suspect_infield') {
      this.ai.submitRefereeIncident(
        {
          incident_type: 'infield_landing',
          actor_team: actor.team,
          actor_role: actor.identity.role,
          actor_in_bounds: actor.coords.inBounds,
          actor_dist_outside_m: Number(actor.coords.distOutside.toFixed(2)),
          target_team: null,
          approach_dot_into_back: 0,
          is_heavy_hit: false,
          had_apex_takeoff: landRes.hadApexTakeoff,
          skipped_opponents_infield: landRes.skippedOpponents,
        },
        {
          packValid: this.engine.packValid,
          packS: this.engine.packS,
          packFrontS: this.engine.packFrontS,
          packRearS: this.engine.packRearS,
          jamClock: this.engine.jamClock,
          leadTeam: this.engine.leadTeam,
          skaters: this.skaters,
        },
        (verdict) => {
          if (this.engine.mode !== 'playing' || actor.inBox || actor.fouledOut) return;
          if (verdict.penaltyCall) {
            const pen = this.engine.issuePenalty(actor, this.skaters, verdict.penaltyCall);
            if (!pen) return;
            this.handleRuleEvent({
              ...pen,
              message: `REF (Jev): ${pen.message}`,
            });
          } else if (verdict.isWarning && actor.identity.isUser) {
            this.hud.pushToast('REF (Jev): Watch the inner boundary — close cut!', 'warning');
          }
        },
      );
    }
  }

  private handleSelectFormationFromUi(formation: FormationId): void {
    if (this.replayActive) return;
    if (this.engine.mode === 'playing' && this.controlMode === 'offense' && !this.formationOnlyDefense()) {
      return;
    }
    this.setFormation(formation);
  }

  private setFormation(formation: FormationId, fromJev = false): void {
    this.engine.homeFormation = formation;
    this.hud.setFormation(formation);

    if (this.engine.mode === 'title') {
      // Shift Home blockers live on the orbiting 3D title screen!
      this.engine.lineupSkaters(this.skaters);
      return;
    }

    if (this.engine.mode === 'jam_summary' || this.engine.mode === 'pre_jam') {
      if (this.engine.mode === 'pre_jam') {
        this.engine.lineupSkaters(this.skaters);
      }
      return;
    }

    this.sound.play('formation', 0.85);
    const shortName =
      formation === 'wall'
        ? 'WALL'
        : formation === 'tripod'
          ? 'TRIPOD'
          : formation === 'bridge'
            ? 'BRIDGE'
            : 'SWEEP';
    const label = fromJev
      ? `JEV DEFENSE → ${shortName}!`
      : formation === 'wall'
        ? '1 WALL — Brace & Hold!'
        : formation === 'tripod'
          ? '2 TRIPOD — Triangle + Offense!'
          : formation === 'bridge'
            ? '3 BRIDGE — Stretch Engagement Zone!'
            : '4 SWEEP — Clear the Seam!';
    this.hud.pushToast(label, 'info');
  }

  private canCallAssist(user = this.getUserSkater()): boolean {
    if (this.engine.mode !== 'playing' || this.formationOnlyDefense(user)) return false;
    const jammer = this.skaters.find(
      (s) => s.team === 'home' && s.identity.role === 'jammer' && !s.fouledOut,
    );
    return Boolean(jammer && !jammer.inBox);
  }

  private handleAssistCall(assist: AssistId): void {
    if (!this.canCallAssist()) {
      this.hud.pushToast('Assists need your jammer on the track.', 'warning');
      return;
    }
    const result = this.ai.callAssist(assist, this.skaters);
    if (!result.ok) {
      this.hud.pushToast(result.message, 'warning');
      return;
    }
    if (assist === 'whip') {
      const jammer = this.skaters.find(
        (s) => s.team === 'home' && s.identity.role === 'jammer' && !s.inBox && !s.fouledOut,
      );
      if (jammer) {
        jammer.whipBoostTimer = WHIP_BOOST_SECONDS;
        applyWhipBoost(jammer, 0);
        this.particles.emitBurst(jammer.position, '#facc15', 16, 4.2, 1.1, 0.12, 0.4);
      }
    }
    this.sound.play('formation', 0.9);
    this.hud.pushToast(result.message, 'trick');
    this.hud.setAssist(assist);
  }

  private loop(now: number): void {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame((t) => this.loop(t));

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.elapsed += dt;

    // Update trick & combo banners
    this.activeTrickTimer = Math.max(0, this.activeTrickTimer - dt);
    if (this.activeTrickTimer <= 0) this.activeTrickLabel = null;
    this.jammerReturnNoticeTimer = Math.max(0, this.jammerReturnNoticeTimer - dt);
    this.comboTimer = Math.max(0, this.comboTimer - dt);
    if (this.comboTimer <= 0) this.comboCount = 0;

    for (const [key, remaining] of this.passiveFoulCooldowns) {
      if (remaining - dt <= 0) this.passiveFoulCooldowns.delete(key);
      else this.passiveFoulCooldowns.set(key, remaining - dt);
    }

    const activePreset = this.cameraRig.getPreset();
    if (activePreset !== this.lastCameraPreset) {
      this.lastCameraPreset = activePreset;
      this.arena.setJumbotronVisible(activePreset !== 'overhead');
    }

    const user = this.getUserSkater();

    if (this.replayActive) {
      this.updateJamReplay(dt);
    } else if (this.engine.mode === 'title') {
      this.sound.setSkateSpeed(0);
      this.cameraRig.updateTitleOrbit(dt);
      // Idle skater sway & subtle arena atmosphere
      for (const sk of this.skaters) {
        sk.rig.updateAnimation('idle', dt, 0.25);
        sk.rig.group.position.copy(sk.position);
        sk.rig.group.rotation.set(0, sk.yaw, 0);
      }
      for (const ref of this.refs) {
        ref.rig.updateAnimation(0, dt, 'none');
      }
    } else if (this.engine.mode === 'pre_jam') {
      this.sound.setSkateSpeed(0);
      this.engine.preJamCountdown -= dt;
      const whole = Math.ceil(this.engine.preJamCountdown);
      if (whole < this.lastCountdownWhole && whole > 0) {
        this.lastCountdownWhole = whole;
        this.sound.play('countdown_tick', 0.9);
      }

      if (this.engine.preJamCountdown <= 0) {
        this.engine.startJamNow();
        this.beginJamRecording();
        this.sound.play('whistle_start', 1.1);
        this.cameraRig.addShake(0.32);
        this.arena.triggerCrowdCheer(0.65);
        this.hud.showPlaying();
        this.hud.pushToast('WHISTLE — JAM IS ON!', 'lead');
      }

      this.cameraRig.update(dt, user.position, user.yaw, 0, false, false, false);
      for (const sk of this.skaters) {
        sk.rig.updateAnimation('idle', dt, 0.35);
      }
      for (const ref of this.refs) {
        ref.rig.updateAnimation(0, dt, 'none');
      }
    } else if (this.engine.mode === 'playing') {
      // Keep temporary penalty-box defense takeover consistent
      if (this.penaltyBoxTakeoverJammerId !== null) {
        const boxedJammer = this.skaters.find((s) => s.id === this.penaltyBoxTakeoverJammerId);
        if (!boxedJammer || boxedJammer.fouledOut || !boxedJammer.inBox) {
          this.returnFromPenaltyBoxTakeover('released', true);
        } else {
          const currentDef = this.getUserSkater();
          if (currentDef.inBox || currentDef.fouledOut) {
            const nextDef = this.getPenaltyTakeoverDefender();
            if (nextDef) {
              for (const sk of this.skaters) {
                const isSelected = sk.id === nextDef.id;
                sk.identity.isUser = isSelected;
                sk.rig.setUserRing(isSelected);
              }
              this.player.clearInputs();
              this.cameraRig.recenter(nextDef.position, nextDef.yaw);
              this.hud.pushToast(
                `Switched Defense to #${nextDef.identity.number} ${nextDef.identity.name}`,
                'info',
              );
            } else {
              this.returnFromPenaltyBoxTakeover('fallback', true);
            }
          }
        }
      }

      const activeUserPre = this.getUserSkater();
      const formationsOnly = this.formationOnlyDefense(activeUserPre);

      // Player physics & controls
      const pRes = this.player.update(
        dt,
        activeUserPre,
        this.skaters,
        this.cameraRig.getYaw(),
        true,
        this.cameraRig.isManualOrbitActive(),
        this.engine.packValid ? this.engine.packS : undefined,
      );

      if (pRes.events.formation) this.handleSelectFormationFromUi(pRes.events.formation);
      if (pRes.events.assist) this.handleAssistCall(pRes.events.assist);
      if (pRes.events.recenter && !formationsOnly) {
        this.cameraRig.recenter(activeUserPre.position, activeUserPre.yaw);
      }
      if (
        pRes.events.callOff &&
        this.controlMode !== 'defense' &&
        activeUserPre.identity.role === 'jammer' &&
        this.engine.leadTeam === 'home' &&
        !activeUserPre.inBox
      ) {
        this.sound.play('whistle_jam_end', 1.1);
        this.triggerRefSignal('jam_end', 2.4);
        this.arena.triggerCrowdCheer(0.95);
        this.cameraRig.addShake(0.45);
        this.finishJam('calloff');
      }
      if (pRes.events.starPass && !activeUserPre.inBox && this.controlMode !== 'defense' && activeUserPre.identity.role === 'jammer') {
        const spEv = this.engine.tryStarPass(this.skaters);
        if (spEv) {
          this.sound.play('star_pass', 1.1);
          this.particles.emitStarPassGlint(spEv.skater!.position);
          this.hud.pushToast(spEv.message, 'trick');
          this.setTrickBanner('STAR PASS!');
        } else {
          this.hud.pushToast('Skate near your Home Pivot (stripe helmet) to Star Pass!', 'warning');
        }
      }

      if (pRes.justJuked || pRes.justSpun) {
        this.engine.stats.jukesAndSpins += 1;
        this.bumpCombo();
      }
      if (pRes.trickLabel) {
        this.setTrickBanner(pRes.trickLabel);
      }

      // Resolve player hip/shoulder check hits (knockback immediate; Referee Jev reviews fouls async!)
      for (const h of pRes.hits) {
        if (h.isHeavy) {
          this.engine.stats.bigHits += 1;
          this.engine.homeJamHits += 1;
          this.cameraRig.addShake(0.7);
          this.bumpCombo();
        } else {
          this.cameraRig.addShake(0.35);
        }

        if (h.isHeavy || h.isBackBlock || h.isOobBlock || h.isDirectionFoul) {
          const dx = h.target.position.x - h.attacker.position.x;
          const dz = h.target.position.z - h.attacker.position.z;
          const d = Math.max(0.01, Math.hypot(dx, dz));
          const approachDot =
            (dx / d) * Math.sin(h.target.yaw) + (dz / d) * Math.cos(h.target.yaw);
          this.submitContactIncidentReview(h.attacker, h.target, approachDot, h.isHeavy, {
            directionClockwise: h.isDirectionFoul,
          });
        }
      }

      // Evaluate Apex Jump vs suspect Cut Track landing (Referee Jev reviews suspect infield landings)
      if (pRes.justLanded) {
        this.reviewSkaterLanding(activeUserPre);
      }

      // Update AI pack, Jev Away Jammer, and 2 Jev-guided Zebra Refs
      const effectiveAiControlMode = formationsOnly ? 'both' : this.controlMode;
      const aiRes = this.ai.update(
        dt,
        this.skaters,
        this.refs,
        this.engine.homeFormation,
        this.engine.packS,
        this.engine.packFrontS,
        this.engine.packRearS,
        this.engine.packValid,
        true,
        this.engine.jamClock,
        this.engine.awayJamScore,
        this.engine.homeJamScore,
        this.engine.awayScore,
        this.engine.homeScore,
        this.engine.leadTeam,
        this.engine.initialTripDone.away,
        this.engine.initialTripDone.home,
        this.engine.canStarPass(this.skaters),
        effectiveAiControlMode,
      );
      this.engine.awayFormation = this.ai.getAwayFormation();

      if (effectiveAiControlMode === 'offense' && aiRes.jevHomeFormation) {
        this.setFormation(aiRes.jevHomeFormation, true);
      }
      if (aiRes.homeCallOffRequested && this.controlMode === 'defense' && this.engine.leadTeam === 'home') {
        this.sound.play('whistle_jam_end', 1.1);
        this.triggerRefSignal('jam_end', 2.4);
        this.arena.triggerCrowdCheer(0.95);
        this.finishJam('calloff');
      }

      if (aiRes.packCallout) {
        this.hud.pushToast(`REF (Jev): ${aiRes.packCallout}`, 'warning');
      }

      for (const h of aiRes.hits) {
        if (h.target.identity.isUser) {
          this.cameraRig.addShake(0.45);
        }
        if (h.isHeavy || h.isBackBlock || h.isOobBlock || h.isDirectionFoul) {
          this.submitContactIncidentReview(h.attacker, h.target, h.approachDotIntoBack, h.isHeavy, {
            directionClockwise: h.isDirectionFoul,
          });
        }
      }

      for (const landed of aiRes.aiLandings) {
        this.reviewSkaterLanding(landed);
      }

      if (aiRes.awayCallOffRequested && this.engine.leadTeam === 'away') {
        this.sound.play('whistle_jam_end', 1.0);
        this.triggerRefSignal('jam_end', 2.4);
        this.finishJam('calloff');
      }

      // Smooth skater-vs-skater collisions (also route passive OOB/direction fouls to ref review)
      resolveSkaterCollisions(
        this.skaters,
        (a, b) => {
          if (a.identity.isUser || b.identity.isUser) {
            this.sound.play('hit_light', 0.45);
            this.cameraRig.addShake(0.18);
          }
        },
        (attacker, target, kind) => {
          if (this.engine.mode !== 'playing' || attacker.inBox || attacker.fouledOut) return;
          const cdKey = `${attacker.id}:${kind}`;
          if (this.passiveFoulCooldowns.has(cdKey)) return;
          this.passiveFoulCooldowns.set(cdKey, 2.5);
          this.submitContactIncidentReview(attacker, target, 0, false, {
            directionClockwise: kind === 'direction',
          });
        },
      );

      // Step WFTDA rules, Lead Jammer, Scoring Passes & clocks
      const ruleEvents = this.engine.step(dt, this.skaters);
      this.captureJamReplayFrame(dt);
      for (const ev of ruleEvents) {
        this.handleRuleEvent(ev);
      }

      // Speed-mapped quad skate rumble
      const activeUser = this.getUserSkater();
      const speed = activeUser.grounded && !activeUser.inBox
        ? Math.hypot(activeUser.velocity.x, activeUser.velocity.z)
        : 0;
      this.sound.setSkateSpeed(speed);

      const phase = this.penaltyDefensePhase(activeUser);
      if (phase === 'reporting' || phase === 'seated' || phase === 'handoff') {
        this.cameraRig.followToBox(dt, activeUser.position);
      } else if (phase) {
        const focusS = this.engine.packValid ? this.engine.packS
          : this.getPenaltyTakeoverDefender()?.coords.s ?? this.engine.packS;
        const tangent = getTrackTangent(focusS);
        this.cameraRig.update(dt, trackToWorld(focusS, 0), Math.atan2(tangent.x, tangent.z),
          PACK_CRUISE_SPEED, false, false);
      } else {
        this.cameraRig.update(dt, activeUser.position, activeUser.yaw, speed,
          activeUser.isSprinting, !activeUser.grounded, activeUser.inBox);
      }
    } else {
      // jam_summary or bout_over
      this.sound.setSkateSpeed(0);
      this.cameraRig.update(dt, user.position, user.yaw, 0, false, false, false);
      for (const sk of this.skaters) {
        const pose = sk.callOffTimer > 0 ? 'calloff' : 'idle';
        sk.rig.updateAnimation(pose, dt, 0.3);
      }
      for (const ref of this.refs) {
        ref.signalTimer = Math.max(0, ref.signalTimer - dt);
        if (ref.signalTimer <= 0) ref.signal = 'none';
        ref.rig.updateAnimation(0, dt, ref.signal);
      }
    }

    this.particles.update(dt);

    // Update live 3D arena jumbotron & cheering spectators
    const replaySample = this.replayActive ? this.jamReplay.sample(this.replayTime) : null;
    const jumbotron: JumbotronState = {
      homeName: this.roster.home.shortName,
      awayName: this.roster.away.shortName,
      homeColor: this.roster.home.palette.primary,
      awayColor: this.roster.away.palette.primary,
      homeScore: replaySample?.homeScore ?? this.engine.homeScore,
      awayScore: replaySample?.awayScore ?? this.engine.awayScore,
      period: this.replayActive ? this.replayPeriod : this.engine.period,
      jamNumber: this.replayActive ? this.replayJamNumber : this.engine.jamNumber,
      jamClock: replaySample?.jamClock ?? this.engine.jamClock,
      boutClock: this.engine.boutClock,
      leadTeam: replaySample?.leadTeam ?? this.engine.leadTeam,
      powerJamTeam: replaySample?.powerJamTeam ?? this.engine.powerJamTeam,
      mode: this.replayActive ? 'playing' : this.engine.mode,
      bannerText: this.activeTrickLabel ?? undefined,
    };
    this.arena.update(dt, this.elapsed, jumbotron);

    // Throttled HUD updates (~20 Hz keeps DOM snappy and zero-jank)
    this.hudThrottle -= dt;
    if (this.hudThrottle <= 0) {
      this.hudThrottle = 0.05;
      this.pushHudSnapshot();
    }

    this.renderer.render(this.scene, this.camera);
  }

  private handleRuleEvent(ev: ReturnType<DerbyEngine['step']>[number]): void {
    switch (ev.kind) {
      case 'lead':
        this.sound.play('whistle_lead', 1.1);
        this.triggerRefSignal('lead', 2.6);
        this.arena.triggerCrowdCheer(0.95);
        this.cameraRig.addShake(0.3);
        this.hud.pushToast(ev.message, 'lead');
        this.setTrickBanner(ev.team === 'home' ? 'LEAD JAMMER!' : 'AWAY LEAD');
        break;
      case 'score':
        if (ev.points && ev.points > 0) {
          if (ev.team === 'home') {
            this.sound.play('score', 0.95);
            this.arena.triggerCrowdCheer(0.75);
            if (ev.skater) {
              this.particles.emitScoreConfetti(
                ev.skater.position,
                this.roster.home.palette.primary,
                this.roster.home.palette.secondary,
              );
            }
            this.hud.pushToast(ev.message, 'score');
            this.bumpCombo();
          } else {
            this.hud.pushToast(ev.message, 'warning');
          }
        } else {
          this.hud.pushToast(ev.message, 'info');
        }
        break;
      case 'apex_jump':
        this.sound.play('apex_jump', 1.15);
        this.arena.triggerCrowdCheer(1.1);
        this.cameraRig.addShake(0.35);
        if (ev.skater) {
          this.particles.emitApexBurst(ev.skater.position, '#fbbf24');
        }
        this.hud.pushToast(ev.message, 'trick');
        this.setTrickBanner('APEX JUMP!');
        this.bumpCombo();
        break;
      case 'penalty':
      case 'foul_out':
        this.sound.play('whistle_penalty', 1.15);
        this.triggerRefSignal('penalty', 2.6, ev.skater?.position);
        this.cameraRig.addShake(0.5);
        this.hud.pushToast(ev.message, 'penalty');
        if (ev.skater?.identity.isUser) {
          this.hud.triggerHitFlash();
        }
        if (ev.penalty === 'cut_track' && ev.skater && this.engine.mode === 'playing') {
          this.ai.reportCutTrackToRefJev(
            ev.skater,
            ev.penaltyCountPassed ?? Math.max(1, ev.skater.jamPenaltiesCount),
            {
              packValid: this.engine.packValid,
              packS: this.engine.packS,
              packFrontS: this.engine.packFrontS,
              packRearS: this.engine.packRearS,
              jamClock: this.engine.jamClock,
              leadTeam: this.engine.leadTeam,
              skaters: this.skaters,
            },
          );
        }
        if (ev.skater?.identity.isUser && this.penaltyBoxTakeoverJammerId !== null) {
          const nextDef = this.getPenaltyTakeoverDefender();
          if (nextDef) {
            for (const sk of this.skaters) {
              const isSelected = sk.id === nextDef.id;
              sk.identity.isUser = isSelected;
              sk.rig.setUserRing(isSelected);
            }
            this.player.clearInputs();
            this.cameraRig.recenter(nextDef.position, nextDef.yaw);
            this.hud.pushToast(
              `Switched Defense to #${nextDef.identity.number} ${nextDef.identity.name}`,
              'info',
            );
          } else {
            this.returnFromPenaltyBoxTakeover('fallback', true);
          }
        } else if (ev.kind === 'foul_out' && ev.skater?.identity.isUser) {
          this.transferUserFromFouledOut(ev.skater);
        }
        break;
      case 'box_release': {
        const releasedUserJammer =
          ev.skater?.identity.role === 'jammer' &&
          (ev.skater.identity.isUser || ev.skater.id === this.penaltyBoxTakeoverJammerId);
        if (releasedUserJammer) {
          this.jammerReturnNoticeTimer = 4.0;
        }
        const backOnOffense = this.controlMode === 'offense' && ev.skater?.identity.isUser && ev.skater.identity.role === 'jammer';
        if (backOnOffense) {
          this.hud.pushToast('Back on offense — WASD to skate!', 'lead');
        } else {
          this.hud.pushToast(ev.message, 'info');
        }
        if (ev.skater && ev.skater.id === this.penaltyBoxTakeoverJammerId) {
          this.returnFromPenaltyBoxTakeover('released', true);
        } else if (ev.skater?.identity.isUser) {
          this.cameraRig.recenter(ev.skater.position, ev.skater.yaw);
        }
        break;
      }
      case 'jam_end':
        this.sound.play('whistle_jam_end', 1.1);
        this.triggerRefSignal('jam_end', 2.6);
        this.arena.triggerCrowdCheer(0.9);
        this.finishJamUI();
        break;
      case 'star_pass':
        this.sound.play('star_pass', 1.1);
        this.hud.pushToast(ev.message, 'trick');
        break;
    }
  }

  private finishJam(reason: 'calloff' | 'clock' | 'bout_end'): void {
    this.engine.endJam(this.skaters, reason);
    this.finishJamUI();
  }

  private beginJamRecording(): void {
    this.jamReplay.start();
    this.replayPeriod = this.engine.period;
    this.replayJamNumber = this.engine.jamNumber;
    this.captureJamReplayFrame(0);
  }

  private captureJamReplayFrame(dt: number): void {
    if (!this.jamReplay.isRecording()) return;
    this.jamReplay.capture(dt, {
      jamClock: this.engine.jamClock,
      homeScore: this.engine.homeScore,
      awayScore: this.engine.awayScore,
      leadTeam: this.engine.leadTeam,
      powerJamTeam: this.engine.powerJamTeam,
      skaters: this.skaters.map((sk) => ({
        id: sk.id,
        x: sk.position.x,
        y: sk.position.y,
        z: sk.position.z,
        yaw: sk.yaw,
        pose: sk.pose,
        speed: Math.hypot(sk.velocity.x, sk.velocity.z),
        role: sk.identity.role,
        isLead: sk.isLead,
        inBox: sk.inBox,
      })),
      refs: this.refs.map((ref) => ({
        id: ref.kind,
        x: ref.position.x,
        y: ref.position.y,
        z: ref.position.z,
        yaw: ref.yaw,
        signal: ref.signal,
      })),
    });
  }

  private startJamReplay(): void {
    if (!this.jamReplay.hasReplay() || this.engine.mode !== 'jam_summary') {
      this.hud.pushToast('No jam recording available yet.', 'warning');
      return;
    }
    this.replayActive = true;
    this.replayTime = 0;
    this.replayCameraPreset = this.cameraRig.getPreset();
    this.cameraRig.setPreset('overhead');
    this.arena.setJumbotronVisible(false);
    this.player.clearInputs();
    this.hud.showReplay(this.replayPeriod, this.replayJamNumber);
    this.applyReplaySample(0);
  }

  private stopJamReplay(restoreSummary = true): void {
    if (!this.replayActive) return;
    this.replayActive = false;
    this.hud.hideReplay();
    this.cameraRig.setPreset(this.replayCameraPreset);
    this.arena.setJumbotronVisible(this.replayCameraPreset !== 'overhead');
    this.applyReplaySample(this.jamReplay.duration());
    if (restoreSummary && this.engine.lastJamSummary) {
      this.hud.showJamSummary(this.engine.lastJamSummary, this.engine.jamHistory);
    }
    this.pushHudSnapshot();
  }

  private updateJamReplay(dt: number): void {
    this.replayTime += dt;
    const duration = this.jamReplay.duration();
    this.applyReplaySample(this.replayTime);
    this.hud.updateReplayProgress(duration > 0 ? this.replayTime / duration : 1);
    this.cameraRig.update(dt, this.getUserSkater().position, this.getUserSkater().yaw, 0, false, false, false);
    if (this.replayTime >= duration) {
      this.stopJamReplay();
    }
  }

  private applyReplaySample(time: number): void {
    const sample = this.jamReplay.sample(time);
    if (!sample) return;
    const skaterById = new Map(this.skaters.map((sk) => [sk.id, sk]));
    for (const frame of sample.skaters) {
      const sk = skaterById.get(frame.id);
      if (!sk) continue;
      sk.position.set(frame.x, frame.y, frame.z);
      sk.yaw = frame.yaw;
      sk.pose = frame.pose;
      sk.isLead = frame.isLead;
      sk.inBox = frame.inBox;
      if (sk.identity.role !== frame.role) {
        sk.identity.role = frame.role;
        sk.rig.setHelmetCover(frame.role);
      }
      sk.rig.setLeadGlow(frame.isLead);
      sk.rig.group.position.copy(sk.position);
      sk.rig.group.rotation.set(0, sk.yaw, 0);
      sk.rig.setWheelSpeed(frame.speed);
      sk.rig.updateAnimation(frame.pose, 1 / 60, Math.min(1.5, frame.speed / 7.6));
    }
    for (const frame of sample.refs) {
      const ref = this.refs.find((item) => item.kind === frame.id);
      if (!ref) continue;
      ref.position.set(frame.x, frame.y, frame.z);
      ref.yaw = frame.yaw;
      ref.signal = frame.signal;
      ref.rig.group.position.copy(ref.position);
      ref.rig.group.rotation.set(0, ref.yaw, 0);
      ref.rig.updateAnimation(0, 1 / 60, ref.signal);
    }
  }

  private finishJamUI(): void {
    this.jamReplay.finish();
    this.returnFromPenaltyBoxTakeover('jam_end', false);
    this.jammerReturnNoticeTimer = 0;
    this.ai.cancelCoachSpeech();
    this.engine.save(this.roster, this.userJammerName, this.userJammerNumber);
    if (this.engine.mode === 'bout_over') {
      const stats: BoutOverStats = {
        totalJams: this.engine.jamHistory.length,
        homeLeadJams: this.engine.stats.leadJams,
        awayLeadJams: this.engine.jamHistory.filter((j) => j.leadTeam === 'away').length,
        apexJumps: this.engine.stats.apexJumps,
        bigHits: this.engine.stats.bigHits,
        homePenalties: this.engine.stats.homePenalties,
        awayPenalties: this.engine.stats.awayPenalties,
      };
      this.hud.showBoutOver(this.engine.getBoutState(this.roster), stats, this.engine.jamHistory);
    } else if (this.engine.lastJamSummary) {
      this.hud.showJamSummary(this.engine.lastJamSummary, this.engine.jamHistory);
    }
    this.pushHudSnapshot();
  }

  private bumpCombo(): void {
    this.comboCount += 1;
    this.comboTimer = 4.2;
  }

  private setTrickBanner(label: string): void {
    this.activeTrickLabel = label;
    this.activeTrickTimer = 1.65;
  }

  private buildSnapshot(): HudSnapshot {
    const user = this.getUserSkater();
    const speed = Math.hypot(user.velocity.x, user.velocity.z);
    const rules = this.engine.getRulesSnapshot();
    const replaySample = this.replayActive ? this.jamReplay.sample(this.replayTime) : null;
    if (replaySample) {
      rules.jamClock = replaySample.jamClock;
      rules.homeScore = replaySample.homeScore;
      rules.awayScore = replaySample.awayScore;
      rules.leadTeam = replaySample.leadTeam;
      rules.powerJamTeam = replaySample.powerJamTeam;
      rules.period = this.replayPeriod;
      rules.jamNumber = this.replayJamNumber;
    }
    rules.homePenaltiesInBox = this.skaters.filter((s) => s.team === 'home' && s.inBox).length;
    rules.awayPenaltiesInBox = this.skaters.filter((s) => s.team === 'away' && s.inBox).length;

    const starPassReady = this.engine.canStarPass(this.skaters);
    const callOffReady =
      this.engine.mode === 'playing' &&
      this.controlMode !== 'defense' &&
      user.identity.role === 'jammer' &&
      this.engine.leadTeam === 'home' &&
      !user.inBox &&
      !user.fouledOut;

    const penaltyDefensePhase = this.penaltyDefensePhase(user);
    const formationsOnly = penaltyDefensePhase !== null;
    const penaltyTakeoverActive = formationsOnly || this.penaltyBoxTakeoverJammerId !== null;
    const penaltyTakeoverAvailable = this.isPenaltyTakeoverAvailable();
    const boxedJammer = this.penaltyBoxTakeoverJammerId !== null
      ? (this.skaters.find((s) => s.id === this.penaltyBoxTakeoverJammerId) ?? null)
      : user.inBox && user.identity.role === 'jammer'
        ? user
        : null;
    const boxedJammerTimeLeft = boxedJammer ? boxedJammer.boxTimer : 0;
    const boxedJammerSeated = Boolean(boxedJammer && boxedJammer.inBox && boxedJammer.pose === 'box');

    const prompts: ActionPrompt[] = [];
    if (penaltyTakeoverAvailable && !penaltyTakeoverActive) {
      prompts.push({ key: 'B', label: 'Take Over Defense while in Box', tone: 'lead', active: true });
    }
    if (callOffReady) {
      prompts.push({ key: 'C', label: 'Call Off Jam (Lead!)', tone: 'lead', active: true });
    }
    if (starPassReady) {
      prompts.push({ key: 'F', label: 'Star Pass to Pivot!', tone: 'trick', active: true });
    }
    if (this.engine.mode === 'playing' && user.coords.isApexZone && user.coords.inBounds && user.grounded && !user.inBox) {
      prompts.push({ key: 'SPACE', label: 'Apex Jump Zone!', tone: 'trick', active: true });
    }
    if (formationsOnly) {
      prompts.push({ key: '1–4', label: 'Choose a formation · Pivot on auto', tone: 'trick', active: true });
    } else if (penaltyTakeoverActive && prompts.length === 0) {
      prompts.push({ key: 'B', label: 'Return to Penalty Box', tone: 'info', active: true });
    }

    const radar: RadarBlip[] = this.skaters.map((s) => ({
      id: s.id,
      team: s.team,
      role: s.identity.role,
      isUser: s.identity.isUser,
      x: s.position.x,
      z: s.position.z,
      yaw: s.yaw,
      inBox: s.inBox,
      isLead: s.isLead,
      inBounds: s.coords.inBounds,
      number: s.identity.number,
    }));

    const gap = signedTrackDelta(user.coords.s, this.engine.packS);
    const packAheadLabel = gap > 1.2 ? 'BEHIND PACK' : gap < -1.2 ? 'AHEAD OF PACK' : 'IN PACK';

    const bout = this.engine.getBoutState(this.roster);
    if (this.replayActive) {
      bout.period = this.replayPeriod;
      bout.jamNumber = this.replayJamNumber;
      bout.homeScore = rules.homeScore;
      bout.awayScore = rules.awayScore;
    }

    return {
      mode: this.engine.mode,
      bout,
      rules,
      user: {
        id: user.id,
        name: user.identity.name,
        number: user.identity.number,
        team: user.team,
        role: user.identity.role,
        speed,
        maxSpeed: SPRINT_SPEED,
        stamina: user.stamina,
        maxStamina: user.maxStamina,
        isLead: user.isLead,
        inBounds: user.coords.inBounds,
        isAirborne: !user.grounded,
        inPenaltyBox: user.inBox,
        penaltyTimeLeft: user.boxTimer,
        lastPenalty: user.lastPenalty,
        scoringTrip: user.scoringTrip,
        pointsThisJam: this.engine.homeJamScore,
        lapProgress: user.coords.s / TRACK_LENGTH,
        comboCount: this.comboCount,
        trickName: this.activeTrickLabel,
        trickTimer: this.activeTrickTimer,
        formation: this.engine.homeFormation,
        penaltiesCount: user.penaltiesCount,
        fouledOut: user.fouledOut,
        penaltySeated: user.inBox && user.pose === 'box',
        outOfPlayWarning: user.outOfPlayWarned,
        directionWarning: user.reverseWarned,
      },
      cooldowns: this.player.getCooldowns(user, callOffReady, starPassReady),
      radar,
      radarReferees: this.refs.map((r) => ({
        id: r.kind,
        role: r.kind === 'jam_ref' ? 'jam_ref' : 'pack_ref',
        x: r.position.x,
        z: r.position.z,
        yaw: r.yaw,
      })),
      homePalette: this.roster.home.palette,
      awayPalette: this.roster.away.palette,
      prompts,
      jamSummary: this.engine.lastJamSummary,
      muted: this.sound.isMuted(),
      roleChoice: user.identity.role,
      controlsHintVisible: true,
      paused: false,
      cameraLabel: this.cameraRig.getLabel(),
      packGapMeters: gap,
      packAheadLabel,
      speedKph: Math.round(speed * 3.6),
      jev: this.ai.getJevStatus(),
      coachEnabled: this.ai.isCoachEnabled(),
      coachShoutout: this.ai.getCoachShoutout(),
      controlMode: this.controlMode,
      penaltyTakeoverAvailable,
      penaltyTakeoverActive,
      penaltyDefensePhase,
      jammerReturnNotice: this.engine.mode === 'playing' && this.jammerReturnNoticeTimer > 0,
      boxedJammerTimeLeft,
      boxedJammerSeated,
      activeAssist: this.ai.getActiveAssist(),
      assistAvailable: this.canCallAssist(user),
    };
  }

  private pushHudSnapshot(): void {
    this.hud.update(this.buildSnapshot());
  }

  private exposeDebugApis(): void {
    const getSkatersInfo = () =>
      this.skaters.map((s) => ({
        id: s.id,
        team: s.team,
        role: s.identity.role,
        x: s.position.x,
        y: s.position.y,
        z: s.position.z,
        s: s.coords.s,
        lateral: s.coords.lateral,
        speed: Math.hypot(s.velocity.x, s.velocity.z),
        inBox: s.inBox,
        isLead: s.isLead,
        isUser: s.identity.isUser,
        pose: s.pose,
      }));

    const teleportUser = (s: number, lateral = 0, y = 0) => {
      const user = this.getUserSkater();
      const prevS = user.lastTrackedS;
      const ws = wrapS(s);
      const pos = trackToWorld(ws, lateral);
      user.position.set(pos.x, y, pos.z);
      user.velocity.set(0, 0, 0);
      user.coords = worldToTrackCoords(pos.x, pos.z);
      user.unwrappedS += signedTrackDelta(prevS, user.coords.s);
      user.lastTrackedS = user.coords.s;
      user.rig.group.position.copy(user.position);
      this.engine.updatePackAndTrackCoords(this.skaters);
    };

    const debug: DebugApi = {
      getState: () => this.buildSnapshot(),
      getSkaters: getSkatersInfo,
      setMode: (mode: GameMode) => {
        this.engine.mode = mode;
        if (mode === 'title') this.hud.showTitle(this.engine.hasResumableBout(), this.engine.jamNumber);
        else if (mode === 'pre_jam') this.hud.showPreJam(this.engine.preJamCountdown);
        else if (mode === 'playing') this.hud.showPlaying();
        else if (mode === 'jam_summary' && this.engine.lastJamSummary) {
          this.hud.showJamSummary(this.engine.lastJamSummary, this.engine.jamHistory);
        }
        this.pushHudSnapshot();
      },
      startJam: () => {
        this.engine.startJamNow();
        this.beginJamRecording();
        this.hud.showPlaying();
        this.pushHudSnapshot();
      },
      callOffJam: () => {
        if (this.engine.mode === 'playing') {
          this.finishJam('calloff');
        }
      },
      triggerFormation: (f: FormationId) => this.setFormation(f),
      triggerAssist: (assist: AssistId) => this.handleAssistCall(assist),
      triggerStarPass: () => {
        const ev = this.engine.tryStarPass(this.skaters);
        if (ev) this.handleRuleEvent(ev);
      },
      sendToPenaltyBox: (id: string, type: PenaltyType = 'back_block') => {
        const sk = this.skaters.find((s) => s.id === id);
        if (sk) {
          const ev = this.engine.issuePenalty(sk, this.skaters, type);
          if (ev) this.handleRuleEvent(ev);
        }
      },
      setJamClock: (seconds: number) => {
        this.engine.jamClock = Math.max(0, seconds);
      },
      teleportUser,
      addScore: (team: TeamSide, points: number) => {
        this.engine.addScore(team, points);
        this.pushHudSnapshot();
      },
      setCameraPreset: (preset: CameraPreset) => {
        this.cameraRig.setPreset(preset);
        this.lastCameraPreset = preset;
        this.arena.setJumbotronVisible(preset !== 'overhead');
      },
      getTrackInfo: () => ({
        length: TRACK_LENGTH,
        pivotS: TRACK_CONSTANTS.PIVOT_LINE_S,
        jammerS: TRACK_CONSTANTS.JAMMER_LINE_S,
      }),
      getJevStatus: () => this.ai.getJevStatus(),
      setCoachEnabled: (enabled: boolean) => {
        this.setCoachEnabled(enabled);
      },
      setControlMode: (mode: ControlMode) => {
        this.setControlMode(mode);
      },
      togglePenaltyDefenseTakeover: () => this.togglePenaltyBoxDefenseTakeover(),
    };

    window.__DERBY_DEBUG__ = debug;
    window.__DERBY_SIM__ = {
      startJam: () => {
        if (this.engine.mode === 'title') {
          this.handleStartFromTitle(this.userJammerName, this.userJammerNumber);
        }
        this.engine.startJamNow();
        this.beginJamRecording();
        this.hud.showPlaying();
        this.pushHudSnapshot();
      },
      nextJam: () => this.handleNextJam(),
      resetBout: () => this.handleResetBout(),
      setUserJammerName: (name: string, number?: string) => {
        this.handleJammerIdentityChange(name, number ?? this.userJammerNumber);
        this.hud.setUserJammerInput(this.userJammerName, this.userJammerNumber);
      },
      getState: () => this.buildSnapshot(),
      getSkaters: getSkatersInfo,
      triggerAction: (action) => {
        this.player.queueAction(action);
      },
      setFormation: (f) => this.setFormation(f),
      callAssist: (assist) => this.handleAssistCall(assist),
      teleportUser,
      issueTestPenalty: (type: PenaltyType = 'back_block') => {
        const user = this.getUserSkater();
        const ev = this.engine.issuePenalty(user, this.skaters, type);
        if (ev) this.handleRuleEvent(ev);
        this.pushHudSnapshot();
      },
      getJevStatus: () => this.ai.getJevStatus(),
      setCoachEnabled: (enabled: boolean) => {
        this.setCoachEnabled(enabled);
      },
      setControlMode: (mode: ControlMode) => {
        this.setControlMode(mode);
      },
      togglePenaltyDefenseTakeover: () => this.togglePenaltyBoxDefenseTakeover(),
    };
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointerdown', this.onFirstGesture);
    window.removeEventListener('keydown', this.onFirstGesture);
    window.removeEventListener('keydown', this.onKeyDown);
    this.renderer.domElement.removeEventListener('mousedown', this.onMouseDown);
    this.renderer.domElement.removeEventListener('contextmenu', this.onContextMenu);

    this.ai.dispose();
    this.player.dispose();
    this.cameraRig.dispose();
    this.hud.dispose();
    this.sound.dispose();
    this.particles.dispose();
    this.arena.dispose();

    for (const sk of this.skaters) {
      sk.rig.dispose();
    }
    for (const ref of this.refs) {
      ref.rig.dispose();
    }
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
    delete window.__DERBY_DEBUG__;
    delete window.__DERBY_SIM__;
  }
}

// Keep unused export reference friendly for strict checks
export { FOUL_OUT_LIMIT };
