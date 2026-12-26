import type {
  BoutRoster,
  AssistId,
  BoutState,
  CoachShoutout,
  ControlMode,
  FormationId,
  HudSnapshot,
  JamSummary,
  JevAgentStatus,
  SkaterRole,
  TeamRoster,
  ToastTone,
} from '../types';
import { RadarRenderer } from './radar';

export interface HudCallbacks {
  onStart: (jammerName: string, jammerNumber: string) => void;
  onNextJam: () => void;
  onResetBout: () => void;
  onShuffleRoster: () => void;
  onJammerIdentityChange: (name: string, number: string) => void;
  onToggleMute: () => boolean;
  onToggleCoach: () => boolean;
  onTogglePenaltyTakeover?: () => boolean;
  onSelectControlMode: (mode: ControlMode) => void;
  onSelectFormation?: (formation: FormationId) => void;
  onSelectAssist?: (assist: AssistId) => void;
  onRewatchJam?: () => void;
  onExitReplay?: () => void;
}

export interface BoutOverStats {
  totalJams: number;
  homeLeadJams: number;
  awayLeadJams: number;
  apexJumps: number;
  bigHits: number;
  homePenalties: number;
  awayPenalties: number;
}

const TOAST_MAX = 4;
const TOAST_LIFETIME_MS = 3200;
const MAX_FOULS = 7;

const FORMATIONS: ReadonlyArray<{ id: FormationId; num: string; label: string; desc: string }> = [
  { id: 'wall', num: '1', label: 'Wall', desc: 'Tight 4-wall brace' },
  { id: 'tripod', num: '2', label: 'Tripod', desc: '3-brace + 1 offense' },
  { id: 'bridge', num: '3', label: 'Bridge', desc: 'Split zone stretch' },
  { id: 'sweep', num: '4', label: 'Sweep', desc: 'Clear jammer seams' },
];

const ASSISTS: ReadonlyArray<{ id: AssistId; num: string; label: string; desc: string }> = [
  { id: 'whip', num: '5', label: 'Whip', desc: 'Teammate swings jammer forward' },
  { id: 'clear', num: '6', label: 'Clear', desc: 'Open a hole in the wall' },
  { id: 'goat', num: '7', label: 'Goat', desc: 'Hold one blocker and weave' },
];

const CONTROLS_LIST: ReadonlyArray<{ key: string; desc: string }> = [
  { key: 'WASD', desc: 'Skate & steer' },
  { key: 'SHIFT', desc: 'Sprint (stamina)' },
  { key: 'SPACE', desc: 'Jump / Apex Jump' },
  { key: 'V or Right-click', desc: 'Juke / Dodge' },
  { key: 'E', desc: 'Hip / Shoulder Hit' },
  { key: 'Q', desc: 'Spin / Mohawk' },
  { key: '1–4', desc: 'Wall / Tripod / Bridge / Sweep' },
  { key: '5–7', desc: 'Whip / Clear / Goat assists' },
  { key: 'C', desc: 'Call Off Jam (Lead)' },
  { key: 'F', desc: 'Star Pass to Pivot' },
  { key: 'B', desc: 'Play Both: take over defense in box' },
  { key: 'R', desc: 'Recenter Camera' },
];

