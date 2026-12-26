// Run with node --test tests/gameplay.test.mjs. No renderer or Jev connection required.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Vector3 } from 'three';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
const load = (path) => server.ssrLoadModule(`/src/${path}.ts`);
const { PlayerController, resolveSkaterCollisions } = await load('entities/playerController');
const { SkaterAiController } = await load('ai/skaterAi');
const { decideRefereeFromJev, fallbackRefereeDecision, JEV_MODEL, queryAwayJammerJev } = await load('ai/jevBrains');
const { DerbyEngine } = await load('rules/derbyEngine');
const { generateBoutRoster } = await load('data/derbyNames');
const { signedTrackDelta, TRACK_LENGTH, trackToWorld } = await load('track/geometry');
const { JamReplayRecorder } = await load('replay/jamReplay');
const { renderRosterFooterHtml } = await load('ui/hud');
await server.close();

const noop = () => {};
const effects = { play: noop, emitBurst: noop, emitImpactSparks: noop, emitSkateDust: noop };

function lineup() {
  const roster = generateBoutRoster('Test', '13', 42);
  const skaters = [...roster.home.skaters, ...roster.away.skaters].map((identity) => ({
    id: identity.id, identity, team: identity.team, canonicalRole: identity.role,
    rig: { group: new Group(), setHelmetCover: noop, recoil: noop, setLeadGlow: noop,
      updateAnimation: noop, setWheelSpeed: noop },
    position: new Vector3(), velocity: new Vector3(), maxStamina: 100,
    aiCooldown: 0.5, aiLateralBias: 0, whipBoostTimer: 0, penaltiesCount: 0,
    cooldowns: { juke: 0, spin: 0, jump: 0, block: 0 },
    initialPassedIds: new Set(), passedIdsThisPass: new Set(), oobAheadIds: new Set(),
  }));
  const engine = new DerbyEngine();
  engine.beginPreJam(skaters);
  engine.startJamNow();
  return { engine, skaters };
}

test('pivot stays with a rolling pack through turns, sprints and formation changes', (t) => {
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.window; });
  t.mock.method(Math, 'random', () => 0.5);
  const { engine, skaters } = lineup();
  const player = new PlayerController(effects, effects);
  const ai = new SkaterAiController(effects, effects);
  // Disable remote polling only; run the local strategies and collisions.
  for (const poll of ['pollAwayDefenseJev', 'pollAwayJammerJev', 'pollRefereeFlowJev', 'pollHomeJammerJev']) {
    t.mock.method(ai, poll, noop);
  }
  for (const sk of skaters) sk.identity.isUser = sk.team === 'home' && sk.identity.role === 'pivot';
  const pivot = skaters.find((sk) => sk.identity.isUser);
  const dt = 1 / 40;
  for (let frame = 0; frame < 2400; frame++) {
    const formation = ['wall', 'tripod', 'bridge', 'sweep'][Math.floor(frame / 600)];
    player.setVirtualMove(true, false, false, false, frame % 400 < 100);
    player.update(dt, pivot, skaters, 0, true, false, engine.packValid ? engine.packS : undefined);
    const result = ai.update(dt, skaters, [], formation, engine.packS, engine.packFrontS,
      engine.packRearS, engine.packValid, true, engine.jamClock, engine.awayJamScore,
      engine.homeJamScore, engine.awayScore, engine.homeScore, engine.leadTeam,
      engine.initialTripDone.away, engine.initialTripDone.home, false, 'defense');
    for (const sk of result.aiLandings) engine.evaluateUserLandingForReview(sk, skaters);
    resolveSkaterCollisions(skaters, undefined, (sk, _, kind) => engine.issuePenalty(sk, skaters, kind));
    engine.step(dt, skaters);
    assert.equal(pivot.inBox, false);
    if (engine.packValid) assert.ok(Math.abs(signedTrackDelta(engine.packS, pivot.coords.s)) < 6);
  }
  assert.ok(engine.packUnwrappedS > 2 * TRACK_LENGTH);
  assert.ok(engine.homeJamPenalties + engine.awayJamPenalties < 3);
  player.dispose();
  ai.dispose();
});

