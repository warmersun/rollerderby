import type { PenaltyType } from '../types';

export const JEV_MODEL = 'jev-latest';
export const DEFAULT_JEV_ENDPOINT = '/api/typesafe/systemone';

type JevAuthTokenProvider = () => Promise<string | null>;

let jevAuthTokenProvider: JevAuthTokenProvider | null = null;

/**
 * Registers an optional async token provider used for authenticated proxy calls
 * when no explicit `opts.apiKey` is supplied. Keeps this module free of auth SDK imports.
 */
export function setJevAuthTokenProvider(fn: JevAuthTokenProvider | null): void {
  jevAuthTokenProvider = fn;
}

/**
 * Thresholds for mapping calibrated Jev judgments to concrete roller derby actions.
 * Kept alongside the questions and criteria so the entire policy is auditable in one place.
 */
export const JEV_THRESHOLDS = {
  // Away Jammer thresholds
  wallPressureHighScore: 1.75,
  wallPressureSprintMax: 2.3,
  callOffNoul: 0.72,
  // Referee thresholds
  penaltyCallNoul: 0.68,
  warningMinNoul: 0.42,
  packStretchScore: 0.85,
  noPackScore: 1.55,
} as const;

export type AwayLaneOption = 'inside_apex' | 'middle_seam' | 'outside_rail';
export type AwayManeuverOption = 'sprint_straight' | 'slice_juke' | 'mohawk_spin' | 'apex_jump';
export type FoulCategoryOption =
  | 'back_block'
  | 'cut_track'
  | 'oob_block'
  | 'multiplayer'
  | 'out_of_play'
  | 'direction'
  | 'failure_to_reform'
  | 'legal_play';
export type RefWatchFocusOption = 'home_jammer' | 'away_jammer' | 'pack_front' | 'pack_rear';

export const AWAY_LANE_OFFSETS_M: Record<AwayLaneOption, number> = {
  inside_apex: -1.35,
  middle_seam: 0,
  outside_rail: 1.35,
};

export interface NoulQuestionSpec {
  type: 'noul';
  instructions: string;
  criteria: {
    true: string;
    false: string;
  };
}

export interface ChoiceQuestionSpec<K extends string> {
  type: 'choice';
  instructions: string;
  criteria: Record<K, string>;
}

export interface ScoreQuestionSpec {
  type: 'score';
  instructions: string;
  criteria: readonly string[];
}

export interface NoulAnswer {
  type: 'noul';
  noul: number;
}

export interface ChoiceAnswer<K extends string = string> {
  type: 'choice';
  choice: K;
  confidence: number;
  probabilities: Record<string, number>;
}

export interface ScoreAnswer {
  type: 'score';
  score: number;
  confidence: number;
  legend: Record<string, string>;
  probabilities: Record<string, number>;
}

// ---------------------------------------------------------------------------
// 1. AWAY JAMMER BRAIN
// ---------------------------------------------------------------------------

export interface AwayJammerJevState {
  jam_situation: {
    jam_clock_sec: number;
    away_total_score: number;
    home_total_score: number;
    away_jam_points: number;
    home_jam_points: number;
    score_diff_away_minus_home: number;
    away_is_lead: boolean;
    home_jammer_in_box: boolean;
    initial_pass_done: boolean;
  };
  jammer_status: {
    track_s_m: number;
    lateral_m: number;
    in_turn: boolean;
    in_apex_zone: boolean;
    stamina_pct: number;
    speed_mps: number;
    juke_ready: boolean;
    spin_ready: boolean;
    jump_ready: boolean;
  };
  pack_ahead: {
    home_formation: 'wall' | 'tripod' | 'bridge' | 'sweep';
    blocked_ahead: boolean;
    nearest_blocker_distance_m: number | null;
    distance_to_pack_front_m: number;
    lane_clearances_m: {
      inside_apex: number;
      middle_seam: number;
      outside_rail: number;
    };
  };
}

export const AWAY_JAMMER_QUESTIONS = {
  best_lane: {
    type: 'choice',
    instructions:
      'Which lateral track lane in `pack_ahead.lane_clearances_m` gives the Away Jammer the cleanest path past the Home blockers right now?',
    criteria: {
      inside_apex:
        'The inside lane near the inner rope (`lane_clearances_m.inside_apex`) has the widest clearance, or the jammer is approaching a turn apex where hugging inside shortens the route.',
      middle_seam:
        'The center lane (`lane_clearances_m.middle_seam`) offers the widest gap between split blockers in `pack_ahead`.',
      outside_rail:
        'The outer lane (`lane_clearances_m.outside_rail`) offers the widest open space to sweep wide around an inside-anchored Home wall.',
    },
  } satisfies ChoiceQuestionSpec<AwayLaneOption>,

  wall_pressure: {
    type: 'score',
    instructions:
      'How tightly pressured is the Away Jammer by the Home blockers in `pack_ahead` right now?',
    criteria: [
      'Open track: no blocker is within 5 meters ahead (`nearest_blocker_distance_m` is null or large) and lanes are clear.',
      'Approaching pack: a blocker is visible 2.5 to 5 meters ahead, giving time to line up a lane before contact.',
      'Engaged at wall: `blocked_ahead` is true or a blocker is within 1.2 to 2.5 meters while at least one lane still has space over 0.9 meters.',
      'Trapped tight: `blocked_ahead` is true with a blocker closer than 1.2 meters and every lane clearance is narrow (under 0.9 meters).',
    ],
  } satisfies ScoreQuestionSpec,

  evasion_maneuver: {
    type: 'choice',
    instructions:
      'Which skating maneuver best helps the Away Jammer gain separation in `pack_ahead` and `jammer_status` right now?',
    criteria: {
      sprint_straight:
        'Open space ahead or a wide lane clearance exists so pure speed beats the pack without spending evasion cooldowns.',
      slice_juke:
        'A sharp lateral cut best slips past a tight blocker directly ahead (`juke_ready` is true and at least one adjacent lane has space).',
      mohawk_spin:
        'Heavy close-quarters contact is imminent (`spin_ready` is true and lane clearances are cramped), favoring a 360-degree spin roll-off.',
      apex_jump:
        'The jammer is in a turn inner apex zone (`in_apex_zone` is true, `jump_ready` is true, and `lateral_m` is near the inside line) where jumping clears the corner.',
    },
  } satisfies ChoiceQuestionSpec<AwayManeuverOption>,

  should_call_off: {
    type: 'noul',
    instructions:
      'Should the Away Lead Jammer tactically call off the jam immediately based on `jam_situation`?',
    criteria: {
      true: 'The Away Jammer holds Lead (`away_is_lead` is true), the Home Jammer is NOT in the penalty box (`home_jammer_in_box` is false), and calling off locks in a scoring edge (such as `away_jam_points >= 4`, leading in jam points late in the clock, or protecting a positive `score_diff_away_minus_home`).',
      false: 'The Away Jammer is not Lead, the Home Jammer is in the penalty box (a Power Jam where Away should keep scoring), or Away is trailing and still needs more points in this jam.',
    },
  } satisfies NoulQuestionSpec,
} as const;