function formatClock(seconds: number): string {
  const clamped = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatJamClock(seconds: number): string {
  const clamped = Math.max(0, seconds);
  if (clamped < 10 && clamped > 0) {
    return clamped.toFixed(1);
  }
  return formatClock(clamped);
}

function roleIcon(role: SkaterRole): string {
  if (role === 'jammer') return '★';
  if (role === 'pivot') return '≡';
  return '●';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const CONTROL_MODES: ReadonlyArray<{ id: ControlMode; label: string; desc: string }> = [
  { id: 'both', label: 'Play Both', desc: 'You: Jammer + 1–4 Def' },
  { id: 'offense', label: 'Play Offense', desc: 'You: Jammer · Jev: 1–4 Def' },
  { id: 'defense', label: 'Play Defense', desc: 'You: Pivot + 1–4 · Jev: Jammer' },
];

function renderTeamCardHtml(team: TeamRoster, isHome: boolean): string {
  const items = team.skaters
    .map((s) => {
      const userCls = s.isUser ? ' is-user' : '';
      const roleLabel = s.isUser ? `YOU · ${s.role.toUpperCase()}` : s.role.toUpperCase();
      return `
        <li class="roster-row${userCls}" data-skater-id="${escapeHtml(s.id)}">
          <span class="roster-icon" style="color:${s.role === 'jammer' ? '#fde047' : team.palette.primary}">${roleIcon(s.role)}</span>
          <span class="roster-num">#${escapeHtml(s.number)}</span>
          <span class="roster-name">${escapeHtml(s.name)}</span>
          <span class="roster-role">${escapeHtml(roleLabel)}</span>
        </li>
      `;
    })
    .join('');

  return `
    <div class="team-card" style="border-top:3px solid ${team.palette.primary}">
      <div class="team-card-header" style="background:linear-gradient(90deg, ${team.palette.primary}33, transparent)">
        <span class="team-card-name" style="color:#ffffff">${escapeHtml(team.name)}</span>
        <span class="team-card-tag">${isHome ? 'HOME · YOU' : 'AWAY'}</span>
      </div>
      <ul class="team-roster-list">${items}</ul>
    </div>
  `;
}

function renderControlsGridHtml(singleCol = false): string {
  const rows = CONTROLS_LIST.map(
    (c) => `<div class="controls-item"><span class="kbd">${escapeHtml(c.key)}</span><span>${escapeHtml(c.desc)}</span></div>`,
  ).join('');
  return `<div class="controls-grid${singleCol ? ' single-col' : ''}">${rows}</div>`;
}

export function renderRosterFooterHtml(): string {
  return `
    <footer class="roster-footer">
      <a
        class="roster-github-link"
        href="https://github.com/warmersun/rollerderby"
        target="_blank"
        rel="noopener noreferrer"
      >
        <svg class="roster-github-icon" width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/>
        </svg>
        <span>free, open source</span>
      </a>
      <a
        class="roster-footer-link roster-warmersun-link"
        href="https://warmersun.com"
        target="_blank"
        rel="noopener noreferrer"
      >
        <svg class="roster-footer-icon roster-sun-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </svg>
        <span>by Warmer Sun Education</span>
      </a>
    </footer>
  `;
}

function buildJamHistoryHtml(history: JamSummary[], homeShort: string, awayShort: string): string {
  if (history.length === 0) return '';
  const pills = history
    .map((j) => {
      const leadDot =
        j.leadTeam === 'home'
          ? '<span style="color:var(--home-color)">★</span> '
          : j.leadTeam === 'away'
            ? ' <span style="color:var(--away-color)">★</span>'
            : '';
      return `
        <div class="history-pill" title="P${j.period} J${j.jamNumber} · ${homeShort} +${j.homeJamPoints} / ${awayShort} +${j.awayJamPoints}">
          <span class="history-pill-jam">P${j.period} J${j.jamNumber}</span>
          <span class="history-pill-score">${leadDot}${j.homeJamPoints}–${j.awayJamPoints}</span>
        </div>
      `;
    })
    .join('');
  return `
    <div class="jam-history-wrap">
      <div class="jam-history-title">Jam History</div>
      <div class="jam-history-strip">${pills}</div>
    </div>
  `;
}

function buildPreJamStrategyHtml(
  currentFormation: FormationId,
  coachEnabled: boolean,
  controlMode: ControlMode,
  context: 'title' | 'summary',
): string {
  const coachLabel = coachEnabled ? '📣 Jev Coach: ON' : '📣 Jev Coach: OFF';
  const coachActive = coachEnabled ? ' active' : '';
  const modeButtons = CONTROL_MODES.map(
    (m) => `
      <button
        type="button"
        class="strategy-mode-btn${m.id === controlMode ? ' active' : ''}"
        data-strategy-mode="${m.id}"
      >
        <span class="strategy-mode-name">${escapeHtml(m.label)}</span>
        <span class="strategy-mode-desc">${escapeHtml(m.desc)}</span>
      </button>
    `,
  ).join('');
  const jevAutoBadge =
    controlMode === 'offense'
      ? '<span class="jev-auto-badge" data-strategy-auto>JEV AUTO</span>'
      : '<span class="jev-auto-badge hidden" data-strategy-auto>JEV AUTO</span>';
  const buttons = FORMATIONS.map(
    (f) => `
      <button
        type="button"
        class="strategy-form-btn${f.id === currentFormation ? ' active' : ''}"
        data-strategy-form="${f.id}"
      >
        <span class="strategy-form-name">${escapeHtml(f.label)}</span>
        <span class="strategy-form-desc">${escapeHtml(f.desc)}</span>
      </button>
    `,
  ).join('');
  return `
    <div class="strategy-panel" data-strategy="${context}">
      <div class="strategy-mode-grid">${modeButtons}</div>
      <div class="strategy-header">
        <span class="strategy-title-wrap">
          <span class="strategy-title">Starting Pack Formation</span>
          ${jevAutoBadge}
        </span>
        <button
          type="button"
          class="secondary-btn coach-toggle-btn strategy-coach-btn${coachActive}"
          data-strategy-coach="${context}"
        >${coachLabel}</button>
      </div>
      <div class="strategy-form-grid">${buttons}</div>
    </div>
  `;
}

export class HudController {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;

  private roster: BoutRoster | null = null;
  private jamHistory: JamSummary[] = [];
  private muted = false;
  private coachEnabled = false;
  private currentFormation: FormationId = 'wall';
  private currentControlMode: ControlMode = 'both';
  private lastCoachSeq = -1;
  private lastPenaltiesCount = 0;
  private wasInBox = false;
  private lastPenaltyMarker: string | null = null;
  private hitFlashTimer = 0;
  private animTime = 0;
  private lastPerfNow = performance.now();
  private hasSavedBout = false;
  private savedJamNumber = 1;
  private lastUserName = '';
  private lastUserNumber = '42';

  // Root layers
  private readonly vignetteEl: HTMLDivElement;
  private readonly hudLayerEl: HTMLDivElement;
  private readonly preJamEl: HTMLDivElement;
  private readonly titleOverlayEl: HTMLDivElement;
  private readonly jamSummaryOverlayEl: HTMLDivElement;
  private readonly replayBarEl: HTMLDivElement;
  private readonly replayLabelEl: HTMLDivElement;
  private readonly replayFillEl: HTMLDivElement;
  private readonly boutOverOverlayEl: HTMLDivElement;
  private readonly quickDrawerEl: HTMLDivElement;

  // Scoreboard refs
  private readonly sbHomeTeamEl: HTMLDivElement;
  private readonly sbAwayTeamEl: HTMLDivElement;
  private readonly sbHomeSwatchEl: HTMLSpanElement;
  private readonly sbAwaySwatchEl: HTMLSpanElement;
  private readonly sbHomeShortEl: HTMLSpanElement;
  private readonly sbAwayShortEl: HTMLSpanElement;
  private readonly sbHomeScoreEl: HTMLSpanElement;
  private readonly sbAwayScoreEl: HTMLSpanElement;
  private readonly sbHomeJamPtsEl: HTMLSpanElement;
  private readonly sbAwayJamPtsEl: HTMLSpanElement;
  private readonly sbPeriodEl: HTMLSpanElement;
  private readonly sbJamNumEl: HTMLSpanElement;
  private readonly sbJamClockEl: HTMLDivElement;
  private readonly sbBoutClockEl: HTMLDivElement;
  private readonly statusPillsEl: HTMLDivElement;
  private readonly defenseHandoffEl: HTMLDivElement;
  private readonly jammerReturnEl: HTMLDivElement;

  // Telemetry refs
  private readonly telNumberEl: HTMLSpanElement;
  private readonly telNameEl: HTMLSpanElement;
  private readonly telRoleEl: HTMLSpanElement;
  private readonly telStaminaValEl: HTMLSpanElement;
  private readonly telStaminaFillEl: HTMLDivElement;
  private readonly telSpeedEl: HTMLSpanElement;
  private readonly telTripEl: HTMLSpanElement;
  private readonly telFoulsEl: HTMLSpanElement;
  private readonly trickChips: Record<string, { el: HTMLDivElement; cd: HTMLDivElement }>;
  private readonly formationHintEl: HTMLSpanElement;
  private readonly formationBtns: Map<FormationId, HTMLButtonElement>;
  private readonly assistBtns: Map<AssistId, HTMLButtonElement>;

  // Right column & Radar
  private readonly coachHudBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly drawerToggleBtn: HTMLButtonElement;
  private readonly hudResetBtn: HTMLButtonElement;
  private readonly radarPackTagEl: HTMLSpanElement;
  private readonly radarLegendEl: HTMLDivElement;
  private readonly radarCamChipEl: HTMLDivElement;
  private readonly radar: RadarRenderer;

  // Neon Jev AI status panel
  private readonly jevJammerRowEl: HTMLDivElement;
  private readonly jevJammerDotEl: HTMLSpanElement;
  private readonly jevJammerLabelEl: HTMLSpanElement;
  private readonly jevJammerLatencyEl: HTMLSpanElement;
  private readonly jevAwayDefRowEl: HTMLDivElement;
  private readonly jevAwayDefDotEl: HTMLSpanElement;
  private readonly jevAwayDefLabelEl: HTMLSpanElement;
  private readonly jevAwayDefLatencyEl: HTMLSpanElement;
  private readonly jevRefRowEl: HTMLDivElement;
  private readonly jevRefDotEl: HTMLSpanElement;
  private readonly jevRefLabelEl: HTMLSpanElement;
  private readonly jevRefLatencyEl: HTMLSpanElement;
  private readonly jevCoachRowEl: HTMLDivElement;
  private readonly jevCoachDotEl: HTMLSpanElement;
  private readonly jevCoachLabelEl: HTMLSpanElement;
  private readonly jevCoachLatencyEl: HTMLSpanElement;
  private readonly jevHomeAutoRowEl: HTMLDivElement;
  private readonly jevHomeAutoRoleEl: HTMLSpanElement;
  private readonly jevHomeAutoDotEl: HTMLSpanElement;
  private readonly jevHomeAutoLabelEl: HTMLSpanElement;
  private readonly jevHomeAutoLatencyEl: HTMLSpanElement;

  // Coach Shoutout Banner
  private readonly coachCalloutEl: HTMLDivElement;
  private readonly coachKeyEl: HTMLSpanElement;
  private readonly coachShoutEl: HTMLDivElement;
  private readonly coachDetailEl: HTMLDivElement;

  // Prompts, trick banner & toasts
  private readonly trickBannerEl: HTMLDivElement;
  private readonly actionPromptEl: HTMLDivElement;
  private readonly actionPromptKeyEl: HTMLSpanElement;
  private readonly actionPromptLabelEl: HTMLSpanElement;
  private readonly toastStackEl: HTMLDivElement;
  private readonly toastTimers = new Set<number>();

  // Pre-jam refs
  private readonly preJamEyebrowEl: HTMLDivElement;
  private readonly preJamCountEl: HTMLDivElement;
  private readonly preJamSubEl: HTMLDivElement;

  // Title refs
  private readonly identityPromptLabelEl: HTMLSpanElement;
  private readonly jammerNameInput: HTMLInputElement;
  private readonly jammerNumInput: HTMLInputElement;
  private readonly shuffleRosterBtn: HTMLButtonElement;
  private readonly titleRosterGridEl: HTMLDivElement;
  private readonly titleCoachBtn: HTMLButtonElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly titleResetBtn: HTMLButtonElement;

  // Quick drawer refs
  private readonly quickDrawerRosterEl: HTMLDivElement;
  private readonly quickDrawerCloseBtn: HTMLButtonElement;

  // Summary & Bout Over refs
  private readonly jamSummaryCardEl: HTMLDivElement;
  private readonly boutOverCardEl: HTMLDivElement;

  // Bound listeners for cleanup
  private readonly cleanupFns: Array<() => void> = [];

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.root.innerHTML = '';

    // 1. Edge vignette
    this.vignetteEl = document.createElement('div');
    this.vignetteEl.className = 'edge-vignette';
    this.root.appendChild(this.vignetteEl);

    // 2. Active Playing HUD
    this.hudLayerEl = document.createElement('div');
    this.hudLayerEl.className = 'hud-layer hidden';
    this.root.appendChild(this.hudLayerEl);

    // Top-center Scoreboard + Status Pills
    const sbWrap = document.createElement('div');
    sbWrap.className = 'scoreboard-wrap';
    sbWrap.innerHTML = `
      <div class="scoreboard">
        <div class="sb-team home">
          <div class="sb-team-meta">
            <div class="sb-team-label-row">
              <span class="sb-team-swatch" data-sb="home-swatch"></span>
              <span class="sb-team-short" data-sb="home-short">HOME</span>
              <span class="sb-lead-star" title="Lead Jammer">★</span>
            </div>
            <span class="sb-team-jam-pts" data-sb="home-jam">+0</span>
          </div>
          <span class="sb-team-score" data-sb="home-score">0</span>
        </div>
        <div class="sb-center">
          <div class="sb-period-jam">
            <span data-sb="period">P1</span>
            <span class="sb-period-dot"></span>
            <span data-sb="jam">JAM 1</span>
          </div>
          <div class="sb-jam-clock" data-sb="jam-clock">2:00</div>
          <div class="sb-bout-clock" data-sb="bout-clock">BOUT 10:00</div>
        </div>
        <div class="sb-team away">
          <div class="sb-team-meta">
            <div class="sb-team-label-row">
              <span class="sb-lead-star" title="Lead Jammer">★</span>
              <span class="sb-team-short" data-sb="away-short">AWAY</span>
              <span class="sb-team-swatch" data-sb="away-swatch"></span>
            </div>
            <span class="sb-team-jam-pts" data-sb="away-jam">+0</span>
          </div>
          <span class="sb-team-score" data-sb="away-score">0</span>
        </div>
      </div>
      <div class="status-pills" data-sb="pills"></div>
      <div class="defense-handoff hidden" role="status">
        <strong>You're on defense</strong>
        <div>Choose a formation with ${FORMATIONS.map((f) => `<kbd>${f.num}</kbd>`).join(' ')}</div>
        <span>The pivot skates automatically. You’ll skate again on release.</span>
      </div>
      <div class="jammer-return hidden" role="status">
        <strong>You're back on offense</strong>
        <div>Skate with <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd></div>
        <span>Sprint with Shift. Jump with Space. The jammer is back on the track.</span>
      </div>
    `;
    this.hudLayerEl.appendChild(sbWrap);

    this.sbHomeTeamEl = sbWrap.querySelector('.sb-team.home') as HTMLDivElement;
    this.sbAwayTeamEl = sbWrap.querySelector('.sb-team.away') as HTMLDivElement;
    this.sbHomeSwatchEl = sbWrap.querySelector('[data-sb="home-swatch"]') as HTMLSpanElement;
    this.sbAwaySwatchEl = sbWrap.querySelector('[data-sb="away-swatch"]') as HTMLSpanElement;
    this.sbHomeShortEl = sbWrap.querySelector('[data-sb="home-short"]') as HTMLSpanElement;
    this.sbAwayShortEl = sbWrap.querySelector('[data-sb="away-short"]') as HTMLSpanElement;
    this.sbHomeScoreEl = sbWrap.querySelector('[data-sb="home-score"]') as HTMLSpanElement;
    this.sbAwayScoreEl = sbWrap.querySelector('[data-sb="away-score"]') as HTMLSpanElement;
    this.sbHomeJamPtsEl = sbWrap.querySelector('[data-sb="home-jam"]') as HTMLSpanElement;
    this.sbAwayJamPtsEl = sbWrap.querySelector('[data-sb="away-jam"]') as HTMLSpanElement;
    this.sbPeriodEl = sbWrap.querySelector('[data-sb="period"]') as HTMLSpanElement;
    this.sbJamNumEl = sbWrap.querySelector('[data-sb="jam"]') as HTMLSpanElement;
    this.sbJamClockEl = sbWrap.querySelector('[data-sb="jam-clock"]') as HTMLDivElement;
    this.sbBoutClockEl = sbWrap.querySelector('[data-sb="bout-clock"]') as HTMLDivElement;
    this.statusPillsEl = sbWrap.querySelector('[data-sb="pills"]') as HTMLDivElement;
    this.defenseHandoffEl = sbWrap.querySelector('.defense-handoff') as HTMLDivElement;
    this.jammerReturnEl = sbWrap.querySelector('.jammer-return') as HTMLDivElement;

    // Top-left Jammer Telemetry
    const leftCol = document.createElement('div');
    leftCol.className = 'hud-left';
    const formationHtml = FORMATIONS.map(
      (f) => `
        <button type="button" class="form-btn" data-formation="${f.id}">
          <span class="form-num">${f.num}</span>
          <span>${f.label}</span>
        </button>
      `,
    ).join('');
    const assistHtml = ASSISTS.map(
      (a) => `
        <button type="button" class="form-btn assist-btn" data-assist="${a.id}" title="${a.desc}">
          <span class="form-num">${a.num}</span>
          <span>${a.label}</span>
        </button>
      `,
    ).join('');
    leftCol.innerHTML = `
      <div class="telemetry-panel glass-panel">
        <div class="tel-identity">
          <span class="tel-number" data-tel="number">#42</span>
          <div class="tel-name-wrap">
            <span class="tel-name" data-tel="name">Nova Blitz</span>
            <div class="tel-role-row">
              <span class="tel-role-badge" data-tel="role">★ JAMMER</span>
            </div>
          </div>
        </div>
        <div class="tel-bar-block">
          <div class="tel-bar-header">
            <span>Stamina</span>
            <span class="tel-bar-value" data-tel="stamina-val">100%</span>
          </div>
          <div class="tel-bar-track">
            <div class="tel-bar-fill" data-tel="stamina-fill"></div>
          </div>
        </div>
        <div class="tel-metrics">
          <div class="tel-metric">
            <span class="tel-metric-label">Speed</span>
            <span class="tel-metric-val" data-tel="speed">0 km/h</span>
          </div>
          <div class="tel-metric">
            <span class="tel-metric-label">Trip</span>
            <span class="tel-metric-val" data-tel="trip">INIT</span>
          </div>
          <div class="tel-metric">
            <span class="tel-metric-label">Fouls</span>
            <span class="tel-metric-val" data-tel="fouls">0/${MAX_FOULS}</span>
          </div>
        </div>
        <div class="trick-chips">
          <div class="trick-chip ready" data-trick="juke" title="V or right-click to juke"><div class="cd-overlay"></div><span class="trick-chip-key">V</span><span class="trick-chip-label">Juke</span></div>
          <div class="trick-chip ready" data-trick="block"><div class="cd-overlay"></div><span class="trick-chip-key">E</span><span class="trick-chip-label">Hit</span></div>
          <div class="trick-chip ready" data-trick="spin"><div class="cd-overlay"></div><span class="trick-chip-key">Q</span><span class="trick-chip-label">Spin</span></div>
          <div class="trick-chip ready" data-trick="jump"><div class="cd-overlay"></div><span class="trick-chip-key">SPC</span><span class="trick-chip-label">Apex Jump</span></div>
          <div class="trick-chip special-lead" data-trick="calloff"><div class="cd-overlay"></div><span class="trick-chip-key">C</span><span class="trick-chip-label">Call Off</span></div>
          <div class="trick-chip special-pass" data-trick="starpass"><div class="cd-overlay"></div><span class="trick-chip-key">F</span><span class="trick-chip-label">Star Pass</span></div>
        </div>
        <div class="formation-section">
          <div class="formation-header">
            <span>Pack Formation</span>
            <span data-tel="form-hint">Keys 1–4</span>
          </div>
          <div class="formation-bar">${formationHtml}</div>
        </div>
        <div class="formation-section assist-section">
          <div class="formation-header">
            <span>Offense Assists</span>
            <span>Keys 5–7</span>
          </div>
          <div class="assist-bar">${assistHtml}</div>
        </div>
      </div>
    `;
    this.hudLayerEl.appendChild(leftCol);

    this.telNumberEl = leftCol.querySelector('[data-tel="number"]') as HTMLSpanElement;
    this.telNameEl = leftCol.querySelector('[data-tel="name"]') as HTMLSpanElement;
    this.telRoleEl = leftCol.querySelector('[data-tel="role"]') as HTMLSpanElement;
    this.telStaminaValEl = leftCol.querySelector('[data-tel="stamina-val"]') as HTMLSpanElement;
    this.telStaminaFillEl = leftCol.querySelector('[data-tel="stamina-fill"]') as HTMLDivElement;
    this.telSpeedEl = leftCol.querySelector('[data-tel="speed"]') as HTMLSpanElement;
    this.telTripEl = leftCol.querySelector('[data-tel="trip"]') as HTMLSpanElement;
    this.telFoulsEl = leftCol.querySelector('[data-tel="fouls"]') as HTMLSpanElement;

    this.trickChips = {};
    for (const key of ['juke', 'block', 'spin', 'jump', 'calloff', 'starpass']) {
      const el = leftCol.querySelector(`[data-trick="${key}"]`) as HTMLDivElement;
      const cd = el.querySelector('.cd-overlay') as HTMLDivElement;
      this.trickChips[key] = { el, cd };
    }

    this.formationHintEl = leftCol.querySelector('[data-tel="form-hint"]') as HTMLSpanElement;
    this.formationBtns = new Map();
    leftCol.querySelectorAll<HTMLButtonElement>('[data-formation]').forEach((btn) => {
      const id = btn.dataset.formation as FormationId;
      this.formationBtns.set(id, btn);
      const handler = () => {
        this.callbacks.onSelectFormation?.(id);
      };
      btn.addEventListener('click', handler);
      this.cleanupFns.push(() => btn.removeEventListener('click', handler));
    });
    this.assistBtns = new Map();
    leftCol.querySelectorAll<HTMLButtonElement>('[data-assist]').forEach((btn) => {
      const id = btn.dataset.assist as AssistId;
      this.assistBtns.set(id, btn);
      const handler = () => {
        this.callbacks.onSelectAssist?.(id);
      };
      btn.addEventListener('click', handler);
      this.cleanupFns.push(() => btn.removeEventListener('click', handler));
    });

    // Top-right Utilities + WFTDA Oval Radar
    const rightCol = document.createElement('div');
    rightCol.className = 'hud-right';
    rightCol.innerHTML = `
      <div class="hud-actions">
        <button type="button" class="icon-btn coach-toggle-btn" data-action="hud-coach" title="Toggle Bench Coach (T)">[T] Coach: OFF</button>
        <button type="button" class="icon-btn" data-action="mute" title="Toggle Sound">🔊 Sound</button>
        <button type="button" class="icon-btn" data-action="drawer" title="Roster & Controls">☰ Roster</button>
        <button type="button" class="icon-btn" data-action="hud-reset" title="Reset Bout">↺ Reset</button>
      </div>
      <div class="radar-panel glass-panel">
        <div class="radar-header">
          <span>WFTDA Track Radar</span>
          <span class="radar-pack-tag" data-radar="pack">PACK</span>
        </div>
        <canvas class="radar-canvas"></canvas>
        <div class="radar-legend" data-radar="legend"></div>
      </div>
      <div class="radar-cam-chip glass-panel" data-radar="cam">Chase Cam · R Recenter</div>
      <div class="jev-panel glass-panel">
        <div class="jev-header">JEV AI · NEON</div>
        <div class="jev-row" data-jev-row="jammer">
          <span class="jev-dot idle" data-jev-dot="jammer"></span>
          <span class="jev-role">Away Jammer</span>
          <span class="jev-label" data-jev-label="jammer">Standby</span>
          <span class="jev-latency" data-jev-lat="jammer"></span>
        </div>
        <div class="jev-row" data-jev-row="awayDefense">
          <span class="jev-dot idle" data-jev-dot="awayDefense"></span>
          <span class="jev-role">Away Defense</span>
          <span class="jev-label" data-jev-label="awayDefense">Standby</span>
          <span class="jev-latency" data-jev-lat="awayDefense"></span>
        </div>
        <div class="jev-row" data-jev-row="referee">
          <span class="jev-dot idle" data-jev-dot="referee"></span>
          <span class="jev-role">Referee</span>
          <span class="jev-label" data-jev-label="referee">Standby</span>
          <span class="jev-latency" data-jev-lat="referee"></span>
        </div>
        <div class="jev-row" data-jev-row="coach">
          <span class="jev-dot idle" data-jev-dot="coach"></span>
          <span class="jev-role">Coach</span>
          <span class="jev-label" data-jev-label="coach">Off</span>
          <span class="jev-latency" data-jev-lat="coach"></span>
        </div>
        <div class="jev-row hidden" data-jev-row="homeAuto">
          <span class="jev-dot idle" data-jev-dot="homeAuto"></span>
          <span class="jev-role" data-jev-role="homeAuto">Home Defense</span>
          <span class="jev-label" data-jev-label="homeAuto">Standby</span>
          <span class="jev-latency" data-jev-lat="homeAuto"></span>
        </div>
      </div>
    `;
    this.hudLayerEl.appendChild(rightCol);

    this.coachHudBtn = rightCol.querySelector('[data-action="hud-coach"]') as HTMLButtonElement;
    this.muteBtn = rightCol.querySelector('[data-action="mute"]') as HTMLButtonElement;
    this.drawerToggleBtn = rightCol.querySelector('[data-action="drawer"]') as HTMLButtonElement;
    this.hudResetBtn = rightCol.querySelector('[data-action="hud-reset"]') as HTMLButtonElement;
    this.radarPackTagEl = rightCol.querySelector('[data-radar="pack"]') as HTMLSpanElement;
    this.radarLegendEl = rightCol.querySelector('[data-radar="legend"]') as HTMLDivElement;
    this.radarCamChipEl = rightCol.querySelector('[data-radar="cam"]') as HTMLDivElement;

    this.jevJammerRowEl = rightCol.querySelector('[data-jev-row="jammer"]') as HTMLDivElement;
    this.jevJammerDotEl = rightCol.querySelector('[data-jev-dot="jammer"]') as HTMLSpanElement;
    this.jevJammerLabelEl = rightCol.querySelector('[data-jev-label="jammer"]') as HTMLSpanElement;
    this.jevJammerLatencyEl = rightCol.querySelector('[data-jev-lat="jammer"]') as HTMLSpanElement;
    this.jevAwayDefRowEl = rightCol.querySelector('[data-jev-row="awayDefense"]') as HTMLDivElement;
    this.jevAwayDefDotEl = rightCol.querySelector('[data-jev-dot="awayDefense"]') as HTMLSpanElement;
    this.jevAwayDefLabelEl = rightCol.querySelector('[data-jev-label="awayDefense"]') as HTMLSpanElement;
    this.jevAwayDefLatencyEl = rightCol.querySelector('[data-jev-lat="awayDefense"]') as HTMLSpanElement;
    this.jevRefRowEl = rightCol.querySelector('[data-jev-row="referee"]') as HTMLDivElement;
    this.jevRefDotEl = rightCol.querySelector('[data-jev-dot="referee"]') as HTMLSpanElement;
    this.jevRefLabelEl = rightCol.querySelector('[data-jev-label="referee"]') as HTMLSpanElement;
    this.jevRefLatencyEl = rightCol.querySelector('[data-jev-lat="referee"]') as HTMLSpanElement;
    this.jevCoachRowEl = rightCol.querySelector('[data-jev-row="coach"]') as HTMLDivElement;
    this.jevCoachDotEl = rightCol.querySelector('[data-jev-dot="coach"]') as HTMLSpanElement;
    this.jevCoachLabelEl = rightCol.querySelector('[data-jev-label="coach"]') as HTMLSpanElement;
    this.jevCoachLatencyEl = rightCol.querySelector('[data-jev-lat="coach"]') as HTMLSpanElement;
    this.jevHomeAutoRowEl = rightCol.querySelector('[data-jev-row="homeAuto"]') as HTMLDivElement;
    this.jevHomeAutoRoleEl = rightCol.querySelector('[data-jev-role="homeAuto"]') as HTMLSpanElement;
    this.jevHomeAutoDotEl = rightCol.querySelector('[data-jev-dot="homeAuto"]') as HTMLSpanElement;
    this.jevHomeAutoLabelEl = rightCol.querySelector('[data-jev-label="homeAuto"]') as HTMLSpanElement;
    this.jevHomeAutoLatencyEl = rightCol.querySelector('[data-jev-lat="homeAuto"]') as HTMLSpanElement;

    // Bench Coach Shoutout Banner (upper-center below scoreboard pills)
    this.coachCalloutEl = document.createElement('div');
    this.coachCalloutEl.className = 'coach-callout urgency-normal hidden';
    this.coachCalloutEl.innerHTML = `
      <div class="coach-callout-top">
        <span class="coach-callout-badge">📣 COACH</span>
        <span class="coach-callout-key" data-coach="key">SHIFT</span>
      </div>
      <div class="coach-callout-shout" data-coach="shout">SPRINT OPEN LANE!</div>
      <div class="coach-callout-detail" data-coach="detail">Drive hard around the turn.</div>
    `;
    this.hudLayerEl.appendChild(this.coachCalloutEl);
    this.coachKeyEl = this.coachCalloutEl.querySelector('[data-coach="key"]') as HTMLSpanElement;
    this.coachShoutEl = this.coachCalloutEl.querySelector('[data-coach="shout"]') as HTMLDivElement;
    this.coachDetailEl = this.coachCalloutEl.querySelector('[data-coach="detail"]') as HTMLDivElement;

    const radarCanvas = rightCol.querySelector('.radar-canvas') as HTMLCanvasElement;
    this.radar = new RadarRenderer(radarCanvas, 290, 192);

    // Quick Roster & Controls Drawer
    this.quickDrawerEl = document.createElement('div');
    this.quickDrawerEl.className = 'quick-drawer hidden';
    this.quickDrawerEl.innerHTML = `
      <div class="quick-drawer-header">
        <span>Roster &amp; Controls</span>
        <button type="button" class="icon-btn" data-action="close-drawer">✕</button>
      </div>
      <div data-drawer="roster"></div>
      ${renderControlsGridHtml(true)}
      ${renderRosterFooterHtml()}
    `;
    this.hudLayerEl.appendChild(this.quickDrawerEl);
    this.quickDrawerRosterEl = this.quickDrawerEl.querySelector('[data-drawer="roster"]') as HTMLDivElement;
    this.quickDrawerCloseBtn = this.quickDrawerEl.querySelector('[data-action="close-drawer"]') as HTMLButtonElement;

    // Trick Banner, Toast Stack & Action Prompt Pill
    this.trickBannerEl = document.createElement('div');
    this.trickBannerEl.className = 'trick-banner hidden';
    this.hudLayerEl.appendChild(this.trickBannerEl);

    this.toastStackEl = document.createElement('div');
    this.toastStackEl.className = 'toast-stack';
    this.hudLayerEl.appendChild(this.toastStackEl);

    this.actionPromptEl = document.createElement('div');
    this.actionPromptEl.className = 'action-prompt hidden';
    this.actionPromptEl.innerHTML = `
      <span class="action-prompt-key">C</span>
      <span class="action-prompt-label">Call Off Jam</span>
    `;
    this.hudLayerEl.appendChild(this.actionPromptEl);
    this.actionPromptKeyEl = this.actionPromptEl.querySelector('.action-prompt-key') as HTMLSpanElement;
    this.actionPromptLabelEl = this.actionPromptEl.querySelector('.action-prompt-label') as HTMLSpanElement;

    // 3. Pre-jam Countdown Banner
    this.preJamEl = document.createElement('div');
    this.preJamEl.className = 'prejam-banner hidden';
    this.preJamEl.innerHTML = `
      <div class="prejam-eyebrow">PERIOD 1 · JAM 1</div>
      <div class="prejam-count">3</div>
      <div class="prejam-sub">Skaters to the Jammer &amp; Pivot Lines!</div>
    `;
    this.root.appendChild(this.preJamEl);
    this.replayBarEl = document.createElement('div');
    this.replayBarEl.className = 'replay-bar hidden';
    this.replayBarEl.innerHTML = `
      <div class="replay-label">REPLAY</div>
      <div class="replay-track"><div class="replay-fill"></div></div>
      <button type="button" class="secondary-btn" data-action="exit-replay">Back to Summary</button>
    `;
    this.root.appendChild(this.replayBarEl);
    this.replayLabelEl = this.replayBarEl.querySelector('.replay-label') as HTMLDivElement;
    this.replayFillEl = this.replayBarEl.querySelector('.replay-fill') as HTMLDivElement;
    this.replayBarEl.querySelector('[data-action="exit-replay"]')?.addEventListener('click', () => {
      this.callbacks.onExitReplay?.();
    });
    this.preJamEyebrowEl = this.preJamEl.querySelector('.prejam-eyebrow') as HTMLDivElement;
    this.preJamCountEl = this.preJamEl.querySelector('.prejam-count') as HTMLDivElement;
    this.preJamSubEl = this.preJamEl.querySelector('.prejam-sub') as HTMLDivElement;

    // 4. Title / Pre-Bout Overlay
    this.titleOverlayEl = document.createElement('div');
    this.titleOverlayEl.className = 'overlay-screen';
    this.titleOverlayEl.innerHTML = `
      <div class="overlay-card">
        <div class="title-crest" aria-hidden="true">
          <svg viewBox="0 0 80 68" fill="none" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="rdStarGrad" x1="40" y1="4" x2="40" y2="54" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#fef08a"/>
                <stop offset="60%" stop-color="#facc15"/>
                <stop offset="100%" stop-color="#f97316"/>
              </linearGradient>
            </defs>
            <ellipse cx="40" cy="34" rx="34" ry="26" stroke="#7dd3fc" stroke-width="2.2" stroke-opacity="0.7" fill="rgba(15,23,42,0.72)"/>
            <ellipse cx="40" cy="34" rx="25" ry="18" stroke="#f8fafc" stroke-width="1.4" stroke-dasharray="4 3" stroke-opacity="0.45"/>
            <path d="M40 7L47.2 22.8L64.5 24.8L51.6 36.6L55.1 53.5L40 45L24.9 53.5L28.4 36.6L15.5 24.8L32.8 22.8L40 7Z" fill="url(#rdStarGrad)" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>
            <circle cx="29" cy="59" r="4.2" fill="#e11d48" stroke="#0b1220" stroke-width="1.5"/>
            <circle cx="51" cy="59" r="4.2" fill="#0284c7" stroke="#0b1220" stroke-width="1.5"/>
          </svg>
        </div>
        <div class="title-eyebrow">WFTDA Flat Track Derby</div>
        <h1 class="title-heading">Flat Track Roller Derby</h1>
        <p class="title-subtitle">
          Break through the pack, earn Lead Jammer, chain apex jumps &amp; jukes, and lead your squad to victory.
        </p>

        <div class="jammer-input-card">
          <div class="jammer-input-label">
            <span data-input-label="identity">★ Your Jammer Derby Name &amp; Jersey #</span>
            <span style="opacity:0.75">Live updates roster &amp; jersey</span>
          </div>
          <div class="jammer-input-row">
            <input
              type="text"
              class="derby-input"
              data-input="jammer-name"
              maxlength="24"
              placeholder="e.g. Nova Blitz"
              autocomplete="off"
              spellcheck="false"
            />
            <input
              type="text"
              class="derby-input num-input"
              data-input="jammer-num"
              maxlength="4"
              placeholder="42"
              autocomplete="off"
              inputmode="numeric"
            />
            <button type="button" class="secondary-btn" data-action="shuffle">↻ Shuffle Roster</button>
          </div>
        </div>

        <div class="roster-grid" data-title="roster-grid"></div>
        ${renderControlsGridHtml(false)}
        ${buildPreJamStrategyHtml(this.currentFormation, this.coachEnabled, this.currentControlMode, 'title')}

        <div class="overlay-actions">
          <button type="button" class="primary-btn" data-action="start">Roll Out — Jam 1!</button>
          <button type="button" class="secondary-btn btn-lg hidden" data-action="title-reset">Reset Bout</button>
        </div>
        ${renderRosterFooterHtml()}
      </div>
    `;
    this.root.appendChild(this.titleOverlayEl);

    this.identityPromptLabelEl = this.titleOverlayEl.querySelector('[data-input-label="identity"]') as HTMLSpanElement;
    this.jammerNameInput = this.titleOverlayEl.querySelector('[data-input="jammer-name"]') as HTMLInputElement;
    this.jammerNumInput = this.titleOverlayEl.querySelector('[data-input="jammer-num"]') as HTMLInputElement;
    this.shuffleRosterBtn = this.titleOverlayEl.querySelector('[data-action="shuffle"]') as HTMLButtonElement;
    this.titleRosterGridEl = this.titleOverlayEl.querySelector('[data-title="roster-grid"]') as HTMLDivElement;
    this.titleCoachBtn = this.titleOverlayEl.querySelector('[data-strategy-coach="title"]') as HTMLButtonElement;
    this.startBtn = this.titleOverlayEl.querySelector('[data-action="start"]') as HTMLButtonElement;
    this.titleResetBtn = this.titleOverlayEl.querySelector('[data-action="title-reset"]') as HTMLButtonElement;

    // 5. Jam Summary Overlay
    this.jamSummaryOverlayEl = document.createElement('div');
    this.jamSummaryOverlayEl.className = 'overlay-screen hidden';
    this.jamSummaryCardEl = document.createElement('div');
    this.jamSummaryCardEl.className = 'overlay-card compact';
    this.jamSummaryOverlayEl.appendChild(this.jamSummaryCardEl);
    this.root.appendChild(this.jamSummaryOverlayEl);

    // 6. Bout Over Overlay
    this.boutOverOverlayEl = document.createElement('div');
    this.boutOverOverlayEl.className = 'overlay-screen hidden';
    this.boutOverCardEl = document.createElement('div');
    this.boutOverCardEl.className = 'overlay-card compact';
    this.boutOverOverlayEl.appendChild(this.boutOverCardEl);
    this.root.appendChild(this.boutOverOverlayEl);

    this.bindEvents();
  }

  private bindEvents(): void {
    const listen = <K extends keyof HTMLElementEventMap>(
      el: HTMLElement,
      type: K,
      fn: (ev: HTMLElementEventMap[K]) => void,
    ) => {
      el.addEventListener(type, fn);
      this.cleanupFns.push(() => el.removeEventListener(type, fn));
    };

    // CRITICAL: isolate typing inside Jammer Name / Number inputs from game hotkeys!
    const stopKeys = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.type === 'keydown' && e.key === 'Enter') {
        e.preventDefault();
        this.emitStart();
      }
    };
    const emitIdentity = () => {
      const name = this.jammerNameInput.value;
      const num = this.jammerNumInput.value.replace(/[^0-9A-Za-z]/g, '').slice(0, 4);
      if (num !== this.jammerNumInput.value) {
        this.jammerNumInput.value = num;
      }
      this.lastUserName = name;
      this.lastUserNumber = num;
      this.applyUserIdentityToRosterPreview(name, num);
      this.callbacks.onJammerIdentityChange(name.trim(), num.trim());
    };

    for (const input of [this.jammerNameInput, this.jammerNumInput]) {
      listen(input, 'keydown', stopKeys);
      listen(input, 'keyup', (e) => e.stopPropagation());
      listen(input, 'keypress', (e) => e.stopPropagation());
      listen(input, 'input', emitIdentity);
    }

    listen(this.shuffleRosterBtn, 'click', () => {
      this.callbacks.onShuffleRoster();
    });

    listen(this.startBtn, 'click', () => {
      this.emitStart();
    });

    listen(this.titleResetBtn, 'click', () => {
      this.resetInternalStats();
      this.callbacks.onResetBout();
    });

    listen(this.hudResetBtn, 'click', () => {
      this.resetInternalStats();
      this.callbacks.onResetBout();
    });

    this.titleOverlayEl
      .querySelectorAll<HTMLButtonElement>('[data-strategy-mode]')
      .forEach((btn) => {
        const mode = btn.dataset.strategyMode as ControlMode;
        listen(btn, 'click', () => {
          this.setControlMode(mode);
          this.callbacks.onSelectControlMode(mode);
        });
      });

    this.titleOverlayEl
      .querySelectorAll<HTMLButtonElement>('[data-strategy-form]')
      .forEach((btn) => {
        const id = btn.dataset.strategyForm as FormationId;
        listen(btn, 'click', () => {
          this.setFormation(id);
          this.callbacks.onSelectFormation?.(id);
        });
      });

    listen(this.titleCoachBtn, 'click', () => {
      const nextCoach = this.callbacks.onToggleCoach();
      this.setCoachEnabled(nextCoach);
    });

    listen(this.coachHudBtn, 'click', () => {
      const nextCoach = this.callbacks.onToggleCoach();
      this.setCoachEnabled(nextCoach);
    });

    listen(this.muteBtn, 'click', () => {
      const nextMuted = this.callbacks.onToggleMute();
      this.setMuted(nextMuted);
    });

    listen(this.drawerToggleBtn, 'click', () => {
      const hidden = this.quickDrawerEl.classList.toggle('hidden');
      this.drawerToggleBtn.classList.toggle('active', !hidden);
    });

    listen(this.quickDrawerCloseBtn, 'click', () => {
      this.quickDrawerEl.classList.add('hidden');
      this.drawerToggleBtn.classList.remove('active');
    });

    listen(this.actionPromptEl, 'click', () => {
      if (this.actionPromptEl.dataset.action === 'penalty-takeover') {
        this.callbacks.onTogglePenaltyTakeover?.();
      }
    });
  }

  private emitStart(): void {
    const cleanName = this.jammerNameInput.value.trim();
    const cleanNum = this.jammerNumInput.value.replace(/[^0-9A-Za-z]/g, '').trim();
    this.callbacks.onStart(cleanName, cleanNum);
  }

  private resetInternalStats(): void {
    this.jamHistory = [];
    this.lastPenaltiesCount = 0;
    this.wasInBox = false;
    this.lastPenaltyMarker = null;
    this.hitFlashTimer = 0;
  }

  private applyUserIdentityToRosterPreview(rawName: string, rawNum: string): void {
    if (!this.roster) return;
    const userSkater = this.roster.home.skaters.find((s) => s.isUser);
    if (!userSkater) return;

    const displayName = rawName.trim() || userSkater.name;
    const displayNum = rawNum.trim() || userSkater.number;

    const rows = this.root.querySelectorAll<HTMLLIElement>('.roster-row.is-user');
    rows.forEach((row) => {
      const nameEl = row.querySelector('.roster-name');
      const numEl = row.querySelector('.roster-num');
      if (nameEl) nameEl.textContent = displayName;
      if (numEl) numEl.textContent = `#${displayNum}`;
    });
  }

  private applyPaletteVars(): void {
    if (!this.roster) return;
    this.root.style.setProperty('--home-color', this.roster.home.palette.primary);
    this.root.style.setProperty('--away-color', this.roster.away.palette.primary);
  }

  private renderRosterPanels(): void {
    if (!this.roster) return;
    this.applyPaletteVars();
    const html = renderTeamCardHtml(this.roster.home, true) + renderTeamCardHtml(this.roster.away, false);
    this.titleRosterGridEl.innerHTML = html;
    this.quickDrawerRosterEl.innerHTML = html;
    this.applyUserIdentityToRosterPreview(this.jammerNameInput.value, this.jammerNumInput.value);
    this.renderRadarLegend(
      this.roster.home.shortName,
      this.roster.away.shortName,
      this.roster.home.palette.primary,
      this.roster.away.palette.primary,
    );
  }

  private renderRadarLegend(homeShort: string, awayShort: string, homeColor: string, awayColor: string): void {
    this.radarLegendEl.innerHTML = `
      <span class="radar-legend-group">
        <span class="radar-legend-item"><i class="radar-dot" style="background:${homeColor}"></i>${escapeHtml(homeShort)}</span>
        <span class="radar-legend-item"><i class="radar-dot" style="background:${awayColor}"></i>${escapeHtml(awayShort)}</span>
      </span>
      <span class="radar-legend-group">
        <span class="radar-legend-item"><span class="radar-symbol star" title="Team color star; gold outline = Lead">★</span>Jam</span>
        <span class="radar-legend-item"><span class="radar-symbol">≡</span>Pvt</span>
        <span class="radar-legend-item"><i class="radar-ref-diamond"></i>Ref</span>
      </span>
    `;
  }

  setRoster(roster: BoutRoster): void {
    this.roster = roster;
    const userSkater = roster.home.skaters.find((s) => s.isUser);
    if (userSkater) {
      if (!this.jammerNameInput.value.trim()) {
        this.jammerNameInput.value = userSkater.name;
        this.lastUserName = userSkater.name;
      }
      if (!this.jammerNumInput.value.trim()) {
        this.jammerNumInput.value = userSkater.number;
        this.lastUserNumber = userSkater.number;
      }
    }
    this.renderRosterPanels();
  }

  setUserJammerInput(name: string, number: string): void {
    this.jammerNameInput.value = name;
    this.jammerNumInput.value = number;
    this.lastUserName = name;
    this.lastUserNumber = number;
    this.applyUserIdentityToRosterPreview(name, number);
  }

  showTitle(hasSavedBout = false, savedJamNumber = 1): void {
    this.hasSavedBout = hasSavedBout;
    this.savedJamNumber = savedJamNumber;
    this.titleOverlayEl.classList.remove('hidden');
    this.hudLayerEl.classList.add('hidden');
    this.preJamEl.classList.add('hidden');
    this.jamSummaryOverlayEl.classList.add('hidden');
    this.boutOverOverlayEl.classList.add('hidden');
    this.replayBarEl.classList.add('hidden');
    this.quickDrawerEl.classList.add('hidden');
    this.drawerToggleBtn.classList.remove('active');

    if (hasSavedBout && savedJamNumber > 1) {
      this.startBtn.textContent = `Resume Bout — Jam ${savedJamNumber}`;
      this.titleResetBtn.classList.remove('hidden');
    } else {
      this.startBtn.textContent = 'Roll Out — Jam 1!';
      this.titleResetBtn.classList.add('hidden');
    }
  }

  showPreJam(countdownSeconds = 3): void {
    this.titleOverlayEl.classList.add('hidden');
    this.hudLayerEl.classList.remove('hidden');
    this.preJamEl.classList.remove('hidden');
    this.jamSummaryOverlayEl.classList.add('hidden');
    this.boutOverOverlayEl.classList.add('hidden');
    this.replayBarEl.classList.add('hidden');
    this.updatePreJamCountdown(countdownSeconds, this.savedJamNumber, 1);
  }

  private updatePreJamCountdown(seconds: number, jamNumber: number, period: number): void {
    this.preJamEyebrowEl.textContent = `PERIOD ${period} · JAM ${jamNumber}`;
    if (seconds > 0.2) {
      this.preJamCountEl.textContent = String(Math.ceil(seconds));
      this.preJamSubEl.textContent = 'Skaters to the Jammer & Pivot Lines!';
    } else {
      this.preJamCountEl.textContent = 'ROLL!';
      this.preJamSubEl.textContent = 'Break through the pack for Lead Jammer!';
    }
  }

  showPlaying(): void {
    this.titleOverlayEl.classList.add('hidden');
    this.hudLayerEl.classList.remove('hidden');
    this.preJamEl.classList.add('hidden');
    this.jamSummaryOverlayEl.classList.add('hidden');
    this.boutOverOverlayEl.classList.add('hidden');
    this.replayBarEl.classList.add('hidden');
  }

  showReplay(period: number, jamNumber: number): void {
    this.jamSummaryOverlayEl.classList.add('hidden');
    this.replayBarEl.classList.remove('hidden');
    this.replayLabelEl.textContent = `REPLAY · PERIOD ${period} · JAM ${jamNumber}`;
    this.replayFillEl.style.transform = 'scaleX(0)';
  }

  updateReplayProgress(progress: number): void {
    const clamped = Math.max(0, Math.min(1, progress));
    this.replayFillEl.style.transform = `scaleX(${clamped})`;
  }

  hideReplay(): void {
    this.replayBarEl.classList.add('hidden');
  }

  showJamSummary(summary: JamSummary, history?: JamSummary[]): void {
    this.titleOverlayEl.classList.add('hidden');
    this.hudLayerEl.classList.remove('hidden');
    this.preJamEl.classList.add('hidden');
    this.jamSummaryOverlayEl.classList.remove('hidden');
    this.boutOverOverlayEl.classList.add('hidden');
    this.replayBarEl.classList.add('hidden');
    this.quickDrawerEl.classList.add('hidden');

    if (history) {
      this.jamHistory = [...history];
    } else {
      const idx = this.jamHistory.findIndex(
        (h) => h.period === summary.period && h.jamNumber === summary.jamNumber,
      );
      if (idx >= 0) this.jamHistory[idx] = summary;
      else this.jamHistory.push(summary);
    }

    const homeName = this.roster?.home.shortName ?? 'HOME';
    const awayName = this.roster?.away.shortName ?? 'AWAY';
    const homeColor = this.roster?.home.palette.primary ?? '#e11d48';
    const awayColor = this.roster?.away.palette.primary ?? '#0284c7';
    const leadLabel =
      summary.leadTeam === 'home'
        ? `★ Lead: ${homeName}`
        : summary.leadTeam === 'away'
          ? `★ Lead: ${awayName}`
          : 'No Lead Jammer';
    const endLabel =
      summary.endedBy === 'calloff'
        ? 'Called Off'
        : summary.endedBy === 'bout_end'
          ? 'Bout Ended'
          : 'Jam Clock Expired';

    this.jamSummaryCardEl.innerHTML = `
      <div class="summary-header-badge">Period ${summary.period} · Jam ${summary.jamNumber} · ${escapeHtml(endLabel)}</div>
      <div class="title-eyebrow" style="color:#fef08a">${escapeHtml(leadLabel)}</div>
      <div class="summary-scores">
        <div class="summary-team">
          <span class="summary-team-name" style="color:${homeColor}">${escapeHtml(homeName)}</span>
          <span class="summary-team-total">${summary.homeTotalPoints}</span>
          <span class="summary-team-delta">+${summary.homeJamPoints} this jam</span>
        </div>
        <span class="summary-vs">VS</span>
        <div class="summary-team">
          <span class="summary-team-name" style="color:${awayColor}">${escapeHtml(awayName)}</span>
          <span class="summary-team-total">${summary.awayTotalPoints}</span>
          <span class="summary-team-delta">+${summary.awayJamPoints} this jam</span>
        </div>
      </div>
      <div class="summary-mvp">★ ${escapeHtml(summary.mvpLine)}</div>
      <div class="summary-stats">
        <div class="summary-stat">
          <span class="summary-stat-label">Apex Jumps</span>
          <span class="summary-stat-val">${summary.apexJumps}</span>
        </div>
        <div class="summary-stat">
          <span class="summary-stat-label">Big Hits</span>
          <span class="summary-stat-val">${summary.bigHits}</span>
        </div>
        <div class="summary-stat">
          <span class="summary-stat-label">${escapeHtml(homeName)} Pens</span>
          <span class="summary-stat-val">${summary.homePenalties}</span>
        </div>
        <div class="summary-stat">
          <span class="summary-stat-label">${escapeHtml(awayName)} Pens</span>
          <span class="summary-stat-val">${summary.awayPenalties}</span>
        </div>
      </div>
      ${buildJamHistoryHtml(this.jamHistory, homeName, awayName)}
      ${buildPreJamStrategyHtml(this.currentFormation, this.coachEnabled, this.currentControlMode, 'summary')}
      <div class="overlay-actions">
        <button type="button" class="secondary-btn btn-lg" data-action="rewatch-jam">Rewatch Jam</button>
        <button type="button" class="primary-btn" data-action="next-jam">Next Jam →</button>
        <button type="button" class="secondary-btn btn-lg" data-action="summary-reset">Reset Bout</button>
      </div>
    `;

    this.jamSummaryCardEl
      .querySelectorAll<HTMLButtonElement>('[data-strategy-mode]')
      .forEach((btn) => {
        const mode = btn.dataset.strategyMode as ControlMode;
        btn.addEventListener('click', () => {
          this.setControlMode(mode);
          this.callbacks.onSelectControlMode(mode);
        });
      });

    this.jamSummaryCardEl
      .querySelectorAll<HTMLButtonElement>('[data-strategy-form]')
      .forEach((btn) => {
        const id = btn.dataset.strategyForm as FormationId;
        btn.addEventListener('click', () => {
          this.setFormation(id);
          this.callbacks.onSelectFormation?.(id);
        });
      });

    const summaryCoachBtn = this.jamSummaryCardEl.querySelector('[data-strategy-coach="summary"]') as HTMLButtonElement | null;
    summaryCoachBtn?.addEventListener('click', () => {
      const nextCoach = this.callbacks.onToggleCoach();
      this.setCoachEnabled(nextCoach);
    });

    const nextBtn = this.jamSummaryCardEl.querySelector('[data-action="next-jam"]') as HTMLButtonElement;
    const resetBtn = this.jamSummaryCardEl.querySelector('[data-action="summary-reset"]') as HTMLButtonElement;
    const rewatchBtn = this.jamSummaryCardEl.querySelector('[data-action="rewatch-jam"]') as HTMLButtonElement | null;
    rewatchBtn?.addEventListener('click', () => this.callbacks.onRewatchJam?.());
    nextBtn.addEventListener('click', () => this.callbacks.onNextJam());
    resetBtn.addEventListener('click', () => {
      this.resetInternalStats();
      this.callbacks.onResetBout();
    });
  }

  showBoutOver(bout: BoutState, stats?: BoutOverStats, history?: JamSummary[]): void {
    this.titleOverlayEl.classList.add('hidden');
    this.hudLayerEl.classList.remove('hidden');
    this.preJamEl.classList.add('hidden');
    this.jamSummaryOverlayEl.classList.add('hidden');
    this.boutOverOverlayEl.classList.remove('hidden');
    this.replayBarEl.classList.add('hidden');
    this.quickDrawerEl.classList.add('hidden');

    const hist = history ?? this.jamHistory;
    const computed: BoutOverStats = stats ?? {
      totalJams: hist.length || bout.jamNumber,
      homeLeadJams: hist.filter((j) => j.leadTeam === 'home').length,
      awayLeadJams: hist.filter((j) => j.leadTeam === 'away').length,
      apexJumps: hist.reduce((sum, j) => sum + j.apexJumps, 0),
      bigHits: hist.reduce((sum, j) => sum + j.bigHits, 0),
      homePenalties: hist.reduce((sum, j) => sum + j.homePenalties, 0),
      awayPenalties: hist.reduce((sum, j) => sum + j.awayPenalties, 0),
    };

    const homeColor = this.roster?.home.palette.primary ?? '#e11d48';
    const awayColor = this.roster?.away.palette.primary ?? '#0284c7';
    const heading =
      bout.winner === 'home'
        ? `${bout.homeName} Win!`
        : bout.winner === 'away'
          ? `${bout.awayName} Win!`
          : 'Hard-Fought Tie Bout!';

    this.boutOverCardEl.innerHTML = `
      <div class="summary-header-badge">★ Final Whistle · Bout Complete</div>
      <h2 class="bout-winner-heading">${escapeHtml(heading)}</h2>
      <div class="summary-scores">
        <div class="summary-team">
          <span class="summary-team-name" style="color:${homeColor}">${escapeHtml(bout.homeShort)}</span>
          <span class="summary-team-total">${bout.homeScore}</span>
          <span class="summary-team-delta">Lead Jams: ${computed.homeLeadJams}</span>
        </div>
        <span class="summary-vs">FINAL</span>
        <div class="summary-team">
          <span class="summary-team-name" style="color:${awayColor}">${escapeHtml(bout.awayShort)}</span>
          <span class="summary-team-total">${bout.awayScore}</span>
          <span class="summary-team-delta">Lead Jams: ${computed.awayLeadJams}</span>
        </div>
      </div>
      <div class="summary-stats">
        <div class="summary-stat">
          <span class="summary-stat-label">Jams Played</span>
          <span class="summary-stat-val">${computed.totalJams}</span>
        </div>
        <div class="summary-stat">
          <span class="summary-stat-label">Apex Jumps</span>
          <span class="summary-stat-val">${computed.apexJumps}</span>
        </div>
        <div class="summary-stat">
          <span class="summary-stat-label">Big Hits</span>
          <span class="summary-stat-val">${computed.bigHits}</span>
        </div>
        <div class="summary-stat">
          <span class="summary-stat-label">Penalties</span>
          <span class="summary-stat-val">${computed.homePenalties} / ${computed.awayPenalties}</span>
        </div>
      </div>
      ${buildJamHistoryHtml(hist, bout.homeShort, bout.awayShort)}
      <div class="overlay-actions">
        <button type="button" class="primary-btn" data-action="new-bout">Start New Bout</button>
      </div>
    `;

    const newBtn = this.boutOverCardEl.querySelector('[data-action="new-bout"]') as HTMLButtonElement;
    newBtn.addEventListener('click', () => {
      this.resetInternalStats();
      this.callbacks.onResetBout();
    });
  }

  triggerHitFlash(): void {
    this.hitFlashTimer = 0.28;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.muteBtn.textContent = muted ? '🔇 Muted' : '🔊 Sound';
  }

  setCoachEnabled(enabled: boolean): void {
    this.coachEnabled = enabled;
    const label = enabled ? '📣 Jev Coach: ON' : '📣 Jev Coach: OFF';
    this.root
      .querySelectorAll<HTMLButtonElement>('[data-strategy-coach]')
      .forEach((btn) => {
        btn.textContent = label;
        btn.classList.toggle('active', enabled);
      });
    this.coachHudBtn.textContent = enabled ? '[T] Coach: ON' : '[T] Coach: OFF';
    this.coachHudBtn.classList.toggle('active', enabled);
    if (!enabled) {
      this.coachCalloutEl.classList.add('hidden');
      this.lastCoachSeq = -1;
    }
  }

  setControlMode(mode: ControlMode): void {
    this.currentControlMode = mode;
    this.root
      .querySelectorAll<HTMLButtonElement>('[data-strategy-mode]')
      .forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.strategyMode === mode);
      });
    this.root
      .querySelectorAll<HTMLElement>('[data-strategy-auto]')
      .forEach((badge) => {
        badge.classList.toggle('hidden', mode !== 'offense');
      });
    this.identityPromptLabelEl.textContent =
      mode === 'defense'
        ? '≡ Your Pivot (Defense) Derby Name & Jersey #'
        : '★ Your Jammer Derby Name & Jersey #';

    const isOffenseAuto = mode === 'offense';
    this.formationHintEl.textContent = isOffenseAuto ? 'JEV AUTO' : 'Keys 1–4';
    this.formationHintEl.classList.toggle('jev-auto-hint', isOffenseAuto);
    this.formationBtns.forEach((btn) => {
      btn.disabled = isOffenseAuto;
      btn.classList.toggle('jev-locked', isOffenseAuto);
    });

    if (mode === 'both') {
      this.jevHomeAutoRowEl.classList.add('hidden');
    } else {
      this.jevHomeAutoRowEl.classList.remove('hidden');
      this.jevHomeAutoRoleEl.textContent = mode === 'offense' ? 'Home Defense' : 'Home Jammer';
    }
  }

  setAssist(assist: AssistId | null): void {
    this.assistBtns.forEach((btn, id) => {
      btn.classList.toggle('active', id === assist);
    });
  }

  setFormation(formation: FormationId): void {
    this.currentFormation = formation;
    this.formationBtns.forEach((btn, id) => {
      btn.classList.toggle('active', id === formation);
    });
    this.root
      .querySelectorAll<HTMLButtonElement>('[data-strategy-form]')
      .forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.strategyForm === formation);
      });
  }

  pushToast(message: string, tone: ToastTone = 'info'): void {
    const item = document.createElement('div');
    item.className = `toast-item tone-${tone}`;
    item.textContent = message;
    this.toastStackEl.appendChild(item);

    while (this.toastStackEl.children.length > TOAST_MAX) {
      const oldest = this.toastStackEl.firstElementChild;
      if (oldest) oldest.remove();
    }

    const fadeTimer = window.setTimeout(() => {
      item.classList.add('fade-out');
      const removeTimer = window.setTimeout(() => {
        item.remove();
        this.toastTimers.delete(removeTimer);
      }, 300);
      this.toastTimers.add(removeTimer);
      this.toastTimers.delete(fadeTimer);
    }, TOAST_LIFETIME_MS);
    this.toastTimers.add(fadeTimer);
  }

  update(snapshot: HudSnapshot): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastPerfNow) / 1000);
    this.lastPerfNow = now;
    this.animTime += dt;
    if (this.hitFlashTimer > 0) this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);

    // Sync team palette CSS custom properties
    this.root.style.setProperty('--home-color', snapshot.homePalette.primary);
    this.root.style.setProperty('--away-color', snapshot.awayPalette.primary);
    if (snapshot.muted !== this.muted) {
      this.setMuted(snapshot.muted);
    }
    if (snapshot.coachEnabled !== this.coachEnabled) {
      this.setCoachEnabled(snapshot.coachEnabled);
    }
    if (snapshot.controlMode !== this.currentControlMode) {
      this.setControlMode(snapshot.controlMode);
    }

    // Flash screen edge when user penalty count increases or entering box
    const penaltiesCount = snapshot.user.penaltiesCount;
    if (penaltiesCount > this.lastPenaltiesCount || (snapshot.user.inPenaltyBox && !this.wasInBox)) {
      this.hitFlashTimer = Math.max(this.hitFlashTimer, 0.25);
    }
    this.lastPenaltiesCount = penaltiesCount;
    this.wasInBox = snapshot.user.inPenaltyBox;

    // Update pre-jam countdown smoothly
    if (snapshot.mode === 'pre_jam') {
      this.preJamEl.classList.remove('hidden');
      this.updatePreJamCountdown(
        snapshot.bout.preJamCountdown,
        snapshot.bout.jamNumber,
        snapshot.bout.period,
      );
    } else if (snapshot.mode === 'playing') {
      this.preJamEl.classList.add('hidden');
    }

    // Scoreboard
    const { rules, bout, user, cooldowns } = snapshot;
    this.sbHomeSwatchEl.style.background = snapshot.homePalette.primary;
    this.sbAwaySwatchEl.style.background = snapshot.awayPalette.primary;
    this.sbHomeShortEl.textContent = bout.homeShort;
    this.sbAwayShortEl.textContent = bout.awayShort;
    this.sbHomeScoreEl.textContent = String(rules.homeScore);
    this.sbAwayScoreEl.textContent = String(rules.awayScore);
    this.sbHomeJamPtsEl.textContent = `+${rules.homeJamScore}`;
    this.sbAwayJamPtsEl.textContent = `+${rules.awayJamScore}`;
    this.sbHomeTeamEl.classList.toggle('is-lead', rules.leadTeam === 'home');
    this.sbAwayTeamEl.classList.toggle('is-lead', rules.leadTeam === 'away');

    this.sbPeriodEl.textContent = `P${rules.period}`;
    this.sbJamNumEl.textContent = `JAM ${rules.jamNumber}`;
    this.sbJamClockEl.textContent = formatJamClock(rules.jamClock);
    this.sbJamClockEl.classList.toggle('urgent', rules.jamClock <= 15 && snapshot.mode === 'playing');
    this.sbBoutClockEl.textContent = `BOUT ${formatClock(rules.boutClock)}`;

    // Status pills
    const pills: string[] = [];
    const phase = snapshot.penaltyDefensePhase;
    const formationsOnly = phase !== null;
    const showHandoff = formationsOnly;
    const showJammerReturn = snapshot.mode === 'playing' && snapshot.jammerReturnNotice && !showHandoff;
    this.defenseHandoffEl.classList.toggle('hidden', !showHandoff);
    this.jammerReturnEl.classList.toggle('hidden', !showJammerReturn);
    this.hudLayerEl.classList.toggle('formations-only', formationsOnly);
    this.assistBtns.forEach((btn) => {
      btn.disabled = !snapshot.assistAvailable;
      btn.classList.toggle('jev-locked', !snapshot.assistAvailable);
    });
    this.setAssist(snapshot.activeAssist);
    if (snapshot.penaltyTakeoverActive) {
      const boxStatus = snapshot.boxedJammerSeated
        ? `${snapshot.boxedJammerTimeLeft.toFixed(1)}s${snapshot.boxedJammerTimeLeft <= 10 ? ' — STAND!' : ''}`
        : 'REPORTING';
      const label = formationsOnly ? 'DEFENSE · 1–4 ONLY' : 'DEFENDING';
      const status = phase === 'reporting' ? 'SKATING TO PENALTY BOX' : `JAMMER IN BOX (${boxStatus})`;
      pills.push(`<span class="status-pill defense-takeover">${label} — ${status}</span>`);
    }
    if (user.fouledOut) {
      pills.push('<span class="status-pill fouled-out">🚫 FOULED OUT</span>');
    } else if (user.inPenaltyBox && !formationsOnly) {
      if (!user.penaltySeated) {
        pills.push('<span class="status-pill penalty-box">⚠ REPORT TO PENALTY BOX</span>');
      } else {
        const standTag = user.penaltyTimeLeft <= 10 ? ' — STAND!' : '';
        pills.push(
          `<span class="status-pill penalty-box">⚠ PENALTY BOX — ${user.penaltyTimeLeft.toFixed(1)}s${standTag}</span>`,
        );
      }
    } else if (snapshot.mode === 'playing' && !formationsOnly) {
      if (user.directionWarning) {
        pills.push('<span class="status-pill direction-warning">⚠ WRONG DIRECTION!</span>');
      }
      if (user.outOfPlayWarning) {
        pills.push('<span class="status-pill oop-warning">⚠ OUT OF PLAY — RETURN!</span>');
      }
      if (!user.inBounds && !user.isAirborne) {
        pills.push('<span class="status-pill oob-warning">⚠ OUT OF BOUNDS — RE-ENTER BEHIND PACK</span>');
      }
      if (user.isLead) {
        pills.push('<span class="status-pill lead">★ LEAD JAMMER — PRESS C TO CALL OFF</span>');
      } else if (user.role === 'jammer' && !rules.initialTripDone[user.team]) {
        pills.push('<span class="status-pill initial">INITIAL PASS</span>');
      }
    }
    if (rules.powerJamTeam !== null) {
      const pjName = rules.powerJamTeam === 'home' ? bout.homeShort : bout.awayShort;
      pills.push(`<span class="status-pill power-jam">⚡ POWER JAM — ${escapeHtml(pjName)}</span>`);
    }
    if (!rules.packValid && snapshot.mode === 'playing') {
      pills.push('<span class="status-pill no-pack">NO PACK</span>');
    }
    if (rules.boutClock <= 0 && snapshot.mode === 'playing') {
      pills.push('<span class="status-pill final-jam">FINAL JAM</span>');
    }
    this.statusPillsEl.innerHTML = pills.join('');

    // Skater telemetry
    this.telNumberEl.textContent = `#${user.number}`;
    this.telNameEl.textContent = user.name;
    this.telRoleEl.textContent = user.isLead
      ? `★ LEAD ${user.role.toUpperCase()}`
      : `${roleIcon(user.role)} ${user.role.toUpperCase()}`;
    this.telRoleEl.classList.toggle('lead', user.isLead);

    const staminaPct = Math.round(Math.max(0, Math.min(1, user.stamina / Math.max(1, user.maxStamina))) * 100);
    this.telStaminaValEl.textContent = `${staminaPct}%`;
    this.telStaminaFillEl.style.width = `${staminaPct}%`;
    this.telStaminaFillEl.classList.toggle('low', staminaPct < 26);

    this.telSpeedEl.textContent = `${Math.round(snapshot.speedKph)} km/h`;
    this.telTripEl.textContent =
      user.role !== 'jammer'
        ? user.role === 'pivot'
          ? 'PIVOT'
          : 'PACK'
        : user.scoringTrip === 0
          ? 'INIT'
          : `T${user.scoringTrip}`;
    this.telFoulsEl.textContent = user.fouledOut ? 'FOULED OUT' : `${penaltiesCount}/${MAX_FOULS}`;
    this.telFoulsEl.classList.toggle('warn', !user.fouledOut && penaltiesCount >= 4 && penaltiesCount < 6);
    this.telFoulsEl.classList.toggle('danger', user.fouledOut || penaltiesCount >= 6);

    // Trick readiness chips
    this.updateCooldownChip('juke', cooldowns.juke, cooldowns.jukeMax);
    this.updateCooldownChip('block', cooldowns.block, cooldowns.blockMax);
    this.updateCooldownChip('spin', cooldowns.spin, cooldowns.spinMax);
    this.updateCooldownChip('jump', cooldowns.jump, cooldowns.jumpMax);

    const isPivot = user.role === 'pivot';
    const callOffChip = this.trickChips.calloff;
    callOffChip.el.classList.toggle('ready', !isPivot && cooldowns.callOffReady);
    callOffChip.el.classList.toggle('cooldown', isPivot || !cooldowns.callOffReady);
    callOffChip.el.classList.toggle('role-dimmed', isPivot);
    callOffChip.cd.style.transform = 'scaleX(0)';

    const starPassChip = this.trickChips.starpass;
    starPassChip.el.classList.toggle('ready', !isPivot && cooldowns.starPassReady);
    starPassChip.el.classList.toggle('cooldown', isPivot || !cooldowns.starPassReady);
    starPassChip.el.classList.toggle('role-dimmed', isPivot);
    starPassChip.cd.style.transform = 'scaleX(0)';

    // Active formation segmented indicator (sync all selectors)
    if (snapshot.controlMode === 'offense') {
      const unlockedForTakeover = snapshot.penaltyTakeoverActive;
      this.formationHintEl.textContent = unlockedForTakeover ? 'Your call · 1–4' : 'JEV AUTO';
      this.formationHintEl.classList.toggle('jev-auto-hint', !unlockedForTakeover);
      this.formationBtns.forEach((btn) => {
        btn.disabled = !unlockedForTakeover;
        btn.classList.toggle('jev-locked', !unlockedForTakeover);
      });
    }
    if (user.formation !== this.currentFormation) {
      this.setFormation(user.formation);
    } else {
      this.formationBtns.forEach((btn, id) => {
        btn.classList.toggle('active', user.formation === id);
      });
    }

    // Edge vignette
    this.vignetteEl.classList.toggle('hit-flash', this.hitFlashTimer > 0);
    this.vignetteEl.classList.toggle(
      'penalty-box',
      this.hitFlashTimer <= 0 && user.inPenaltyBox && snapshot.mode === 'playing',
    );
    this.vignetteEl.classList.toggle(
      'low-stamina',
      this.hitFlashTimer <= 0 && !user.inPenaltyBox && staminaPct < 22 && snapshot.mode === 'playing',
    );

    // Radar pack label & camera label
    this.radarPackTagEl.textContent = phase === 'reporting' || phase === 'seated' ? 'PENALTY BOX'
      : !rules.packValid ? 'NO PACK'
      : formationsOnly ? 'PACK VIEW' : snapshot.packAheadLabel || `${Math.abs(snapshot.packGapMeters).toFixed(0)}m`;
    this.radarCamChipEl.textContent = formationsOnly ? snapshot.cameraLabel : `${snapshot.cameraLabel} · R Recenter`;

    // Render WFTDA oval radar
    this.radar.update({
      blips: snapshot.radar,
      referees: snapshot.radarReferees,
      homePalette: snapshot.homePalette,
      awayPalette: snapshot.awayPalette,
      packFrontS: rules.packFrontS,
      packRearS: rules.packRearS,
      packValid: rules.packValid,
      homeShort: bout.homeShort,
      awayShort: bout.awayShort,
      time: this.animTime,
    });

    // Neon Jev AI status rows
    if (snapshot.jev) {
      this.updateJevRow(
        this.jevJammerRowEl,
        this.jevJammerDotEl,
        this.jevJammerLabelEl,
        this.jevJammerLatencyEl,
        snapshot.jev.jammer,
      );
      if (snapshot.jev.awayDefense) {
        this.updateJevRow(
          this.jevAwayDefRowEl,
          this.jevAwayDefDotEl,
          this.jevAwayDefLabelEl,
          this.jevAwayDefLatencyEl,
          snapshot.jev.awayDefense,
        );
      }
      this.updateJevRow(
        this.jevRefRowEl,
        this.jevRefDotEl,
        this.jevRefLabelEl,
        this.jevRefLatencyEl,
        snapshot.jev.referee,
      );
      if (snapshot.jev.coach) {
        this.updateJevRow(
          this.jevCoachRowEl,
          this.jevCoachDotEl,
          this.jevCoachLabelEl,
          this.jevCoachLatencyEl,
          snapshot.jev.coach,
        );
      }
      if (snapshot.controlMode !== 'both' && snapshot.jev.homeAuto) {
        this.jevHomeAutoRowEl.classList.remove('hidden');
        this.jevHomeAutoRoleEl.textContent =
          snapshot.controlMode === 'offense' ? 'Home Defense' : 'Home Jammer';
        if (snapshot.controlMode === 'offense' && snapshot.penaltyTakeoverActive) {
          this.jevHomeAutoDotEl.className = 'jev-dot live';
          this.jevHomeAutoLabelEl.className = 'jev-label';
          this.jevHomeAutoLabelEl.textContent = 'You · 1–4';
          this.jevHomeAutoLatencyEl.textContent = '';
          this.jevHomeAutoRowEl.title = 'You are temporarily controlling Home Defense while your Jammer serves a penalty';
        } else {
          this.updateJevRow(
            this.jevHomeAutoRowEl,
            this.jevHomeAutoDotEl,
            this.jevHomeAutoLabelEl,
            this.jevHomeAutoLatencyEl,
            snapshot.jev.homeAuto,
          );
        }
      } else {
        this.jevHomeAutoRowEl.classList.add('hidden');
      }
    }

    // Bench Coach Shoutout Banner
    this.updateCoachCallout(
      snapshot.coachEnabled,
      snapshot.mode,
      showHandoff || showJammerReturn ? null : snapshot.coachShoutout,
    );

    // Trick banner
    if (user.trickName && user.trickTimer > 0) {
      const comboText = user.comboCount > 1 ? ` ×${user.comboCount}` : '';
      this.trickBannerEl.textContent = `${user.trickName}${comboText}`;
      this.trickBannerEl.classList.remove('hidden');
    } else {
      this.trickBannerEl.classList.add('hidden');
    }

    // Contextual bottom-center Action Prompt Pill
    const activePrompt =
      snapshot.prompts.find((p) => p.active) ??
      (cooldowns.callOffReady
        ? { key: 'C', label: 'Call Off Jam (Lead)', tone: 'lead' as ToastTone, active: true }
        : cooldowns.starPassReady
          ? { key: 'F', label: 'Star Pass to Pivot', tone: 'trick' as ToastTone, active: true }
          : null);

    if (activePrompt && snapshot.mode === 'playing' && !showHandoff && !showJammerReturn) {
      const isTakeover = activePrompt.key === 'B';
      this.actionPromptEl.className = `action-prompt tone-${activePrompt.tone}${isTakeover ? ' clickable' : ''}`;
      if (isTakeover) {
        this.actionPromptEl.dataset.action = 'penalty-takeover';
      } else {
        delete this.actionPromptEl.dataset.action;
      }
      this.actionPromptKeyEl.textContent = activePrompt.key;
      this.actionPromptLabelEl.textContent = activePrompt.label;
    } else {
      delete this.actionPromptEl.dataset.action;
      this.actionPromptEl.classList.add('hidden');
    }

    // Keep track of saved bout info for resume label if user returns to title
    if (snapshot.mode === 'playing' || snapshot.mode === 'jam_summary') {
      this.hasSavedBout = true;
      this.savedJamNumber = snapshot.bout.jamNumber;
    }
    void this.lastPenaltyMarker;
    void this.lastUserName;
    void this.lastUserNumber;
    void this.hasSavedBout;
  }

  private updateCoachCallout(
    enabled: boolean,
    mode: HudSnapshot['mode'],
    shoutout: CoachShoutout | null,
  ): void {
    if (!enabled || mode !== 'playing' || !shoutout) {
      this.coachCalloutEl.classList.add('hidden');
      return;
    }

    this.coachCalloutEl.classList.remove('hidden');
    this.coachCalloutEl.classList.toggle('urgency-high', shoutout.urgency === 'high');
    this.coachCalloutEl.classList.toggle('urgency-normal', shoutout.urgency !== 'high');
    this.coachKeyEl.textContent = shoutout.keyHint;
    this.coachShoutEl.textContent = shoutout.shout;
    this.coachDetailEl.textContent = shoutout.detail;

    if (shoutout.seq !== this.lastCoachSeq) {
      this.lastCoachSeq = shoutout.seq;
      this.coachCalloutEl.classList.remove('pop');
      // Force reflow so rapid consecutive shoutouts replay the pop animation
      void this.coachCalloutEl.offsetWidth;
      this.coachCalloutEl.classList.add('pop');
    }
  }

  private updateJevRow(
    rowEl: HTMLDivElement,
    dotEl: HTMLSpanElement,
    labelEl: HTMLSpanElement,
    latencyEl: HTMLSpanElement,
    agent: JevAgentStatus,
  ): void {
    dotEl.className = `jev-dot ${agent.status}`;
    const isErr = agent.status === 'error';
    labelEl.className = isErr ? 'jev-label error' : 'jev-label';
    labelEl.textContent = isErr
      ? agent.label || agent.lastError || 'API Error'
      : agent.label || (agent.status === 'connecting' ? 'Querying…' : 'Standby');
    latencyEl.textContent =
      agent.latencyMs !== null && Number.isFinite(agent.latencyMs)
        ? `${Math.round(agent.latencyMs)}ms`
        : '';
    rowEl.title = isErr
      ? agent.lastError || agent.label || 'Neon Jev AI API error'
      : agent.label || '';
  }

  private updateCooldownChip(key: string, remaining: number, max: number): void {
    const chip = this.trickChips[key];
    if (!chip) return;
    const ratio = max > 0 ? Math.max(0, Math.min(1, remaining / max)) : 0;
    const ready = remaining <= 0.05;
    chip.el.classList.toggle('ready', ready);
    chip.el.classList.toggle('cooldown', !ready);
    chip.cd.style.transform = `scaleX(${ratio.toFixed(3)})`;
  }

  dispose(): void {
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns.length = 0;
    for (const id of this.toastTimers) {
      window.clearTimeout(id);
    }
    this.toastTimers.clear();
    this.root.innerHTML = '';
  }
}