test('a fast bump sends shoulders apart without applying a stun or retriggering at rest', (t) => {
  const { skaters } = lineup();
  const a = skaters.find((sk) => sk.team === 'home');
  const b = skaters.find((sk) => sk.team === 'away');
  const left = t.mock.method(a.rig, 'recoil');
  const right = t.mock.method(b.rig, 'recoil');
  b.position.copy(a.position);
  b.position.x += 0.7;
  a.velocity.set(3, 0, 0);
  b.velocity.set(-3, 0, 0);
  resolveSkaterCollisions([a, b]);
  assert.equal(left.mock.calls[0].arguments[0], -1);
  assert.equal(right.mock.calls[0].arguments[0], 1);
  for (const sk of [a, b]) {
    assert.equal(sk.rig.recoil.mock.calls[0].arguments[2], 'bump');
    assert.equal(sk.hitRecoveryTimer, 0);
    assert.equal(sk.stumbleTimer, 0);
    sk.velocity.set(0, 0, 0);
  }
  resolveSkaterCollisions([a, b]);
  assert.equal(left.mock.callCount(), 1);
  assert.equal(right.mock.callCount(), 1);
});

test('a delayed call cannot reset a box timer or stack penalties on a queued blocker', () => {
  const { engine, skaters } = lineup();
  const [first, second, waiting] = skaters.filter((sk) => sk.team === 'home' && sk.identity.role !== 'jammer');
  for (const sk of [first, second, waiting]) engine.issuePenalty(sk, skaters, 'back_block');
  first.pose = 'box';
  engine.step(0.05, skaters);
  const remaining = first.boxTimer;
  assert.equal(engine.issuePenalty(first, skaters, 'direction'), null);
  assert.equal(first.boxTimer, remaining);
  assert.equal(waiting.boxQueued, true);
  assert.equal(engine.issuePenalty(waiting, skaters, 'direction'), null);
  assert.equal(waiting.penaltiesCount, 1);
  assert.equal(engine.homeJamPenalties, 3);
});

function placeSkater(sk, s, lateral, y = 0) {
  const pos = trackToWorld(s, lateral);
  sk.position.set(pos.x, y, pos.z);
  sk.velocity.set(0, 0, 0);
  sk.grounded = y <= 0;
}

test('skating gradually off the track still draws a cut when re-entering ahead', () => {
  const { engine, skaters } = lineup();
  const jammer = skaters.find((sk) => sk.team === 'home' && sk.identity.role === 'jammer');
  placeSkater(jammer, 2.0, 0);
  engine.step(0.05, skaters);

  const halfWidth = jammer.coords.width * 0.5;
  placeSkater(jammer, 2.0, -(halfWidth + 0.08));
  engine.step(0.05, skaters);
  assert.equal(jammer.coords.inBounds, false);
  assert.ok(jammer.coords.distOutside < 0.18);
  assert.equal(jammer.oobActive, true);

  placeSkater(jammer, 5.2, -(halfWidth + 0.9));
  engine.step(0.05, skaters);
  placeSkater(jammer, 9.2, 0);
  const events = engine.step(0.05, skaters);

  assert.equal(jammer.lastPenalty, 'cut_track');
  assert.equal(jammer.inBox, true);
  assert.ok(events.some((ev) => ev.penalty === 'cut_track' && ev.skater === jammer));
});

test('leaving the track and returning without passing anyone is legal', () => {
  const { engine, skaters } = lineup();
  const jammer = skaters.find((sk) => sk.team === 'home' && sk.identity.role === 'jammer');
  placeSkater(jammer, 2.0, 0);
  engine.step(0.05, skaters);

  const halfWidth = jammer.coords.width * 0.5;
  placeSkater(jammer, 2.0, -(halfWidth + 0.08));
  engine.step(0.05, skaters);
  placeSkater(jammer, 2.0, -(halfWidth + 0.7));
  engine.step(0.05, skaters);
  placeSkater(jammer, 2.0, 0);
  engine.step(0.05, skaters);

  assert.equal(jammer.inBox, false);
  assert.equal(jammer.penaltiesCount, 0);
  assert.equal(jammer.oobActive, false);
});

test('an airborne return onto the track still counts as a cut after landing', () => {
  const { engine, skaters } = lineup();
  const jammer = skaters.find((sk) => sk.team === 'home' && sk.identity.role === 'jammer');
  placeSkater(jammer, 2.0, 0);
  engine.step(0.05, skaters);

  const halfWidth = jammer.coords.width * 0.5;
  placeSkater(jammer, 2.0, -(halfWidth + 0.5), 0.8);
  engine.step(0.05, skaters);
  placeSkater(jammer, 9.2, 0, 0.6);
  engine.step(0.05, skaters);
  assert.equal(jammer.inBox, false);

  jammer.grounded = true;
  jammer.position.y = 0;
  engine.step(0.05, skaters);
  assert.equal(jammer.lastPenalty, 'cut_track');
  assert.equal(jammer.inBox, true);
});