export interface AwayJammerJevAnswers {
  best_lane: ChoiceAnswer<AwayLaneOption>;
  wall_pressure: ScoreAnswer;
  evasion_maneuver: ChoiceAnswer<AwayManeuverOption>;
  should_call_off: NoulAnswer;
}

export interface AwayJammerDecision {
  targetLane: AwayLaneOption;
  targetLateralM: number;
  maneuver: AwayManeuverOption;
  sprint: boolean;
  callOff: boolean;
  label: string;
}

export interface AwayJammerJevResult extends AwayJammerDecision {
  answers: AwayJammerJevAnswers;
  latencyMs: number;
  inputTokens: number;
  model: string;
}

const AWAY_LANE_KEYS = new Set<AwayLaneOption>(['inside_apex', 'middle_seam', 'outside_rail']);
const AWAY_MANEUVER_KEYS = new Set<AwayManeuverOption>([
  'sprint_straight',
  'slice_juke',
  'mohawk_spin',
  'apex_jump',
]);

const LANE_SHORT_LABELS: Record<AwayLaneOption, string> = {
  inside_apex: 'Inside Apex',
  middle_seam: 'Middle Seam',
  outside_rail: 'Outside Rail',
};

const MANEUVER_SHORT_LABELS: Record<AwayManeuverOption, string> = {
  sprint_straight: 'Sprint',
  slice_juke: 'Juke',
  mohawk_spin: 'Spin',
  apex_jump: 'Apex Jump',
};

/** Auditable deterministic policy converting Away Jammer Jev judgments into track execution. */
export function decideAwayJammerFromJev(
  state: AwayJammerJevState,
  answers: AwayJammerJevAnswers,
): AwayJammerDecision {
  const targetLane = answers.best_lane.choice;
  const targetLateralM = AWAY_LANE_OFFSETS_M[targetLane];
  const pressure = answers.wall_pressure.score;

  // Enforce mechanical cooldown/legality invariants in code.
  let maneuver: AwayManeuverOption = answers.evasion_maneuver.choice;
  if (maneuver === 'apex_jump' && (!state.jammer_status.in_apex_zone || !state.jammer_status.jump_ready)) {
    maneuver = state.jammer_status.juke_ready ? 'slice_juke' : 'sprint_straight';
  }
  if (maneuver === 'slice_juke' && !state.jammer_status.juke_ready) {
    maneuver = state.jammer_status.spin_ready ? 'mohawk_spin' : 'sprint_straight';
  }
  if (maneuver === 'mohawk_spin' && !state.jammer_status.spin_ready) {
    maneuver = state.jammer_status.juke_ready ? 'slice_juke' : 'sprint_straight';
  }

  // Only call off when legally Lead Jammer and NOT throwing away a Power Jam.
  const canCallOff =
    state.jam_situation.away_is_lead && !state.jam_situation.home_jammer_in_box;
  const callOff = canCallOff && answers.should_call_off.noul >= JEV_THRESHOLDS.callOffNoul;

  const sprint =
    state.jammer_status.stamina_pct > 20 &&
    (pressure <= JEV_THRESHOLDS.wallPressureSprintMax || !state.pack_ahead.blocked_ahead);

  const label = callOff
    ? 'Call Off Jam!'
    : `${LANE_SHORT_LABELS[targetLane]} · ${MANEUVER_SHORT_LABELS[maneuver]}`;

  return {
    targetLane,
    targetLateralM,
    maneuver,
    sprint,
    callOff,
    label,
  };
}

// ---------------------------------------------------------------------------
// 2. REFEREE BRAIN
// ---------------------------------------------------------------------------

export interface RefereeIncidentDetails {
  incident_type: 'contact' | 'infield_landing';
  actor_team: 'home' | 'away';
  actor_role: 'jammer' | 'pivot' | 'blocker';
  actor_in_bounds: boolean;
  actor_dist_outside_m: number;
  target_team: 'home' | 'away' | null;
  approach_dot_into_back: number;
  is_heavy_hit: boolean;
  had_apex_takeoff: boolean;
  skipped_opponents_infield: boolean;
  skaters_passed_while_oob?: number;
  direction_clockwise?: boolean;
  is_out_of_play?: boolean;
}

export interface RefereeJevState {
  review_kind: 'incident' | 'flow_check';
  incident: RefereeIncidentDetails | null;
  track_state: {
    pack_valid: boolean;
    pack_span_m: number;
    jam_clock_sec: number;
    home_jammer_in_box: boolean;
    away_jammer_in_box: boolean;
    home_jammer_dist_from_pack_m: number;
    away_jammer_dist_from_pack_m: number;
    home_blockers_in_box: number;
    away_blockers_in_box: number;
    lead_team: 'home' | 'away' | 'none';
  };
}