test('a confident review still needs evidence; a real back block is penalized', () => {
  const state = { review_kind: 'incident', track_state: { pack_valid: true, pack_span_m: 4 },
    incident: { incident_type: 'contact', actor_in_bounds: true, approach_dot_into_back: 0.95 } };
  const review = fallbackRefereeDecision(state);
  assert.equal(review.penaltyCall, 'back_block');
  state.incident.approach_dot_into_back = 0.1;
  assert.equal(decideRefereeFromJev(state, review.answers).penaltyCall, null);
});

function aiStep(ai, engine, skaters, dt = 1 / 40) {
  return ai.update(
    dt, skaters, [], engine.homeFormation, engine.packS, engine.packFrontS,
    engine.packRearS, engine.packValid, true, engine.jamClock, engine.awayJamScore,
    engine.homeJamScore, engine.awayScore, engine.homeScore, engine.leadTeam,
    engine.initialTripDone.away, engine.initialTripDone.home, false, 'both',
  );
}

test('whip needs a nearby teammate and then boosts the jammer', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const { engine, skaters } = lineup();
  const ai = new SkaterAiController(effects, effects);
  for (const poll of ['pollAwayDefenseJev', 'pollAwayJammerJev', 'pollRefereeFlowJev', 'pollHomeJammerJev']) {
    t.mock.method(ai, poll, noop);
  }
  const jammer = skaters.find((sk) => sk.team === 'home' && sk.identity.role === 'jammer');
  const pivot = skaters.find((sk) => sk.team === 'home' && sk.identity.role === 'pivot');
  placeSkater(jammer, 12, 0);
  placeSkater(pivot, 30, 0);
  engine.step(0.05, skaters);
  assert.equal(ai.callAssist('whip', skaters).ok, false);

  placeSkater(pivot, 12.4, 0.2);
  engine.step(0.05, skaters);
  const before = Math.hypot(jammer.velocity.x, jammer.velocity.z);
  const result = ai.callAssist('whip', skaters);
  assert.equal(result.ok, true);
  assert.equal(ai.getActiveAssist(), 'whip');
  assert.ok(jammer.whipBoostTimer > 0);
  assert.ok(Math.hypot(jammer.velocity.x, jammer.velocity.z) > before + 4);
  ai.dispose();
});

test('clear and goat redirect home blockers toward the called assist', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const { engine, skaters } = lineup();
  const ai = new SkaterAiController(effects, effects);
  for (const poll of ['pollAwayDefenseJev', 'pollAwayJammerJev', 'pollRefereeFlowJev', 'pollHomeJammerJev']) {
    t.mock.method(ai, poll, noop);
  }
  const jammer = skaters.find((sk) => sk.team === 'home' && sk.identity.role === 'jammer');
  const awayPivot = skaters.find((sk) => sk.team === 'away' && sk.identity.role === 'pivot');
  placeSkater(jammer, engine.packS - 1.2, 0.1);
  engine.step(0.05, skaters);

  assert.equal(ai.callAssist('clear', skaters).ok, true);
  assert.equal(ai.getActiveAssist(), 'clear');
  const homeBlockers = skaters.filter((sk) => sk.team === 'home' && sk.identity.role !== 'jammer');
  const awayWall = skaters.filter((sk) => sk.team === 'away' && sk.identity.role !== 'jammer');
  const nearestAway = (sk) => Math.min(...awayWall.map((opp) => sk.position.distanceTo(opp.position)));
  const beforeClear = Math.min(...homeBlockers.map(nearestAway));
  for (let i = 0; i < 55; i++) {
    aiStep(ai, engine, skaters);
    engine.step(1 / 40, skaters);
  }
  const afterClear = Math.min(...homeBlockers.map(nearestAway));
  assert.ok(afterClear < beforeClear);

  ai.resetJev();
  assert.equal(ai.callAssist('goat', skaters).ok, true);
  assert.equal(ai.getActiveAssist(), 'goat');
  for (let i = 0; i < 80; i++) {
    aiStep(ai, engine, skaters);
    engine.step(1 / 40, skaters);
  }
  const nearestGoat = Math.min(...homeBlockers.map((sk) => sk.position.distanceTo(awayPivot.position)));
  assert.ok(nearestGoat < 2.6);
  ai.dispose();
});

test('jam replay interpolates recorded skater positions', () => {
  const replay = new JamReplayRecorder();
  replay.start();
  const base = {
    jamClock: 120,
    homeScore: 0,
    awayScore: 0,
    leadTeam: null,
    powerJamTeam: null,
    refs: [],
  };
  replay.capture(0, {
    ...base,
    skaters: [{ id: 'home_jammer_0', x: 0, y: 0, z: 0, yaw: 0, pose: 'skate', speed: 4, role: 'jammer', isLead: false, inBox: false }],
  });
  replay.capture(1, {
    ...base,
    jamClock: 119,
    skaters: [{ id: 'home_jammer_0', x: 10, y: 0, z: 4, yaw: Math.PI / 2, pose: 'sprint', speed: 8, role: 'jammer', isLead: true, inBox: false }],
  });
  replay.finish();
  const mid = replay.sample(0.5);
  assert.equal(replay.hasReplay(), true);
  assert.ok(Math.abs(mid.skaters[0].x - 5) < 1e-6);
  assert.ok(Math.abs(mid.skaters[0].z - 2) < 1e-6);
  assert.equal(mid.jamClock, 119.5);
});

test('queryAwayJammerJev uses a Neon catalog model ID and parses gateway systemone response', async (t) => {
  assert.notEqual(JEV_MODEL, 'jev-latest');
  assert.match(JEV_MODEL, /^(typesafeai-jev-|openjev-)/);

  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push({ url, init });
    return new Response(
      JSON.stringify({
        model: 'jev-1.16.0',
        answers: {
          best_lane: {
            type: 'choice',
            choice: 'inside_apex',
            confidence: 0.85,
            probabilities: { inside_apex: 0.85, middle_seam: 0.05, outside_rail: 0.1 },
          },
          wall_pressure: {
            type: 'score',
            score: 2.0,
            confidence: 0.9,
            legend: { '0': 'Open', '1': 'Approaching', '2': 'Engaged', '3': 'Trapped' },
            probabilities: { '0': 0.0, '1': 0.1, '2': 0.8, '3': 0.1 },
          },
          evasion_maneuver: {
            type: 'choice',
            choice: 'slice_juke',
            confidence: 0.78,
            probabilities: { sprint_straight: 0.1, slice_juke: 0.78, mohawk_spin: 0.1, apex_jump: 0.02 },
          },
          should_call_off: {
            type: 'noul',
            noul: 0.2,
          },
        },
        usage: { input_tokens: 356, output_tokens: 63 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const state = {
    jam_situation: {
      jam_clock_sec: 45,
      away_total_score: 12,
      home_total_score: 10,
      away_jam_points: 2,
      home_jam_points: 0,
      score_diff_away_minus_home: 2,
      away_is_lead: true,
      home_jammer_in_box: false,
      initial_pass_done: true,
    },
    jammer_status: {
      track_s_m: 15,
      lateral_m: -0.5,
      in_turn: true,
      in_apex_zone: false,
      stamina_pct: 80,
      speed_mps: 6.5,
      juke_ready: true,
      spin_ready: true,
      jump_ready: true,
    },
    pack_ahead: {
      home_formation: 'wall',
      blocked_ahead: true,
      nearest_blocker_distance_m: 1.8,
      distance_to_pack_front_m: 4.5,
      lane_clearances_m: {
        inside_apex: 1.4,
        middle_seam: 0.7,
        outside_rail: 1.1,
      },
    },
  };

  const result = await queryAwayJammerJev(state);

  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, './api/typesafe/systemone');
  assert.equal(captured[0].init.method, 'POST');
  const sentBody = JSON.parse(captured[0].init.body);
  assert.equal(sentBody.model, JEV_MODEL);
  assert.deepEqual(sentBody.state, state);
  assert.ok(sentBody.questions && typeof sentBody.questions === 'object');
  assert.equal(result.model, 'jev-1.16.0');
  assert.equal(result.inputTokens, 356);
  assert.equal(result.targetLane, 'inside_apex');
  assert.equal(result.maneuver, 'slice_juke');
  assert.equal(result.callOff, false);
});

test('renderRosterFooterHtml renders the GitHub open-source link and Warmer Sun Education link', () => {
  const html = renderRosterFooterHtml();
  assert.ok(html.includes('https://github.com/warmersun/rollerderby'));
  assert.ok(html.includes('target="_blank"'));
  assert.ok(html.includes('rel="noopener noreferrer"'));
  assert.ok(html.includes('<svg'));
  assert.ok(html.includes('free, open source'));
  assert.ok(html.includes('https://warmersun.com'));
  assert.ok(html.includes('by Warmer Sun Education'));
});