export const REFEREE_QUESTIONS = {
  is_penalty_foul: {
    type: 'noul',
    instructions:
      'If `review_kind` is `incident`, does `incident` describe an illegal WFTDA roller derby penalty foul that warrants sending the skater to the penalty box?',
    criteria: {
      true: 'A clear illegal action occurred: forceful contact straight into an opponent back (`approach_dot_into_back >= 0.78`), an illegal block while clearly out of bounds (`actor_in_bounds` false and `actor_dist_outside_m > 0.4`), blocking while skating clockwise (`direction_clockwise` true), blocking while out of play (`is_out_of_play` true), or cutting the track on EITHER the inside infield OR outside lane ahead of opponents without a legal apex jump (`skaters_passed_while_oob > 0` or `skipped_opponents_infield` true with `had_apex_takeoff` false).',
      false: 'No illegal foul occurred: `review_kind` is `flow_check`, contact was legal side/hip-to-hip/shoulder checking (`approach_dot_into_back < 0.65`, `actor_in_bounds` true, not clockwise, not out of play), or an infield jump was a legal apex jump (`had_apex_takeoff` true).',
    },
  } satisfies NoulQuestionSpec,

  foul_category: {
    type: 'choice',
    instructions:
      'Which WFTDA rule category best describes `incident` right now?',
    criteria: {
      back_block:
        'Contact initiated into the opponent back zone (`approach_dot_into_back >= 0.78`).',
      cut_track:
        'A skater stepped or skated out of bounds on EITHER the inside infield OR outside edge and passed opponents without a legal apex jump (`skaters_passed_while_oob > 0` or `skipped_opponents_infield` true with `had_apex_takeoff` false).',
      oob_block:
        'A skater initiated a block while clearly outside the track boundary (`actor_in_bounds` false and `actor_dist_outside_m > 0.4`).',
      multiplayer:
        'Blockers formed an impenetrable linked multiplayer wall preventing a jammer from passing between them.',
      out_of_play:
        'A skater blocked or stayed engaged while out of play beyond the 20 ft engagement zone (`is_out_of_play` true).',
      direction:
        'A skater initiated contact while moving clockwise against track direction (`direction_clockwise` true).',
      failure_to_reform:
        'Blocker failed to immediately reform the pack after a no-pack warning.',
      legal_play:
        'Routine legal gameplay, hip/shoulder check within legal target zones, legal apex jump, or a non-incident `flow_check`.',
    },
  } satisfies ChoiceQuestionSpec<FoulCategoryOption>,

  ref_watch_focus: {
    type: 'choice',
    instructions:
      'Based on `track_state` and `incident`, where should the track referee focus attention next?',
    criteria: {
      home_jammer:
        'The Home Jammer is active and contesting the pack or involved in an incident (not seated in the penalty box).',
      away_jammer:
        'The Away Jammer is active, close to scoring or breaking through the pack, or involved in an incident (not in the box).',
      pack_front:
        'Blocker density or jammer exit action at the front edge of the pack matters most right now.',
      pack_rear:
        'Pack cohesion is stretching at the back (`pack_span_m` wide) or returning skaters are re-entering behind the pack.',
    },
  } satisfies ChoiceQuestionSpec<RefWatchFocusOption>,

  pack_status_call: {
    type: 'score',
    instructions:
      'What is the cohesion status of the roller derby pack in `track_state`?',
    criteria: [
      'Tight legal pack: `pack_valid` is true and `pack_span_m` is compact (under roughly 6 meters).',
      'Stretching pack: `pack_valid` is true, but blockers are spread wide (`pack_span_m` roughly 6 meters or more) requiring a warning callout.',
      'No pack: `pack_valid` is false, so blockers are split too far apart and must reform immediately.',
    ],
  } satisfies ScoreQuestionSpec,
} as const;

export interface RefereeJevAnswers {
  is_penalty_foul: NoulAnswer;
  foul_category: ChoiceAnswer<FoulCategoryOption>;
  ref_watch_focus: ChoiceAnswer<RefWatchFocusOption>;
  pack_status_call: ScoreAnswer;
}

export interface RefereeDecision {
  penaltyCall: PenaltyType | null;
  isWarning: boolean;
  watchFocus: RefWatchFocusOption;
  packCallout: string | null;
  label: string;
}

export interface RefereeJevResult extends RefereeDecision {
  answers: RefereeJevAnswers;
  latencyMs: number;
  inputTokens: number;
  model: string;
}

const FOUL_CATEGORY_KEYS = new Set<FoulCategoryOption>([
  'back_block',
  'cut_track',
  'oob_block',
  'multiplayer',
  'out_of_play',
  'direction',
  'failure_to_reform',
  'legal_play',
]);
const REF_FOCUS_KEYS = new Set<RefWatchFocusOption>([
  'home_jammer',
  'away_jammer',
  'pack_front',
  'pack_rear',
]);

const FOCUS_LABELS: Record<RefWatchFocusOption, string> = {
  home_jammer: 'Watch Home Jammer',
  away_jammer: 'Watch Away Jammer',
  pack_front: 'Watch Pack Front',
  pack_rear: 'Watch Pack Rear',
};

const PENALTY_LABELS: Record<PenaltyType, string> = {
  back_block: 'Back Block!',
  cut_track: 'Cut Track!',
  oob_block: 'OOB Block!',
  multiplayer: 'Multiplayer!',
  out_of_play: 'Out of Play!',
  direction: 'Direction!',
  failure_to_reform: 'No Pack — Reform!',
};

// A review can downgrade a borderline play, but cannot invent a foul with no
// matching evidence. Pack formation and duration violations belong to the engine.
function observedFoul(incident: RefereeIncidentDetails): FoulCategoryOption {
  if (incident.incident_type === 'infield_landing') {
    const skipped = incident.skipped_opponents_infield || (incident.skaters_passed_while_oob ?? 0) > 0;
    return skipped && !incident.had_apex_takeoff ? 'cut_track' : 'legal_play';
  }
  if (incident.direction_clockwise) return 'direction';
  if (incident.is_out_of_play) return 'out_of_play';
  if (incident.approach_dot_into_back >= 0.78) return 'back_block';
  if (!incident.actor_in_bounds && incident.actor_dist_outside_m > 0.4) return 'oob_block';
  return 'legal_play';
}

/** Auditable deterministic officiating policy mapping Referee Jev judgments to calls. */
export function decideRefereeFromJev(
  state: RefereeJevState,
  answers: RefereeJevAnswers,
): RefereeDecision {
  const watchFocus = answers.ref_watch_focus.choice;
  const packScore = answers.pack_status_call.score;

  let packCallout: string | null = null;
  if (!state.track_state.pack_valid || packScore >= JEV_THRESHOLDS.noPackScore) {
    packCallout = 'NO PACK! REFORM!';
  } else if (packScore >= JEV_THRESHOLDS.packStretchScore) {
    packCallout = 'PACK STRETCHING!';
  }

  if (state.review_kind === 'incident' && state.incident) {
    const foulProb = answers.is_penalty_foul.noul;
    const category = answers.foul_category.choice;

    if (foulProb >= JEV_THRESHOLDS.penaltyCallNoul && category !== 'legal_play' &&
        category === observedFoul(state.incident)) {
      return {
        penaltyCall: category,
        isWarning: false,
        watchFocus,
        packCallout,
        label: PENALTY_LABELS[category],
      };
    }
    if (foulProb >= JEV_THRESHOLDS.warningMinNoul) {
      return {
        penaltyCall: null,
        isWarning: true,
        watchFocus,
        packCallout,
        label: 'Close Call — Warning',
      };
    }
    return {
      penaltyCall: null,
      isWarning: false,
      watchFocus,
      packCallout,
      label: 'Clean Play — On!',
    };
  }

  return {
    penaltyCall: null,
    isWarning: false,
    watchFocus,
    packCallout,
    label: packCallout ? (packCallout.startsWith('NO PACK') ? 'No Pack!' : 'Pack Stretching') : FOCUS_LABELS[watchFocus],
  };
}

// ---------------------------------------------------------------------------
// 3. STRICT RESPONSE VALIDATION & HTTP CLIENT
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function assertValidNoul(raw: unknown, key: string): NoulAnswer {
  if (!isRecord(raw) || raw.type !== 'noul' || !isFiniteNumber(raw.noul)) {
    throw new Error(`Malformed Jev answer for "${key}": expected noul.`);
  }
  return { type: 'noul', noul: raw.noul };
}

function assertValidScore(raw: unknown, key: string): ScoreAnswer {
  if (
    !isRecord(raw) ||
    raw.type !== 'score' ||
    !isFiniteNumber(raw.score) ||
    !isFiniteNumber(raw.confidence) ||
    !isRecord(raw.legend) ||
    !isRecord(raw.probabilities)
  ) {
    throw new Error(`Malformed Jev answer for "${key}": expected score.`);
  }
  return {
    type: 'score',
    score: raw.score,
    confidence: raw.confidence,
    legend: raw.legend as Record<string, string>,
    probabilities: raw.probabilities as Record<string, number>,
  };
}

function assertValidChoice<K extends string>(
  raw: unknown,
  key: string,
  allowed: ReadonlySet<K>,
): ChoiceAnswer<K> {
  if (
    !isRecord(raw) ||
    raw.type !== 'choice' ||
    typeof raw.choice !== 'string' ||
    !allowed.has(raw.choice as K) ||
    !isFiniteNumber(raw.confidence) ||
    !isRecord(raw.probabilities)
  ) {
    throw new Error(
      `Malformed Jev answer for "${key}": expected choice in [${Array.from(allowed).join(', ')}].`,
    );
  }
  return {
    type: 'choice',
    choice: raw.choice as K,
    confidence: raw.confidence,
    probabilities: raw.probabilities as Record<string, number>,
  };
}

async function postSystemOne(
  payload: unknown,
  opts?: { endpoint?: string; apiKey?: string; signal?: AbortSignal },
): Promise<{ model: string; answers: Record<string, unknown>; inputTokens: number; latencyMs: number }> {
  const endpoint = opts?.endpoint ?? DEFAULT_JEV_ENDPOINT;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const fetchInit: RequestInit = {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: opts?.signal,
  };

  if (opts?.apiKey) {
    headers.Authorization = `Bearer ${opts.apiKey}`;
  } else if (jevAuthTokenProvider) {
    fetchInit.credentials = 'include';
    const token = await jevAuthTokenProvider();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  const startedAt = performance.now();
  const response = await fetch(endpoint, fetchInit);
  const latencyMs = Math.round(performance.now() - startedAt);

  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 220);
    } catch {
      detail = '';
    }
    throw new Error(
      `Jev API ${response.status} ${response.statusText}${detail ? `: ${detail}` : ''}`,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    throw new Error(`Invalid Jev JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!isRecord(body) || typeof body.model !== 'string' || !isRecord(body.answers) || !isRecord(body.usage)) {
    throw new Error('Malformed Jev response envelope.');
  }
  if (!isFiniteNumber(body.usage.input_tokens)) {
    throw new Error('Malformed Jev response: missing numeric usage.input_tokens.');
  }

  return {
    model: body.model,
    answers: body.answers,
    inputTokens: body.usage.input_tokens,
    latencyMs,
  };
}

export async function queryAwayJammerJev(
  state: AwayJammerJevState,
  opts?: { endpoint?: string; apiKey?: string; signal?: AbortSignal },
): Promise<AwayJammerJevResult> {
  return queryJammerJev(state, opts);
}

/**
 * Generalized Jammer Jev brain used for BOTH Away Jammer and (in Play Defense mode)
 * the Jev-controlled Home Jammer.
 */
export async function queryJammerJev(
  state: AwayJammerJevState,
  opts?: { endpoint?: string; apiKey?: string; signal?: AbortSignal },
): Promise<AwayJammerJevResult> {
  const raw = await postSystemOne(
    { model: JEV_MODEL, state, questions: AWAY_JAMMER_QUESTIONS },
    opts,
  );
  const answers: AwayJammerJevAnswers = {
    best_lane: assertValidChoice(raw.answers.best_lane, 'best_lane', AWAY_LANE_KEYS),
    wall_pressure: assertValidScore(raw.answers.wall_pressure, 'wall_pressure'),
    evasion_maneuver: assertValidChoice(raw.answers.evasion_maneuver, 'evasion_maneuver', AWAY_MANEUVER_KEYS),
    should_call_off: assertValidNoul(raw.answers.should_call_off, 'should_call_off'),
  };
  const decision = decideJammerFromJev(state, answers);
  return {
    ...decision,
    answers,
    latencyMs: raw.latencyMs,
    inputTokens: raw.inputTokens,
    model: raw.model,
  };
}

export function decideJammerFromJev(
  state: AwayJammerJevState,
  answers: AwayJammerJevAnswers,
): AwayJammerDecision {
  return decideAwayJammerFromJev(state, answers);
}


export function fallbackRefereeDecision(state: RefereeJevState): RefereeJevResult {
  const { track_state: ts, incident } = state;
  const packScore = !ts.pack_valid ? 2 : ts.pack_span_m >= 6 ? 1 : 0;
  let watchFocus: RefWatchFocusOption = 'pack_front';
  if (incident) {
    watchFocus = incident.actor_team === 'away' ? 'away_jammer' : 'home_jammer';
  } else if (ts.lead_team === 'away' && !ts.away_jammer_in_box) {
    watchFocus = 'away_jammer';
  } else if (ts.lead_team === 'home' && !ts.home_jammer_in_box) {
    watchFocus = 'home_jammer';
  } else if (!ts.pack_valid || ts.pack_span_m >= 6) {
    watchFocus = 'pack_rear';
  }

  const foulCategory = state.review_kind === 'incident' && incident ? observedFoul(incident) : 'legal_play';
  const closeContact = incident?.incident_type === 'contact' && incident.approach_dot_into_back >= 0.6;
  const foulProb = foulCategory !== 'legal_play' ? 0.92 : closeContact ? 0.48 : 0.1;

  const answers: RefereeJevAnswers = {
    is_penalty_foul: { type: 'noul', noul: foulProb },
    foul_category: {
      type: 'choice',
      choice: foulCategory,
      confidence: 0.9,
      probabilities: { [foulCategory]: 0.9 },
    },
    ref_watch_focus: {
      type: 'choice',
      choice: watchFocus,
      confidence: 0.75,
      probabilities: { [watchFocus]: 0.75 },
    },
    pack_status_call: {
      type: 'score',
      score: packScore,
      confidence: 0.9,
      legend: {},
      probabilities: { [String(packScore)]: 0.9 },
    },
  };

  const decision = decideRefereeFromJev(state, answers);
  return {
    ...decision,
    answers,
    latencyMs: 0,
    inputTokens: 0,
    model: 'deterministic-fallback',
  };
}

export async function queryRefereeJev(
  state: RefereeJevState,
  opts?: { endpoint?: string; apiKey?: string; signal?: AbortSignal },
): Promise<RefereeJevResult> {
  const raw = await postSystemOne(
    { model: JEV_MODEL, state, questions: REFEREE_QUESTIONS },
    opts,
  );
  const answers: RefereeJevAnswers = {
    is_penalty_foul: assertValidNoul(raw.answers.is_penalty_foul, 'is_penalty_foul'),
    foul_category: assertValidChoice(raw.answers.foul_category, 'foul_category', FOUL_CATEGORY_KEYS),
    ref_watch_focus: assertValidChoice(raw.answers.ref_watch_focus, 'ref_watch_focus', REF_FOCUS_KEYS),
    pack_status_call: assertValidScore(raw.answers.pack_status_call, 'pack_status_call'),
  };
  const decision = decideRefereeFromJev(state, answers);
  return {
    ...decision,
    answers,
    latencyMs: raw.latencyMs,
    inputTokens: raw.inputTokens,
    model: raw.model,
  };
}

// ---------------------------------------------------------------------------
// 4. BENCH COACH BRAIN (toggleable live tactical shoutouts for the user!)
// ---------------------------------------------------------------------------

export type CoachTrickOption =
  | 'apex_jump'
  | 'slice_juke'
  | 'mohawk_spin'
  | 'hip_check'
  | 'star_pass'
  | 'sprint_open';

export type CoachFormationOption =
  | 'keep_current'
  | 'offense_sweep'
  | 'defensive_wall'
  | 'tripod_brace'
  | 'bridge_stretch';

export interface CoachJevState {
  jam_situation: {
    jam_clock_sec: number;
    home_total_score: number;
    away_total_score: number;
    home_jam_points: number;
    away_jam_points: number;
    score_diff_home_minus_away: number;
    home_is_lead: boolean;
    away_is_lead: boolean;
    away_jammer_in_box: boolean;
    initial_pass_done: boolean;
    home_formation: 'wall' | 'tripod' | 'bridge' | 'sweep';
    away_formation: 'wall' | 'tripod' | 'bridge' | 'sweep';
  };
  user_status: {
    role: 'jammer' | 'pivot' | 'blocker';
    user_role?: 'jammer' | 'pivot';
    control_mode?: 'both' | 'offense' | 'defense';
    track_s_m: number;
    lateral_m: number;
    in_turn: boolean;
    in_apex_zone: boolean;
    in_bounds: boolean;
    stamina_pct: number;
    speed_mps: number;
    juke_ready: boolean;
    spin_ready: boolean;
    jump_ready: boolean;
    hit_ready: boolean;
    star_pass_ready: boolean;
  };
  pack_ahead: {
    blocked_ahead: boolean;
    nearest_blocker_distance_m: number | null;
    distance_to_pack_front_m: number;
    lane_clearances_m: {
      inside_apex: number;
      middle_seam: number;
      outside_rail: number;
    };
  };
}

export const COACH_QUESTIONS = {
  should_call_off: {
    type: 'noul',
    instructions:
      'Should the Home Lead Jammer (the user) call off the jam right now based on `jam_situation`?',
    criteria: {
      true: 'The user holds Lead (`home_is_lead` is true), the Away Jammer is NOT in the penalty box (`away_jammer_in_box` is false), and calling off locks in a scoring edge (such as `home_jam_points >= 4`, leading in jam points while protecting a positive `score_diff_home_minus_away`, or late in the jam clock while ahead).',
      false: 'The user is not Lead, the Away Jammer is in the penalty box (a Power Jam where Home should keep scoring freely), or Home is trailing and needs more points before calling off.',
    },
  } satisfies NoulQuestionSpec,

  best_trick: {
    type: 'choice',
    instructions:
      'Which single immediate skating move in `user_status` and `pack_ahead` should the bench coach shout for the user to press right now?',
    criteria: {
      apex_jump:
        'The user is in a turn inner apex zone (`in_apex_zone` is true, `jump_ready` is true, and `lateral_m` is near the inside lane) where leaping cuts cleanly across the corner.',
      slice_juke:
        'A sharp lateral cut (`juke_ready` is true) best dodges a close blocker ahead (`blocked_ahead` is true or `nearest_blocker_distance_m` under 2.4m) toward an open adjacent lane.',
      mohawk_spin:
        'Tight close-quarters contact (`spin_ready` is true) where rolling off with a 360-degree spin slips cleanly through cramped blocker clearances.',
      hip_check:
        'An opposing blocker is right within hitting reach (`hit_ready` is true and `nearest_blocker_distance_m` under 2.2m) with space to knock them aside legally.',
      star_pass:
        'The user is eligible to pass the star (`star_pass_ready` is true, not Lead) while stamina is low or heavily bottled up in the pack.',
      sprint_open:
        'Clear lane space exists ahead or cooldowns are spent, so accelerating straight through with Shift wins the fastest distance.',
    },
  } satisfies ChoiceQuestionSpec<CoachTrickOption>,

  recommended_lane: {
    type: 'choice',
    instructions:
      'Which track lane in `pack_ahead.lane_clearances_m` should the coach tell the user to attack right now?',
    criteria: {
      inside_apex:
        'Inside lane near the inner rope (`lane_clearances_m.inside_apex`) has the cleanest opening or shortest corner line.',
      middle_seam:
        'Center lane (`lane_clearances_m.middle_seam`) offers the widest gap through the opposing wall.',
      outside_rail:
        'Outside lane (`lane_clearances_m.outside_rail`) offers the cleanest sweep around an inside-loaded wall.',
    },
  } satisfies ChoiceQuestionSpec<AwayLaneOption>,

  call_formation_change: {
    type: 'choice',
    instructions:
      'Which Home teammate blocker formation should the coach recommend based on `jam_situation` and `pack_ahead`?',
    criteria: {
      keep_current:
        'The current `home_formation` fits the situation well and no formation switch is urgently needed.',
      offense_sweep:
        'Home needs offense (`blocked_ahead` is true or Home is trailing / racing for Lead) and should switch to `sweep` (key 4) to clear seams ahead of the user.',
      defensive_wall:
        'Home has Lead or a comfortable lead and should hold the Away Jammer tight with `wall` (key 1).',
      tripod_brace:
        'A balanced 3-blocker triangle plus 1 floating helper (`tripod`, key 2) gives the best mix of holding Away and helping Home.',
      bridge_stretch:
        'Splitting front and rear (`bridge`, key 3) best stretches the engagement zone while the Away Jammer is trapped behind the pack.',
    },
  } satisfies ChoiceQuestionSpec<CoachFormationOption>,
} as const;

export interface CoachJevAnswers {
  should_call_off: NoulAnswer;
  best_trick: ChoiceAnswer<CoachTrickOption>;
  recommended_lane: ChoiceAnswer<AwayLaneOption>;
  call_formation_change: ChoiceAnswer<CoachFormationOption>;
}

export interface CoachDecision {
  keyHint: string;
  shout: string;
  detail: string;
  speech: string;
  urgency: 'high' | 'normal';
  label: string;
}

export interface CoachJevResult extends CoachDecision {
  answers: CoachJevAnswers;
  latencyMs: number;
  inputTokens: number;
  model: string;
}

const COACH_TRICK_KEYS = new Set<CoachTrickOption>([
  'apex_jump',
  'slice_juke',
  'mohawk_spin',
  'hip_check',
  'star_pass',
  'sprint_open',
]);

const COACH_FORMATION_KEYS = new Set<CoachFormationOption>([
  'keep_current',
  'offense_sweep',
  'defensive_wall',
  'tripod_brace',
  'bridge_stretch',
]);

const COACH_LANE_PHRASES: Record<AwayLaneOption, string> = {
  inside_apex: 'INSIDE',
  middle_seam: 'MIDDLE',
  outside_rail: 'OUTSIDE',
};

const COACH_LANE_TIPS: Record<AwayLaneOption, string> = {
  inside_apex: 'Dive inside toward the apex!',
  middle_seam: 'Thread the middle seam!',
  outside_rail: 'Sweep wide on the outside rail!',
};

/** Auditable truth table mapping Coach Jev judgments to crisp bench shoutouts. */
export function decideCoachFromJev(
  state: CoachJevState,
  answers: CoachJevAnswers,
): CoachDecision {
  const lane = answers.recommended_lane.choice;
  const laneWord = COACH_LANE_PHRASES[lane];
  const laneTip = COACH_LANE_TIPS[lane];
  const controlMode = state.user_status.control_mode ?? 'both';
  const isDefenseUser = controlMode === 'defense' || state.user_status.role === 'pivot';
  const allowFormationCalls = controlMode !== 'offense';

  // Defense-mode Pivot coaching: focus on walls, hip checks, and offensive sweeps for the Jev Home Jammer!
  if (isDefenseUser) {
    const fChoice = answers.call_formation_change.choice;
    const current = state.jam_situation.home_formation;
    if (fChoice === 'offense_sweep' && current !== 'sweep') {
      return {
        keyHint: '4',
        shout: 'CALL SWEEP!',
        detail: 'Open a seam for your Home Jammer!',
        speech: 'Call sweep! Press 4!',
        urgency: 'high',
        label: '4 · Sweep',
      };
    }
    if (answers.best_trick.choice === 'hip_check' && state.user_status.hit_ready) {
      return {
        keyHint: 'E',
        shout: 'HIP CHECK AWAY JAMMER!',
        detail: 'Hit legal side/hip zone — hold the pack!',
        speech: 'Hip check the away jammer!',
        urgency: 'high',
        label: 'E · Check Away!',
      };
    }
    if (fChoice === 'defensive_wall' && current !== 'wall') {
      return {
        keyHint: '1',
        shout: 'WALL UP!',
        detail: 'Tight 4-blocker brace — shut down the lane!',
        speech: 'Wall up! Press 1!',
        urgency: 'high',
        label: '1 · Wall Up!',
      };
    }
    if (fChoice === 'tripod_brace' && current !== 'tripod') {
      return {
        keyHint: '2',
        shout: 'SET TRIPOD!',
        detail: 'Triangle brace + floating offense!',
        speech: 'Set tripod! Press 2!',
        urgency: 'normal',
        label: '2 · Tripod',
      };
    }
    if (fChoice === 'bridge_stretch' && current !== 'bridge') {
      return {
        keyHint: '3',
        shout: 'BRIDGE THE PACK!',
        detail: 'Stretch engagement zone behind Away!',
        speech: 'Bridge the pack! Press 3!',
        urgency: 'normal',
        label: '3 · Bridge',
      };
    }
    return {
      keyHint: '1',
      shout: 'WALL UP — HOLD LINE!',
      detail: `Track Away Jammer · seal ${laneWord}!`,
      speech: 'Hold the line!',
      urgency: 'normal',
      label: '1 · Hold Line',
    };
  }

  // 1. Highest priority: Lead Jammer call-off!
  const canCallOff =
    state.jam_situation.home_is_lead && !state.jam_situation.away_jammer_in_box;
  if (canCallOff && answers.should_call_off.noul >= 0.7) {
    return {
      keyHint: 'C',
      shout: 'CALL OFF THE JAM NOW!',
      detail: 'Tap hips to lock in your lead points!',
      speech: 'Call it off now! Hit C!',
      urgency: 'high',
      label: 'C · Call Off!',
    };
  }

  // 2. High-urgency Star Pass opportunity when eligible
  if (answers.best_trick.choice === 'star_pass' && state.user_status.star_pass_ready) {
    return {
      keyHint: 'F',
      shout: 'PASS THE STAR!',
      detail: 'Hand off to your Pivot and reset!',
      speech: 'Pass the star! Press F!',
      urgency: 'high',
      label: 'F · Star Pass',
    };
  }

  // 3. Apex Jump window!
  if (
    answers.best_trick.choice === 'apex_jump' &&
    state.user_status.in_apex_zone &&
    state.user_status.jump_ready
  ) {
    return {
      keyHint: 'SPACE',
      shout: 'JUMP THE APEX!',
      detail: 'Launch clean across the inner corner!',
      speech: 'Jump the apex!',
      urgency: 'high',
      label: 'SPACE · Apex Jump',
    };
  }

  // 4. Formation switch when stuck (skip in Offense mode where Jev drives Defense!)
  const fChoice = answers.call_formation_change.choice;
  const current = state.jam_situation.home_formation;
  if (
    allowFormationCalls &&
    fChoice === 'offense_sweep' &&
    current !== 'sweep' &&
    state.pack_ahead.blocked_ahead
  ) {
    return {
      keyHint: '4',
      shout: 'CALL FOR OFFENSE!',
      detail: `Switch blockers to Sweep · attack ${laneWord}!`,
      speech: 'Call offense sweep! Press 4!',
      urgency: 'high',
      label: '4 · Sweep',
    };
  }

  // 5. Immediate evasion / check / lane maneuver
  let trick = answers.best_trick.choice;
  if (trick === 'slice_juke' && !state.user_status.juke_ready) {
    trick = state.user_status.spin_ready ? 'mohawk_spin' : 'sprint_open';
  }
  if (trick === 'mohawk_spin' && !state.user_status.spin_ready) {
    trick = state.user_status.juke_ready ? 'slice_juke' : 'sprint_open';
  }
  if (trick === 'hip_check' && !state.user_status.hit_ready) {
    trick = 'sprint_open';
  }

  switch (trick) {
    case 'slice_juke':
      return {
        keyHint: 'V',
        shout: `JUKE ${laneWord}!`,
        detail: laneTip,
        speech: `Juke ${laneWord.toLowerCase()}! Press V!`,
        urgency: 'high',
        label: `V · Juke ${laneWord}`,
      };
    case 'mohawk_spin':
      return {
        keyHint: 'Q',
        shout: `SPIN ${laneWord}!`,
        detail: 'Roll off contact — keep your speed!',
        speech: `Spin ${laneWord.toLowerCase()}! Press Q!`,
        urgency: 'high',
        label: `Q · Spin ${laneWord}`,
      };
    case 'hip_check':
      return {
        keyHint: 'E',
        shout: 'HIP CHECK — CLEAR THE GAP!',
        detail: 'Hit legal side/hip zone, not the back!',
        speech: 'Hip check now! Press E!',
        urgency: 'normal',
        label: 'E · Hip Check',
      };
    default: {
      if (allowFormationCalls && fChoice === 'defensive_wall' && current !== 'wall') {
        return {
          keyHint: '1',
          shout: 'HOLD THE WALL!',
          detail: `Lock down Away · sprint ${laneWord}!`,
          speech: 'Hold the wall! Press 1!',
          urgency: 'normal',
          label: '1 · Wall',
        };
      }
      if (allowFormationCalls && fChoice === 'tripod_brace' && current !== 'tripod') {
        return {
          keyHint: '2',
          shout: 'SET TRIPOD!',
          detail: `Triangle brace + offense · go ${laneWord}!`,
          speech: 'Set tripod! Press 2!',
          urgency: 'normal',
          label: '2 · Tripod',
        };
      }
      if (allowFormationCalls && fChoice === 'bridge_stretch' && current !== 'bridge') {
        return {
          keyHint: '3',
          shout: 'BRIDGE THE PACK!',
          detail: `Stretch engagement zone · go ${laneWord}!`,
          speech: 'Bridge the pack! Press 3!',
          urgency: 'normal',
          label: '3 · Bridge',
        };
      }
      return {
        keyHint: 'SHIFT',
        shout: `SPRINT ${laneWord}!`,
        detail: laneTip,
        speech: `Sprint ${laneWord.toLowerCase()}!`,
        urgency: 'normal',
        label: `SHIFT · ${laneWord}`,
      };
    }
  }
}

export async function queryCoachJev(
  state: CoachJevState,
  opts?: { endpoint?: string; apiKey?: string; signal?: AbortSignal },
): Promise<CoachJevResult> {
  const raw = await postSystemOne(
    { model: JEV_MODEL, state, questions: COACH_QUESTIONS },
    opts,
  );
  const answers: CoachJevAnswers = {
    should_call_off: assertValidNoul(raw.answers.should_call_off, 'should_call_off'),
    best_trick: assertValidChoice(raw.answers.best_trick, 'best_trick', COACH_TRICK_KEYS),
    recommended_lane: assertValidChoice(raw.answers.recommended_lane, 'recommended_lane', AWAY_LANE_KEYS),
    call_formation_change: assertValidChoice(
      raw.answers.call_formation_change,
      'call_formation_change',
      COACH_FORMATION_KEYS,
    ),
  };
  const decision = decideCoachFromJev(state, answers);
  return {
    ...decision,
    answers,
    latencyMs: raw.latencyMs,
    inputTokens: raw.inputTokens,
    model: raw.model,
  };
}

// ---------------------------------------------------------------------------
// 5. HOME DEFENSE BRAIN (drives Home blockers in Play Offense mode!)
// ---------------------------------------------------------------------------

export type HomeDefenseFormationOption = 'wall' | 'tripod' | 'bridge' | 'sweep';

export interface HomeDefenseJevState {
  jam_situation: {
    jam_clock_sec: number;
    home_is_lead: boolean;
    away_is_lead: boolean;
    score_diff_home_minus_away: number;
    home_jammer_in_box: boolean;
    away_jammer_in_box: boolean;
    current_home_formation: HomeDefenseFormationOption;
  };
  away_jammer_threat: {
    in_pack: boolean;
    distance_behind_pack_m: number;
    speed_mps: number;
    lane: 'inside_apex' | 'middle_seam' | 'outside_rail';
  };
  home_jammer_status: {
    in_pack: boolean;
    blocked_ahead: boolean;
    distance_behind_pack_m: number;
    stamina_pct: number;
  };
}

export const HOME_DEFENSE_QUESTIONS = {
  away_jammer_threat_level: {
    type: 'score',
    instructions:
      'How urgent is the scoring or Lead threat from the Away Jammer in `away_jammer_threat` and `jam_situation`?',
    criteria: [
      'Low threat: `away_jammer_in_box` is true, or the Away Jammer is far behind the pack (`distance_behind_pack_m > 8`).',
      'Approaching: the Away Jammer is closing in (`distance_behind_pack_m` between 3 and 8 meters) at moderate speed.',
      'Pushing into wall: the Away Jammer is right inside the pack (`in_pack` is true or `distance_behind_pack_m < 3`) actively contesting Home blockers.',
      'Breaking free: the Away Jammer is sprinting past the pack or holds Lead (`away_is_lead` is true) threatening immediate points.',
    ],
  } satisfies ScoreQuestionSpec,

  home_jammer_needs_sweep: {
    type: 'noul',
    instructions:
      'Does the Home Jammer in `home_jammer_status` need her teammate blockers to switch to offensive Sweep right now to open seams?',
    criteria: {
      true: 'The Home Jammer is NOT in the penalty box (`home_jammer_in_box` is false) and is actively blocked or stuck inside the pack (`blocked_ahead` is true or `in_pack` is true), especially during a Power Jam (`away_jammer_in_box` is true) or while trailing.',
      false: 'The Home Jammer is clear of the pack, in the penalty box, or the Away Jammer poses an immediate threat that demands defensive containment instead of offense.',
    },
  } satisfies NoulQuestionSpec,

  best_home_formation: {
    type: 'choice',
    instructions:
      'Which WFTDA blocker formation should the Home Defense use right now based on `jam_situation`, `away_jammer_threat`, and `home_jammer_status`?',
    criteria: {
      wall:
        'A tight 4-blocker horizontal brace to absorb heavy Away Jammer pressure when `away_jammer_threat` is close or pushing hard.',
      tripod:
        'A balanced 3-blocker triangle plus 1 floating offense blocker when both jammers are contesting the pack.',
      bridge:
        'Split front/rear bridge to stretch the engagement zone and slow an approaching Away Jammer without losing pack legality.',
      sweep:
        'Active offensive blockers pushing ahead to open seams for the Home Jammer (best when `away_jammer_in_box` is true or Home Jammer is stuck and Away is far away).',
    },
  } satisfies ChoiceQuestionSpec<HomeDefenseFormationOption>,
} as const;

export interface HomeDefenseJevAnswers {
  away_jammer_threat_level: ScoreAnswer;
  home_jammer_needs_sweep: NoulAnswer;
  best_home_formation: ChoiceAnswer<HomeDefenseFormationOption>;
}

export interface HomeDefenseDecision {
  formation: HomeDefenseFormationOption;
  label: string;
}

export interface HomeDefenseJevResult extends HomeDefenseDecision {
  answers: HomeDefenseJevAnswers;
  latencyMs: number;
  inputTokens: number;
  model: string;
}

const HOME_DEFENSE_FORM_KEYS = new Set<HomeDefenseFormationOption>([
  'wall',
  'tripod',
  'bridge',
  'sweep',
]);

const HOME_DEFENSE_LABELS: Record<HomeDefenseFormationOption, string> = {
  wall: 'Wall Brace',
  tripod: 'Tripod + Off',
  bridge: 'Bridge Stretch',
  sweep: 'Offense Sweep',
};

/** Auditable deterministic policy converting Home Defense Jev judgments into a formation. */
export function decideHomeDefenseFromJev(
  state: HomeDefenseJevState,
  answers: HomeDefenseJevAnswers,
): HomeDefenseDecision {
  const threat = answers.away_jammer_threat_level.score;
  const needSweep = answers.home_jammer_needs_sweep.noul;

  let formation: HomeDefenseFormationOption;
  if (state.jam_situation.away_jammer_in_box && !state.jam_situation.home_jammer_in_box && needSweep >= 0.6) {
    formation = 'sweep';
  } else if (threat >= 2.15) {
    formation = 'wall';
  } else if (needSweep >= 0.72 && threat < 1.8 && !state.jam_situation.home_jammer_in_box) {
    formation = 'sweep';
  } else {
    formation = answers.best_home_formation.choice;
  }

  return {
    formation,
    label: HOME_DEFENSE_LABELS[formation],
  };
}

export async function queryDefenseJev(
  state: HomeDefenseJevState,
  opts?: { endpoint?: string; apiKey?: string; signal?: AbortSignal },
): Promise<HomeDefenseJevResult> {
  const raw = await postSystemOne(
    { model: JEV_MODEL, state, questions: HOME_DEFENSE_QUESTIONS },
    opts,
  );
  const answers: HomeDefenseJevAnswers = {
    away_jammer_threat_level: assertValidScore(raw.answers.away_jammer_threat_level, 'away_jammer_threat_level'),
    home_jammer_needs_sweep: assertValidNoul(raw.answers.home_jammer_needs_sweep, 'home_jammer_needs_sweep'),
    best_home_formation: assertValidChoice(
      raw.answers.best_home_formation,
      'best_home_formation',
      HOME_DEFENSE_FORM_KEYS,
    ),
  };
  const decision = decideHomeDefenseFromJev(state, answers);
  return {
    ...decision,
    answers,
    latencyMs: raw.latencyMs,
    inputTokens: raw.inputTokens,
    model: raw.model,
  };
}

export async function queryHomeDefenseJev(
  state: HomeDefenseJevState,
  opts?: { endpoint?: string; apiKey?: string; signal?: AbortSignal },
): Promise<HomeDefenseJevResult> {
  return queryDefenseJev(state, opts);
}

/**
 * Defense Jev brain for Away blockers (same 3-question schema, called with state
 * framed from Away's perspective: opposing threat = Home Jammer, own jammer = Away Jammer).
 */
export async function queryAwayDefenseJev(
  state: HomeDefenseJevState,
  opts?: { endpoint?: string; apiKey?: string; signal?: AbortSignal },
): Promise<HomeDefenseJevResult> {
  return queryDefenseJev(state, opts);
}
