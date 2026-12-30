import { describe, expect, it, vi } from 'vitest';
import { EXERCISE_BY_ID, EXERCISES } from '../data/exercises';
import { BASE_DECK, NICHE_FOR_NOW } from '../data/spanish';
import { DEFAULT_SPANISH_FOCUS, freshState, migrate, OLD_SPANISH_FOCUS } from './defaults';
import {
  alternatives,
  buildBonusPlan,
  buildBuiltinPlan,
  catchUpTarget,
  planMatches,
  scheduleTarget,
  weekSlots,
  estimateSeconds,
  remainingSeconds,
  availableWeights,
  cableSwap,
  budgetSeconds,
  paceFactor,
  isMainLift,
  plannable,
  swapLog,
  nextSet,
  nextTarget,
  roundToAvailable,
  sanitizePlan,
  sharedStation,
  startSession,
  station,
  weekInfo,
  closeStale,
  inTurn,
  nextInTurn,
  workoutTime
} from './planner';
import { sameDay } from './util';
import { answer, buildQuestion, contrastQuestion, lessonDue, markLesson, tooAlike, evenOut, usesWord, sameSituation, cleanContexts, cleanLookalikes, cleanNewCards, cleanStories, contextsFor, findHighlight, freshContexts, needSentences, LEARNED_BOX, lookalikesFor, markConfident, markUnsure, maskAnswer, nextQuestion, normSentence, pickCard, setSkipped, skippedCards, stats, streak, stripArticle, todayCount, unmarkUnsure, wordProgress } from './srs';
import type { AppState, Session } from './types';
import { NoteSetupError, noteIssue, sendNote } from './notes';
import { exportJson } from './storage';

// Week of Monday 16 Nov 2026, local time.
const at = (day: number, hour = 9) => new Date(2026, 10, 16 + day, hour, 0, 0);

/** Do the scheduled workout at a fixed time, the way the app would. */
function train(s: AppState, when: Date, edit: (sess: Session) => void = () => {}): AppState {
  const plan = buildBuiltinPlan(s, scheduleTarget(s, when));
  const sess = startSession(plan);
  sess.exercises.forEach((e) => e.sets.forEach((x) => (x.done = true)));
  edit(sess);
  sess.finishedAt = when.toISOString();
  return { ...s, plan: null, sessions: [...s.sessions, sess] };
}

function logSession(s: AppState, edit: (sess: Session) => void, when = new Date()): AppState {
  const plan = s.plan ?? buildBuiltinPlan(s);
  const sess = startSession(plan);
  sess.exercises.forEach((e) => e.sets.forEach((x) => (x.done = true)));
  edit(sess);
  sess.finishedAt = when.toISOString();
  const next = { ...s, sessions: [...s.sessions, sess] };
  return { ...next, plan: buildBuiltinPlan(next) };
}

describe('exercise library', () => {
  it('has unique ids, photos and notes for every exercise', () => {
    expect(new Set(EXERCISES.map((e) => e.id)).size).toBe(EXERCISES.length);
    for (const e of EXERCISES) {
      expect(e.images.length).toBe(2);
      expect(e.steps.length).toBeGreaterThan(1);
      expect(e.feel.main.length).toBeGreaterThan(0);
      expect(e.notFeel.length).toBeGreaterThan(0);
    }
  });
});

describe('built-in planner', () => {
  it('starts on day A with conservative weights and ~12 sets, no legs', () => {
    const s = freshState();
    const p = buildBuiltinPlan(s);
    expect(p.dayType).toBe('A');
    const sets = p.blocks.flatMap((b) => b.items).filter((i) => i.exerciseId !== 'chin_tuck').reduce((n, i) => n + i.sets, 0);
    expect(sets).toBeGreaterThanOrEqual(10);
    expect(sets).toBeLessThanOrEqual(16);
    const bench = p.blocks.flatMap((b) => b.items).find((i) => i.exerciseId === 'db_bench_press')!;
    expect(bench.weight).toBe(30);
    expect(p.blocks.flatMap((b) => b.items).some((i) => EXERCISE_BY_ID[i.exerciseId].legs)).toBe(false);
    expect(p.blocks.flatMap((b) => b.items).some((i) => i.exerciseId === 'chin_tuck')).toBe(true);
  });


  it('raises weight when every set beat the top of the range, holds otherwise, follows a weight he dropped', () => {
    const s = freshState();
    const ex = EXERCISE_BY_ID.db_bench_press;
    const mk = (sets: [number, number][], target: [number, number]): Session[] => [
      {
        id: 'x', planId: 'p', planSource: 'builtin', dayType: 'A', title: 'A', startedAt: '', finishedAt: new Date().toISOString(),
        blocks: [{ label: 'Pair A', kind: 'pair', restSeconds: 90 }],
        exercises: [{ exerciseId: ex.id, blockIndex: 0, sets: sets.map(([w, r]) => ({ target: { weight: target[0], reps: target[1] }, weight: w, reps: r, done: true })) }]
      }
    ];
    expect(nextTarget(ex, mk([[30, 10], [30, 10], [30, 11]], [30, 8]), s.settings, false)).toEqual({ weight: 35, reps: 6 });
    // calibration + very easy → two notches
    expect(nextTarget(ex, mk([[30, 12], [30, 13], [30, 12]], [30, 8]), s.settings, true).weight).toBe(40);
    // hit target → one more rep, same weight
    expect(nextTarget(ex, mk([[35, 8], [35, 8], [35, 8]], [35, 8]), s.settings, false)).toEqual({ weight: 35, reps: 9 });
    // he lowered the weight mid-session → plan follows the weight he used most
    expect(nextTarget(ex, mk([[40, 6], [35, 8], [35, 8]], [40, 8]), s.settings, false).weight).toBe(35);
    // at the heaviest dumbbell → more reps, not more weight
    const top = nextTarget(ex, mk([[50, 10], [50, 10], [50, 11]], [50, 10]), s.settings, false);
    expect(top.weight).toBe(50);
    expect(top.reps).toBe(12);
  });

  it('rounds to real dumbbells and cable steps', () => {
    const s = freshState();
    expect(roundToAvailable(EXERCISE_BY_ID.db_bench_press, 37, s.settings)).toBe(35);
    expect(roundToAvailable(EXERCISE_BY_ID.db_bench_press, 80, s.settings)).toBe(50);
    expect(roundToAvailable(EXERCISE_BY_ID.seated_cable_row, 93, s.settings)).toBe(95);
  });

  it('swaps out exercises whose equipment is missing', () => {
    const s = freshState();
    s.settings.equipment.rope = false;
    const p = buildBuiltinPlan(s);
    const ids = p.blocks.flatMap((b) => b.items.map((i) => i.exerciseId));
    expect(ids).not.toContain('face_pull');
    expect(ids).not.toContain('cable_pushdown');
    // a stand-in on different equipment means that block is done one at a time, not alternated
    for (const b of p.blocks) if (b.items.length > 1) expect(sharedStation(b.items.map((i) => i.exerciseId))).not.toBeNull();
  });

  it('one exercise at a time, dumbbells before cables, longer rests for main lifts, no floor work', () => {
    const s = freshState();
    for (const day of ['A', 'B'] as const) {
      const p = buildBuiltinPlan(s, day);
      expect(p.blocks.every((b) => b.items.length === 1)).toBe(true);
      const stations = p.blocks.map((b) => station(EXERCISE_BY_ID[b.items[0].exerciseId])).filter((x) => x !== 'anywhere');
      expect(stations.indexOf('cable')).toBeGreaterThan(stations.lastIndexOf('dumbbells'));
      expect(p.blocks.find((b) => isMainLift(EXERCISE_BY_ID[b.items[0].exerciseId]))!.restSeconds).toBeGreaterThanOrEqual(150);
      expect(p.blocks.some((b) => EXERCISE_BY_ID[b.items[0].exerciseId].floor)).toBe(false);
    }
  });

  it('built-in days fit the 30-minute limit, and a shorter limit trims accessories first', () => {
    const s = freshState();
    for (const day of ['A', 'B'] as const) expect(estimateSeconds(buildBuiltinPlan(s, day).blocks)).toBeLessThanOrEqual(30 * 60);
    s.settings.sessionMinutes = 20;
    const short = buildBuiltinPlan(s, 'A');
    expect(estimateSeconds(short.blocks)).toBeLessThanOrEqual(20 * 60);
    const ids = short.blocks.map((b) => b.items[0].exerciseId);
    expect(ids).toContain('db_bench_press');
    expect(ids).toContain('chin_tuck');
  });

  it('time left starts at the plan estimate and goes down as sets are logged', () => {
    const plan = buildBuiltinPlan(freshState());
    const sess = startSession(plan);
    expect(remainingSeconds(sess)).toBe(estimateSeconds(plan.blocks));
    sess.exercises.find((e) => e.exerciseId !== 'chin_tuck')!.sets[0].done = true;
    expect(remainingSeconds(sess)).toBeLessThan(estimateSeconds(plan.blocks));
  });

  it('chin tucks are done on the way: first in the list, not gym time, and next only on the way out', () => {
    const plan = buildBuiltinPlan(freshState(), 'A');
    expect(plan.blocks[0].items[0].exerciseId).toBe('chin_tuck');
    const withoutTucks = { ...plan, blocks: plan.blocks.slice(1) };
    expect(estimateSeconds(plan.blocks)).toBe(estimateSeconds(withoutTucks.blocks));
    const sess = startSession(plan);
    expect(sess.exercises[nextSet(sess)!.ex].exerciseId).not.toBe('chin_tuck');
    sess.exercises.forEach((e) => e.exerciseId !== 'chin_tuck' && e.sets.forEach((x) => (x.done = true)));
    expect(sess.exercises[nextSet(sess)!.ex].exerciseId).toBe('chin_tuck');
  });

  it('learns his real pace and uses spare time: 3-minute rests, then one more exercise', () => {
    const s = freshState();
    const normal = buildBuiltinPlan(s, 'A');
    // Two past workouts that went at ~75% of the estimate.
    for (let k = 0; k < 2; k++) {
      const sess = startSession(normal);
      const t0 = Date.parse('2026-12-01T18:00:00Z') + k * 86_400_000;
      let t = t0;
      const est = estimateSeconds(normal.blocks);
      const gymSets = sess.exercises.filter((e) => e.exerciseId !== 'chin_tuck').flatMap((e) => e.sets);
      gymSets.forEach((x) => {
        t += ((est * 0.72) / gymSets.length) * 1000;
        x.done = true;
        x.doneAt = new Date(t).toISOString();
      });
      sess.finishedAt = new Date(t).toISOString();
      s.sessions.push(sess);
    }
    expect(paceFactor(s)).toBeLessThan(0.85);
    expect(budgetSeconds(s)).toBeGreaterThan(30 * 60);
    const fast = buildBuiltinPlan(s, 'A');
    const ids = fast.blocks.map((b) => b.items[0].exerciseId);
    const mains = fast.blocks.filter((b) => isMainLift(EXERCISE_BY_ID[b.items[0].exerciseId]));
    expect(mains.every((b) => b.restSeconds === 180)).toBe(true);
    expect(ids.length).toBeGreaterThan(normal.blocks.length);
    expect(estimateSeconds(fast.blocks) * paceFactor(s)).toBeLessThanOrEqual(30 * 60 + 1);
  });

  it('a 15-set paired plan like the first workout would have been trimmed to fit', () => {
    const s = freshState();
    const plan = sanitizePlan(
      {
        title: 'Upper A', focus: 'x', note: 'n',
        exercises: [
          { exercise_id: 'db_bench_press', sets: 3, reps: 8, weight: 30, rest_seconds: 150 },
          { exercise_id: 'one_arm_db_row', sets: 3, reps: 8, weight: 35, rest_seconds: 150 },
          { exercise_id: 'db_hammer_curl', sets: 3, reps: 10, weight: 20, rest_seconds: 90 },
          { exercise_id: 'seated_cable_row', sets: 3, reps: 8, weight: 80, rest_seconds: 150 },
          { exercise_id: 'cable_pushdown', sets: 3, reps: 12, weight: 40, rest_seconds: 90 },
          { exercise_id: 'face_pull', sets: 2, reps: 15, weight: 25, rest_seconds: 45 },
          { exercise_id: 'chin_tuck', sets: 2, reps: 10, weight: 0, rest_seconds: 30, hold_seconds: 5 }
        ]
      },
      s,
      'A'
    );
    expect(estimateSeconds(plan.blocks)).toBeLessThanOrEqual(30 * 60);
    expect(plan.blocks[0].items[0].exerciseId).toBe('db_bench_press');
  });

  it('swap options always include cable ones, and leave out floor work unless allowed', () => {
    const s = freshState();
    for (const id of ['db_bench_press', 'db_shoulder_press', 'one_arm_db_row', 'db_hammer_curl', 'db_overhead_triceps', 'rear_delt_fly']) {
      expect(alternatives(id, s.settings).some((e) => e.load === 'cable')).toBe(true);
    }
    expect(alternatives('db_bench_press', s.settings).map((e) => e.id)).not.toContain('push_up');
    s.settings.allowFloor = true;
    expect(alternatives('db_bench_press', s.settings).map((e) => e.id)).toContain('push_up');
  });

  it('whatever you swap to, the exercise you came from is offered back', () => {
    const s = freshState();
    for (const ex of EXERCISES.filter((e) => plannable(e, s.settings))) {
      for (const alt of alternatives(ex.id, s.settings)) {
        expect(alternatives(alt.id, s.settings).map((e) => e.id)).toContain(ex.id);
      }
    }
  });

  it('swapping back to the planned exercise brings back its own targets', () => {
    const s = freshState();
    const sess = startSession(buildBuiltinPlan(s, 'B'));
    const log = sess.exercises.find((e) => e.exerciseId === 'lat_pulldown')!;
    log.sets.forEach((x) => (x.target = { weight: 85, reps: 8 }));
    swapLog(log, 'seated_cable_row', s.settings, [], true, false);
    swapLog(log, 'one_arm_db_row', s.settings, [], true, false);
    expect(log.planned?.exerciseId).toBe('lat_pulldown');
    swapLog(log, 'lat_pulldown', s.settings, [], true, false);
    expect(log.exerciseId).toBe('lat_pulldown');
    expect(log.sets.map((x) => x.target)).toEqual(log.sets.map(() => ({ weight: 85, reps: 8 })));
    expect(log.planned).toBeUndefined();
  });
});

describe('guardrails on Claude plans', () => {
  it('drops unknown/leg exercises, caps jumps, rounds weights, limits sets', () => {
    const s = freshState();
    const plan = sanitizePlan(
      {
        title: 'Upper A', focus: 'x', note: 'n',
        blocks: [
          { label: 'Pair A', kind: 'pair', rest_seconds: 90, items: [
            { exercise_id: 'db_bench_press', sets: 9, reps: 8, weight: 120 },
            { exercise_id: 'made_up', sets: 3, reps: 8, weight: 10 },
            { exercise_id: 'seated_cable_row', sets: 3, reps: 8, weight: 83 }
          ] },
          { label: 'Pair B', kind: 'pair', rest_seconds: 75, items: [
            { exercise_id: 'lat_pulldown', sets: 3, reps: 8, weight: 80 },
            { exercise_id: 'face_pull', sets: 2, reps: 15, weight: 25 }
          ] },
          { label: 'Legs', kind: 'pair', rest_seconds: 90, items: [{ exercise_id: 'db_rdl', sets: 3, reps: 8, weight: 40 }] }
        ]
      },
      s,
      'A'
    );
    const items = plan.blocks.flatMap((b) => b.items);
    expect(plan.blocks.every((b) => b.items.length === 1)).toBe(true);
    expect(items.map((i) => i.exerciseId)).not.toContain('made_up');
    expect(items.some((i) => EXERCISE_BY_ID[i.exerciseId].legs)).toBe(false);
    const bench = items.find((i) => i.exerciseId === 'db_bench_press')!;
    expect(bench.sets).toBeLessThanOrEqual(5); // capped at 5, then trimmed to fit the time limit
    expect(bench.sets).toBeGreaterThanOrEqual(2);
    expect(bench.weight).toBe(40); // start 30 + two notches max during calibration
    expect(items.find((i) => i.exerciseId === 'seated_cable_row')!.weight).toBe(85);
    // dumbbell work moved ahead of cable work
    expect(plan.blocks[0].items[0].exerciseId).toBe('db_bench_press');
  });

  it('accepts the new flat exercise list and drops floor work', () => {
    const s = freshState();
    const plan = sanitizePlan(
      {
        title: 'Upper A', focus: 'x', note: 'n',
        exercises: [
          { exercise_id: 'face_pull', sets: 2, reps: 15, weight: 25, rest_seconds: 45 },
          { exercise_id: 'push_up', sets: 3, reps: 10, weight: 0, rest_seconds: 90 },
          { exercise_id: 'db_bench_press', sets: 3, reps: 8, weight: 30, rest_seconds: 150 }
        ]
      },
      s,
      'A'
    );
    const ids = plan.blocks.map((b) => b.items[0].exerciseId);
    expect(ids.some((id) => EXERCISE_BY_ID[id].floor)).toBe(false); // push-up swapped for a bench stand-in
    expect(ids[ids.length - 1]).toBe('face_pull'); // cable work moved after the dumbbell work
    expect(plan.blocks.find((b) => b.items[0].exerciseId === 'db_bench_press')!.restSeconds).toBeGreaterThanOrEqual(150);
  });
});

describe('workout flow', () => {
  it('alternates sets within a pair', () => {
    const s = startSession(buildBuiltinPlan(freshState()));
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      const n = nextSet(s)!;
      order.push(`${s.exercises[n.ex].exerciseId}#${n.set}`);
      s.exercises[n.ex].sets[n.set].done = true;
    }
    expect(order).toEqual(['db_bench_press#0', 'db_bench_press#1', 'db_bench_press#2', 'one_arm_db_row#0']);
  });

  it('an old-style two-station pair is done one exercise at a time', () => {
    const base = buildBuiltinPlan(freshState());
    const bench = base.blocks.flatMap((b) => b.items).find((i) => i.exerciseId === 'db_bench_press')!;
    const legacy = { ...base, blocks: [{ label: 'Pair', kind: 'pair' as const, restSeconds: 90, items: [{ ...bench, sets: 3 }, { ...bench, sets: 3, exerciseId: 'seated_cable_row' }] }] };
    const s = startSession(legacy);
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      const n = nextSet(s)!;
      order.push(`${s.exercises[n.ex].exerciseId}#${n.set}`);
      s.exercises[n.ex].sets[n.set].done = true;
    }
    expect(order).toEqual(['db_bench_press#0', 'db_bench_press#1', 'db_bench_press#2', 'seated_cable_row#0']);
    expect(sharedStation(['db_bench_press', 'seated_cable_row'])).toBeNull();
  });

  it('"cable machine taken" swaps unstarted cable work to dumbbells, and back', () => {
    const st = freshState();
    const sess = startSession(buildBuiltinPlan(st));
    const before = sess.exercises.map((e) => e.exerciseId);
    const on = cableSwap(sess, st.settings, [], true, true);
    expect(on.session.cableBusy).toBe(true);
    expect(on.session.exercises.some((e) => EXERCISE_BY_ID[e.exerciseId].load === 'cable')).toBe(false);
    expect(new Set(on.session.exercises.map((e) => e.exerciseId)).size).toBe(on.session.exercises.length);
    const off = cableSwap(on.session, st.settings, [], true, false);
    expect(off.session.exercises.map((e) => e.exerciseId)).toEqual(before);
  });

  it('offers a bonus day after 4 sessions and repeats the weakest one', () => {
    let s = freshState();
    const monday = new Date();
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    monday.setHours(9, 0, 0, 0);
    for (let d = 0; d < 4; d++) {
      const when = new Date(monday.getTime() + d * 3600_000);
      s = logSession(s, (sess) => {
        if (d === 2) sess.exercises[0].sets.forEach((x) => (x.reps = 3));
      }, when);
    }
    const wk = weekInfo(s, new Date(monday.getTime() + 5 * 3600_000));
    expect(wk.regularCount).toBe(4);
    expect(wk.bonusAvailable).toBe(true);
    expect(wk.weakest?.id).toBe(s.sessions[2].id);
    const bonus = buildBonusPlan(s)!;
    expect(bonus.bonus).toBe(true);
  });
});

describe('weekly schedule', () => {
  it('Mon–Thu: A heavy, B heavy, A light, B light; spread-out days are all heavy', () => {
    const show = (days: number[]) => weekSlots(days).map((x) => `${x.dayType}${x.intensity === 'light' ? 'L' : 'H'}`);
    expect(show([0, 1, 2, 3])).toEqual(['AH', 'BH', 'AL', 'BL']);
    expect(show([0, 1, 3, 4])).toEqual(['AH', 'BH', 'AH', 'BH']);
    expect(show([3, 0, 0, 2])).toEqual(['AH', 'BH', 'AH']);
  });

  it('follows the week, picks up where he left off, and restarts on Monday', () => {
    let s = freshState();
    let t = scheduleTarget(s, at(0, 7));
    expect([t.dayType, t.intensity, t.date]).toEqual(['A', 'heavy', '2026-11-16']);
    // Starting the app late in a week offers no catch-up for a week he never began.
    expect(catchUpTarget(s, at(5))).toBeNull();
    expect(scheduleTarget(s, at(5)).date).toBe('2026-11-23');
    s = train(s, at(0));
    t = scheduleTarget(s, at(0, 20));
    expect([t.dayType, t.intensity, t.date]).toEqual(['B', 'heavy', '2026-11-17']);
    s = train(s, at(1));
    t = scheduleTarget(s, at(1, 20));
    expect([t.dayType, t.intensity, t.date]).toEqual(['A', 'light', '2026-11-18']);
    // Skips Wednesday: Thursday gets Wednesday's workout, heavy again after the rest day.
    t = scheduleTarget(s, at(3, 7));
    expect([t.slot, t.dayType, t.intensity, t.date]).toEqual([2, 'A', 'heavy', '2026-11-19']);
    s = train(s, at(3));
    // No training days left this week: next up is Monday, and A/B carries on (A B A → B).
    t = scheduleTarget(s, at(3, 20));
    expect([t.weekOf, t.slot, t.dayType, t.date]).toEqual(['2026-11-23', 0, 'B', '2026-11-23']);
    // Not the same evening, but Friday offers the missed one as an optional catch-up.
    expect(catchUpTarget(s, at(3, 20))).toBeNull();
    const c = catchUpTarget(s, at(4))!;
    expect([c.slot, c.dayType, c.intensity, c.date]).toEqual([3, 'B', 'heavy', '2026-11-20']);
    expect(catchUpTarget({ ...s, skipCatchUpWeek: '2026-11-16' }, at(4))).toBeNull();
    s = train(s, at(4));
    expect(catchUpTarget(s, at(5))).toBeNull();
    expect(weekInfo(s, at(5)).bonusAvailable).toBe(true);
    // A new week.
    t = scheduleTarget(s, at(7, 7));
    expect([t.weekOf, t.slot, t.dayType, t.intensity]).toEqual(['2026-11-23', 0, 'A', 'heavy']);
  });

  it('A and B take turns across weeks, so two 3-day weeks go A B A, B A B', () => {
    let s = freshState();
    const types: string[] = [];
    for (const d of [0, 1, 2, 7, 8, 9, 14]) {
      types.push(scheduleTarget(s, at(d, 7)).dayType);
      s = train(s, at(d));
    }
    expect(types).toEqual(['A', 'B', 'A', 'B', 'A', 'B', 'A']);
    // A full 4-day week still ends on B, so the next week starts on A as before.
    let f = freshState();
    for (const d of [0, 1, 2, 3]) f = train(f, at(d));
    expect(scheduleTarget(f, at(7, 7)).dayType).toBe('A');
    // A bonus repeat doesn't change whose turn it is.
    const withBonus = { ...s, sessions: [...s.sessions, { ...s.sessions[s.sessions.length - 1], id: 'bonus', bonus: true, dayType: 'B' as const, finishedAt: at(15).toISOString() }] };
    expect(nextInTurn(withBonus)).toBe('B');
    // The week strip's upcoming days carry on from the next one.
    expect([0, 1, 2].map((k) => inTurn('B', k))).toEqual(['B', 'A', 'B']);
  });

  it('a workout is dated when its sets were done, not when Finish was tapped', () => {
    // Monday evening workout; Finish tapped Tuesday morning (or never).
    let s = freshState();
    const plan = buildBuiltinPlan(s, scheduleTarget(s, at(0, 7)));
    const mon = startSession(plan);
    mon.startedAt = at(0, 19).toISOString();
    mon.exercises.forEach((e) => e.sets.forEach((x, i) => ((x.done = true), (x.doneAt = new Date(at(0, 19).getTime() + i * 180_000).toISOString()))));
    const lastSet = Math.max(...mon.exercises.flatMap((e) => e.sets.map((x) => Date.parse(x.doneAt!))));
    expect(sameDay(new Date(workoutTime(mon, at(1, 8).toISOString())!), at(0))).toBe(true);
    expect(workoutTime(mon, new Date(lastSet + 20 * 60_000).toISOString())).toBe(new Date(lastSet + 20 * 60_000).toISOString());
    // Already saved with Tuesday's date: loading the app moves it back to Monday.
    const saved = migrate({ ...s, sessions: [{ ...mon, finishedAt: at(1, 8).toISOString() }] });
    expect(sameDay(new Date(saved.sessions[0].finishedAt!), at(0))).toBe(true);
    // Left open: Tuesday the app closes it as Monday's, and Tuesday is B.
    s = { ...s, plan, active: mon };
    expect(closeStale(s, at(0, 21).getTime())).toBe(s); // same evening: still open
    const closed = closeStale(s, at(1, 7).getTime());
    expect(closed.active).toBeNull();
    expect(closed.plan).toBeNull();
    expect(sameDay(new Date(closed.sessions[0].finishedAt!), at(0))).toBe(true);
    const t = scheduleTarget(closed, at(1, 7));
    expect([t.dayType, t.date]).toEqual(['B', '2026-11-17']);
    // Nothing logged and long forgotten: dropped.
    const empty = startSession(plan);
    empty.startedAt = at(0, 19).toISOString();
    expect(closeStale({ ...freshState(), active: empty }, at(1, 7).getTime()).sessions).toHaveLength(0);
  });

  it('a full Mon–Thu week ends on B light, then unlocks the bonus', () => {
    let s = freshState();
    for (let d = 0; d < 3; d++) s = train(s, at(d));
    const t = scheduleTarget(s, at(2, 20));
    expect([t.dayType, t.intensity, t.dayName]).toEqual(['B', 'light', 'Thursday']);
    s = train(s, at(3));
    expect(s.sessions.map((x) => `${x.dayType}${x.intensity === 'light' ? 'L' : 'H'}`)).toEqual(['AH', 'BH', 'AL', 'BL']);
    expect(weekInfo(s, at(4)).bonusAvailable).toBe(true);
    expect(catchUpTarget(s, at(4))).toBeNull();
  });

  it('a plan only sticks while it is still the right workout', () => {
    const s = freshState();
    const t = scheduleTarget(s, at(0, 7));
    const plan = buildBuiltinPlan(s, t);
    expect([plan.weekOf, plan.slot, plan.intensity, plan.plannedDate]).toEqual(['2026-11-16', 0, 'heavy', '2026-11-16']);
    expect(planMatches(plan, t)).toBe(true);
    expect(planMatches(plan, scheduleTarget(s, at(7, 7)))).toBe(false);
    expect(planMatches({ ...plan, dayType: 'B' }, t)).toBe(false);
  });

  it('light days go lighter with more reps and never drag the heavy progression down', () => {
    let s = freshState();
    const benchOf = (p: ReturnType<typeof buildBuiltinPlan>) => p.blocks.flatMap((b) => b.items).find((i) => i.exerciseId === 'db_bench_press')!;
    s = train(s, at(0), (sess) => {
      const e = sess.exercises.find((x) => x.exerciseId === 'db_bench_press')!;
      e.sets.forEach((x) => ((x.weight = 40), (x.reps = 8), (x.target = { weight: 40, reps: 8 })));
    });
    s = train(s, at(1));
    const light = scheduleTarget(s, at(2, 7));
    expect(light.intensity).toBe('light');
    const lp = buildBuiltinPlan(s, light);
    expect(benchOf(lp).weight).toBeLessThan(40);
    expect(benchOf(lp).reps).toBeGreaterThan(8);
    expect(lp.note).toMatch(/Light day/);
    // Log the light day; next week's heavy A is based on Monday's 40s, not the light weights.
    s = train(s, at(2));
    s = train(s, at(3));
    const heavy = buildBuiltinPlan(s, scheduleTarget(s, at(7, 7)));
    expect(heavy.intensity).toBe('heavy');
    expect(benchOf(heavy).weight).toBeGreaterThanOrEqual(40);
  });

  it("Claude can't push a light day above the last heavy weight", () => {
    let s = freshState();
    s = train(s, at(0), (sess) => {
      const e = sess.exercises.find((x) => x.exerciseId === 'db_bench_press')!;
      e.sets.forEach((x) => ((x.weight = 30), (x.reps = 8)));
    });
    s = train(s, at(1));
    const light = scheduleTarget(s, at(2, 7));
    const p = sanitizePlan({ title: 'A', focus: '', note: '', exercises: [{ exercise_id: 'db_bench_press', sets: 3, reps: 12, weight: 50 }] }, s, light);
    expect(p.intensity).toBe('light');
    expect(p.blocks[0].items[0].weight).toBe(30);
    const heavy = sanitizePlan({ title: 'A', focus: '', note: '', exercises: [{ exercise_id: 'db_bench_press', sets: 3, reps: 8, weight: 50 }] }, s, scheduleTarget(s, at(7, 7)));
    expect(heavy.blocks[0].items[0].weight).toBeLessThanOrEqual(40);
  });
});

describe('pulldown/row machine', () => {
  it('lat pulldown and seated row use the Precor machine: 5 lb steps up to 225', () => {
    const s = freshState();
    for (const id of ['lat_pulldown', 'seated_cable_row']) {
      const ex = EXERCISE_BY_ID[id];
      expect(station(ex)).toBe('machine');
      expect(availableWeights(ex, s.settings).slice(0, 3)).toEqual([5, 10, 15]);
      expect(availableWeights(ex, s.settings).at(-1)).toBe(225);
    }
  });

  it('goes benches → machine → cable, and "cable taken" leaves the machine alone', () => {
    const s = freshState();
    const p = buildBuiltinPlan(s, 'B');
    const st = p.blocks.map((b) => station(EXERCISE_BY_ID[b.items[0].exerciseId])).filter((x) => x !== 'anywhere');
    expect(st).toEqual([...st].sort((a, b) => ['dumbbells', 'machine', 'cable'].indexOf(a) - ['dumbbells', 'machine', 'cable'].indexOf(b)));
    expect(st).toContain('machine');
    const sess = startSession(p);
    const on = cableSwap(sess, s.settings, [], true, true);
    expect(on.session.exercises.map((e) => e.exerciseId)).toEqual(expect.arrayContaining(['lat_pulldown', 'seated_cable_row']));
  });

  it('without the machine, pulldowns and rows get stand-ins', () => {
    const s = freshState();
    s.settings.equipment.pulldown_row = false;
    const ids = buildBuiltinPlan(s, 'B').blocks.map((b) => b.items[0].exerciseId);
    expect(ids).not.toContain('lat_pulldown');
    expect(ids).not.toContain('seated_cable_row');
    expect(ids.some((id) => EXERCISE_BY_ID[id].pattern === 'v_pull')).toBe(true);
  });
});

describe('notes', () => {
  const note = { id: 'n1', text: 'Left shoulder pinched on the overhead press, dropped to 30s and it was fine', at: '2026-11-25T18:00:00Z', where: 'Upper B · Dumbbell Shoulder Press, set 2' };

  it('become a short issue title with the full text and context in the body', () => {
    const { title, body } = noteIssue(note);
    expect(title.startsWith('Note: Left shoulder pinched')).toBe(true);
    expect(title.length).toBeLessThanOrEqual(76);
    expect(body).toContain(note.text);
    expect(body).toContain(note.where);
  });

  it('send with the token, and explain setup problems in plain words', async () => {
    const s = freshState();
    s.settings.githubToken = 'github_pat_test';
    const repo = (priv: boolean) => new Response(JSON.stringify({ private: priv, has_issues: true, full_name: 'Jackychow23/lift-notes' }), { status: 200 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(repo(true))
      .mockResolvedValueOnce(new Response(JSON.stringify({ html_url: 'https://github.com/Jackychow23/lift-notes/issues/1' }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendNote(note, s.settings)).toBe('https://github.com/Jackychow23/lift-notes/issues/1');
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('https://api.github.com/repos/Jackychow23/lift-notes/issues');
    expect(init.headers.Authorization).toBe('Bearer github_pat_test');
    // Notes can be personal: never to a public repo.
    s.settings.githubRepo = 'Jackychow23/lift';
    fetchMock.mockResolvedValueOnce(repo(false));
    await expect(sendNote(note, s.settings)).rejects.toThrow(/public/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    s.settings.githubRepo = 'Jackychow23/lift-notes';
    s.settings.githubToken = 'github_pat_other';
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    await expect(sendNote(note, s.settings)).rejects.toBeInstanceOf(NoteSetupError);
    s.settings.githubToken = 'github_pat_test'; // already checked: goes straight to the POST
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(sendNote(note, s.settings)).rejects.not.toBeInstanceOf(NoteSetupError);
    vi.unstubAllGlobals();
  });

  it('the GitHub token, like the Claude key, never goes into a backup', () => {
    const s = freshState();
    s.settings.apiKey = 'sk-ant-x';
    s.settings.githubToken = 'github_pat_x';
    const out = exportJson(s);
    expect(out).not.toContain('github_pat_x');
    expect(out).not.toContain('sk-ant-x');
    expect(migrate({ settings: {}, sessions: [] }).notes).toEqual([]);
  });
});

describe('Spanish cards', () => {
  it('extra practice before a card is due never pushes it ahead, but a miss still counts', () => {
    const now = new Date(2026, 10, 29, 20, 0).getTime();
    let sp = freshState().spanish;
    const id = BASE_DECK[0].id;
    sp = { ...sp, progress: { [id]: { box: 4, due: now + 2 * 86_400_000, seen: 4, correct: 4, last: now - 86_400_000 } } };
    const right = answer(sp, id, true, now);
    expect(right.progress[id].box).toBe(4);
    expect(right.progress[id].due).toBe(now + 2 * 86_400_000);
    expect(answer(sp, id, false, now).progress[id].box).toBe(1);
    // Once it's due, a right answer moves it up as usual.
    expect(answer(sp, id, true, now + 3 * 86_400_000).progress[id].box).toBe(5);
  });

  it('the Spanish tab brings in a few more new words than a rest break does', () => {
    const now = Date.now();
    let sp = freshState().spanish;
    const progress: typeof sp.progress = {};
    BASE_DECK.slice(0, 10).forEach((c) => (progress[c.id] = { box: 2, due: now + 600_000, seen: 2, correct: 2, last: now }));
    sp = { ...sp, progress, recent: Array(20).fill(true) };
    const learningIds = new Set(Object.keys(progress));
    expect(learningIds.has(pickCard(sp, now)!.id)).toBe(true); // at the cap: reviews early
    expect(learningIds.has(pickCard(sp, now, undefined, true)!.id)).toBe(false); // practice: a new word
    // Shaky recent answers: no extra new words, even on the tab.
    const shaky = { ...sp, recent: Array(20).fill(false) };
    expect(learningIds.has(pickCard(shaky, now, undefined, true)!.id)).toBe(true);
  });

  it("doesn't loop a few words: learned words free up room for new ones, and repeats are spread out", () => {
    // Regression: 15 minutes a day on the Spanish tab used to show the same 2 words ~25 times
    // each on day 2, because words waiting a day still counted as "learning" and held up new ones.
    let sp = freshState().spanish;
    const start = new Date(2026, 11, 1, 20, 0).getTime();
    const distinctByDay: number[] = [];
    let recent: string[] = [];
    for (let day = 0; day < 3; day++) {
      const counts = new Map<string, number>();
      let prevNew = false;
      for (let k = 0; k < 60; k++) {
        const t = start + day * 86_400_000 + k * 15_000;
        const q = nextQuestion(sp, t, recent, () => 0.3, true)!;
        // New words one at a time: never two in a row once there's anything else to show.
        const isNew = !sp.progress[q.card.id];
        if (day > 0 || k > 1) expect(isNew && prevNew).toBe(false);
        prevNew = isNew;
        recent = [...recent, q.card.id].slice(-5);
        counts.set(q.card.id, (counts.get(q.card.id) ?? 0) + 1);
        sp = answer(sp, q.card.id, k % 10 !== 9, t); // 90% right
      }
      expect(Math.max(...counts.values())).toBeLessThanOrEqual(8);
      distinctByDay.push(counts.size);
    }
    expect(distinctByDay[1]).toBeGreaterThanOrEqual(20);
    expect(stats(sp).learned).toBeGreaterThan(15);
  });

  it('never offers a word that also fits as a wrong answer (con permiso / perdón / disculpe)', () => {
    const sp = freshState().spanish;
    const find = (w: string) => BASE_DECK.find((c) => c.word === w)!;
    for (const [w, others] of [
      ['con permiso', ['disculpe', 'perdón', '¿mande?']],
      ['el boleto', ['la entrada']],
      ['está bien', ['bien', 'claro']]
    ] as const) {
      const card = find(w);
      for (const mode of ['word', 'cloze', 'reverse'] as const)
        for (let r = 0; r < 20; r++) {
          const q = buildQuestion(card, mode, BASE_DECK, () => (r + 0.5) / 20, contextsFor(card, sp)[0]);
          const wrong = q.options.filter((_, i) => i !== q.answerIndex).map((o) => o.toLowerCase());
          for (const o of others) {
            const other = find(o);
            expect(wrong).not.toContain(other.en.toLowerCase());
            expect(wrong).not.toContain(other.word.toLowerCase());
            expect(wrong).not.toContain(stripArticle(other.word).toLowerCase());
          }
        }
    }
  });

  it('"Confident" counts a word as learned and checks it again in about a week', () => {
    const now = 1_700_000_000_000;
    const id = BASE_DECK.find((c) => c.word === 'la playa')!.id;
    let sp = answer(freshState().spanish, id, true, now);
    sp = markConfident(sp, id, now);
    expect(sp.progress[id].box).toBe(5);
    expect(sp.progress[id].due).toBe(now + 7 * 86_400_000);
    expect(stats(sp, now)).toMatchObject({ learned: 1, learning: 0 });
    // Not before it's due…
    for (let k = 0; k < 30; k++) expect(pickCard(sp, now + k * 60_000)?.id).not.toBe(id);
    // …then it's tested like any other word.
    expect(pickCard(sp, now + 8 * 86_400_000)?.id).toBe(id);
  });

  it('"Skip" never shows a word again, until it\'s brought back in Settings', () => {
    const now = 1_700_000_000_000;
    const id = BASE_DECK.find((c) => c.word === 'gracias')!.id;
    let sp = answer(freshState().spanish, id, false, now); // due again in 2 minutes
    sp = setSkipped(sp, id);
    expect(skippedCards(sp).map((c) => c.id)).toEqual([id]);
    expect(stats(sp, now)).toMatchObject({ skipped: 1, learning: 0, total: BASE_DECK.length - 1 });
    for (let k = 0; k < 200; k++) expect(pickCard(sp, now + k * 600_000, [], true)?.id).not.toBe(id);
    sp = setSkipped(sp, id, false, now + 3600_000);
    expect(skippedCards(sp)).toEqual([]);
    expect(pickCard(sp, now + 3600_000)?.id).toBe(id);
  });

  it('words waiting a day (learned) never hold up new words', () => {
    const now = Date.now();
    const progress: ReturnType<typeof freshState>['spanish']['progress'] = {};
    BASE_DECK.slice(0, 30).forEach((c) => (progress[c.id] = { box: 3, due: now + 86_400_000, seen: 3, correct: 3, last: now }));
    const sp = { ...freshState().spanish, progress, recent: Array(20).fill(true) };
    expect(progress[pickCard(sp, now)!.id]).toBeUndefined();
    expect(stats(sp, now)).toMatchObject({ learned: 30, learning: 0 });
  });

  it('a learning step can move up once half its wait has passed', () => {
    const t = 50_000_000;
    const id = BASE_DECK[2].id;
    const sp = { ...freshState().spanish, progress: { [id]: { box: 2, due: t + 15 * 60_000, seen: 2, correct: 2, last: t } } };
    expect(answer(sp, id, true, t + 3 * 60_000).progress[id].box).toBe(2); // too soon: extra practice
    expect(answer(sp, id, true, t + 8 * 60_000).progress[id].box).toBe(3); // learned
  });

  it('says where the word stands after each answer', () => {
    const t = 1_000_000;
    const p = (box: number, due: number) => ({ box, due, seen: 1, correct: 1, last: t });
    expect(wordProgress(undefined, p(1, t + 120_000), true, t)).toMatchObject({ tone: 'new', text: expect.stringContaining('2 more right answers') });
    expect(wordProgress(p(1, t), p(2, t + 15 * 60_000), true, t)).toMatchObject({ tone: 'up', text: expect.stringContaining('1 more right answer to learn it') });
    expect(wordProgress(p(2, t), p(3, t + 86_400_000), true, t)).toMatchObject({ tone: 'learned', text: 'Learned! Next review tomorrow.' });
    expect(wordProgress(p(3, t), p(4, t + 3 * 86_400_000), true, t).text).toBe('Stronger. Next review in 3 days.');
    expect(wordProgress(p(4, t), p(1, t + 120_000), false, t)).toMatchObject({ tone: 'reset', text: expect.stringContaining('Back to the start') });
  });

  it('counts cards per day and keeps a streak', () => {
    const day = (d: number, h = 12) => new Date(2026, 10, 20 + d, h).getTime();
    let sp = freshState().spanish;
    const id = BASE_DECK[1].id;
    for (const d of [0, 1, 2]) for (let k = 0; k < 3; k++) sp = answer(sp, id, true, day(d, 9 + k));
    expect(todayCount(sp, day(2))).toBe(3);
    expect(streak(sp, day(2))).toBe(3);
    expect(streak(sp, day(3, 8))).toBe(3); // nothing yet today: yesterday still counts
    expect(todayCount(sp, day(3, 8))).toBe(0);
    expect(streak(sp, day(4))).toBe(0); // missed a whole day
    expect(migrate({ settings: {}, sessions: [], spanish: { progress: {} } }).spanish.daily).toEqual({});
  });

  it('never leaves the Spanish word in the English it shows (colectivo → shared van)', () => {
    const sp = freshState().spanish;
    const leaks: string[] = [];
    for (const card of BASE_DECK) {
      const bare = stripArticle(card.word).toLowerCase();
      const meaning = card.en.replace(/^(the|a|an|to)\s+/i, '').toLowerCase();
      if (bare === meaning) continue; // taxi, tortilla, pesos
      const re = new RegExp(`(^|[^\\p{L}])${bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?(?=[^\\p{L}]|$)`, 'u');
      for (const ctx of contextsFor(card, sp))
        for (const mode of ['word', 'cloze', 'sentence', 'reverse'] as const) {
          const q = buildQuestion(card, mode, BASE_DECK, () => 0.4, ctx);
          const shown = [q.promptLang === 'en' ? q.prompt : '', q.support ?? '', ...(q.optionsLang === 'en' ? q.options : [])];
          for (const t of shown) if (re.test(t)) leaks.push(`${card.word} (${mode}): ${t}`);
        }
    }
    expect(leaks).toEqual([]);
    expect(maskAnswer('The colectivo comes by every fifteen minutes.', BASE_DECK.find((c) => c.word === 'el colectivo')!)).toBe('The shared van comes by every fifteen minutes.');
    expect(maskAnswer('Colectivos are cheap.', BASE_DECK.find((c) => c.word === 'el colectivo')!)).toBe('Shared vans are cheap.');
    expect(maskAnswer('The bus goes to Playa del Carmen.', BASE_DECK.find((c) => c.word === 'la playa')!)).toBe('The bus goes to Playa del Carmen.');
  });

  it('deck is well-formed', () => {
    expect(BASE_DECK.length).toBeGreaterThan(100);
    expect(migrate({ settings: {}, sessions: [], spanish: { extraCards: [{ id: 'x' }], contexts: { a: [] }, stories: [{}] } }).spanish.extraCards).toEqual([]);
    expect(new Set(BASE_DECK.map((c) => c.word)).size).toBe(BASE_DECK.length);
  });

  it('builds a 4-option question with exactly one right answer', () => {
    const card = BASE_DECK.find((c) => c.word === '¿cuánto cuesta?')!;
    const q = buildQuestion(card, 'word', BASE_DECK, () => 0.3);
    expect(q.options).toHaveLength(4);
    expect(new Set(q.options).size).toBe(4);
    expect(q.options[q.answerIndex]).toBe(card.en);
    expect(q.highlight?.[1]).toBe('Cuánto cuesta');
  });

  it('highlights whole words inside sentences', () => {
    expect(findHighlight('¿Dónde está la parada del colectivo?', 'la parada')?.[1]).toBe('la parada');
    expect(findHighlight('Jala hacia el pecho.', 'jalar')).toBeNull();
    expect(findHighlight('Quiero ir a la playa.', 'ya')).toBeNull();
    expect(findHighlight('¿Cuánto cuesta la membresía?', '¿cuánto?')?.[1]).toBe('Cuánto');
  });

  it('every built-in card has a memory hook except a couple', () => {
    expect(BASE_DECK.filter((c) => !c.hook).length).toBeLessThanOrEqual(3);
  });

  it('every built-in sentence contains its own word (so fill-in-the-blank works)', () => {
    const missing = BASE_DECK.filter((c) => !findHighlight(c.es, c.word)).map((c) => c.word);
    expect(missing).toEqual([]);
    expect(new Set(BASE_DECK.map((c) => c.id)).size).toBe(BASE_DECK.length);
  });

  it('starts with everyday basics, then trip essentials; niche trip words come last', () => {
    const order = BASE_DECK.map((c) => c.word);
    for (const w of ['yo', 'tú', 'usted', 'quisiera', 'qué', 'la almohada']) expect(order.indexOf(w)).toBeLessThan(order.indexOf('el taxi'));
    expect(order).toContain('la cuenta');
    for (const w of NICHE_FOR_NOW) expect(BASE_DECK.find((c) => c.word === w)!.level).toBe(3);
  });

  it('shows a word in different sentences on later reviews', () => {
    const sp = freshState().spanish;
    const card = BASE_DECK.find((c) => c.word === 'la habitación')!;
    const ctx = contextsFor(card, sp);
    expect(ctx.length).toBeGreaterThan(1);
    expect(ctx[0].es).toBe(card.es);
  });

  it('fill-in-the-blank uses the sentence\'s own form and Spanish options', () => {
    const card = BASE_DECK.find((c) => c.word === 'el cambio')!;
    const q = buildQuestion(card, 'cloze', BASE_DECK, () => 0.4);
    expect(q.mode).toBe('cloze');
    expect(q.options[q.answerIndex]).toBe('cambio');
    expect(q.options.every((o) => !/^(el|la) /.test(o))).toBe(true);
    expect(q.optionsLang).toBe('es');
    expect(q.support).toBe(card.sentenceEn);
  });

  it('never shows the right answer twice, even with a sentence borrowed from another card', () => {
    const sp = freshState().spanish;
    const aqui = BASE_DECK.find((c) => c.word === 'aquí')!;
    const ctx = contextsFor(aqui, sp).find((c) => c.es === '¿Está lejos de aquí?')!;
    expect(ctx).toBeTruthy();
    for (let k = 0; k < 30; k++) {
      const q = buildQuestion(aqui, 'sentence', BASE_DECK, Math.random, ctx);
      expect(new Set(q.options).size).toBe(4);
      expect(q.options.filter((o) => o === ctx.en)).toHaveLength(1);
    }
    const cuarto = BASE_DECK.find((c) => c.word === 'el cuarto')!;
    for (let k = 0; k < 30; k++) expect(buildQuestion(cuarto, 'reverse', BASE_DECK).options).not.toContain('la habitación');
  });

  it("fill-in-the-blank's English hint never shows the Spanish answer", () => {
    const col = BASE_DECK.find((c) => c.word === 'el colectivo')!;
    expect(maskAnswer('The colectivo costs forty pesos.', col)).toBe('The shared van costs forty pesos.');
    const cen = BASE_DECK.find((c) => c.word === 'el cenote')!;
    expect(maskAnswer('How much is entry to the cenote?', cen)).not.toMatch(/cenote/i);
    const taxi = BASE_DECK.find((c) => c.word === 'el taxi')!;
    expect(maskAnswer('Where can I get a taxi?', taxi)).toBe('Where can I get a taxi?'); // same word in English
    const q = buildQuestion(col, 'cloze', BASE_DECK, Math.random, { es: 'El colectivo cuesta cuarenta pesos.', en: 'The colectivo costs forty pesos.' });
    expect(q.support).not.toMatch(/colectivo/i);
  });

  it('a right answer after the hint does not move the card up', () => {
    let sp = freshState().spanish;
    const id = BASE_DECK[0].id;
    sp = answer(sp, id, true, 0);
    sp = answer(sp, id, true, 1, true);
    expect(sp.progress[id].box).toBe(1);
  });

  it('"Not sure" holds the word at its step and brings it back soon as just the word, with look-alike choices', () => {
    let sp = freshState().spanish;
    const card = BASE_DECK.find((c) => c.word === 'claro')!;
    const t0 = 5_000_000_000;
    sp = answer(sp, card.id, true, t0); // new word, right: step 1
    const before = sp.progress[card.id];
    const t1 = t0 + 3 * 60_000;
    const q1 = nextQuestion(sp, t1, [], () => 0.3, true)!;
    expect(q1.card.id).toBe(card.id);
    const asked = { mode: q1.mode, sentence: q1.context.es };
    const after = answer(sp, card.id, true, t1, false, asked);
    expect(after.progress[card.id].box).toBe(2);
    // He wasn't sure: it stays at step 1, comes back in ~2 min, and the answer can be undone.
    sp = markUnsure(after, card.id, before, t1);
    expect(sp.progress[card.id]).toMatchObject({ box: 1, unsure: true });
    expect(sp.progress[card.id].due - t1).toBe(2 * 60_000);
    expect(unmarkUnsure(sp, card.id, after.progress[card.id]).progress[card.id]).toEqual(after.progress[card.id]);
    // Next time: just the word, no sentence, wrong answers that look like it (claro → caro…).
    const t2 = t1 + 2 * 60_000 + 1;
    const q2 = nextQuestion(sp, t2, [], () => 0.3, true)!;
    expect(q2.card.id).toBe(card.id);
    expect(q2.mode).toBe('lookalike');
    expect(q2.context.es).toBe('');
    expect(q2.options).toHaveLength(4);
    expect(new Set(q2.options).size).toBe(4);
    const alikes = lookalikesFor(card, sp).map((a) => (q2.optionsLang === 'es' ? a.es : a.en));
    expect(q2.options.filter((o) => alikes.includes(o)).length).toBeGreaterThanOrEqual(2);
    expect(q2.explain).toMatch(/mix up with/);
    // Getting it moves it up and clears "not sure".
    sp = answer(sp, card.id, true, t2, false, { mode: q2.mode });
    expect(sp.progress[card.id].box).toBe(2);
    expect(sp.progress[card.id].unsure).toBeUndefined();
    expect(sp.progress[card.id].alikeDone).toBe(true);
  });

  it('the last step before "learned" is a look-alike check, once per time through', () => {
    let sp = freshState().spanish;
    const card = BASE_DECK.find((c) => c.word === 'la cuenta')!;
    const t0 = 5_000_000_000;
    sp.progress[card.id] = { box: LEARNED_BOX - 1, due: t0, seen: 2, correct: 2, last: t0 - 20 * 60_000 };
    const q = nextQuestion(sp, t0 + 1, [], () => 0.3, true)!;
    expect(q.card.id).toBe(card.id);
    expect(q.mode).toBe('lookalike');
    // A miss sends it back; when it reaches the last step again, the check comes round again.
    sp = answer(sp, card.id, false, t0 + 1, false, { mode: q.mode });
    expect(sp.progress[card.id].box).toBe(1);
    sp.progress[card.id] = { ...sp.progress[card.id], box: LEARNED_BOX - 1, due: t0 + 10 };
    expect(nextQuestion(sp, t0 + 20, [], () => 0.3, true)!.mode).toBe('lookalike');
    // Pass it, and it's learned.
    sp = answer(sp, card.id, true, t0 + 20, false, { mode: 'lookalike' });
    expect(sp.progress[card.id].box).toBe(LEARNED_BOX);
  });

  it('Claude look-alikes: real different words only, never the word itself or a same-meaning word', () => {
    const sp = freshState().spanish;
    const card = BASE_DECK.find((c) => c.word === 'claro')!;
    const out = cleanLookalikes(
      [{ word: 'claro', lookalikes: [{ es: 'caro', en: 'expensive' }, { es: 'Claro', en: 'sure' }, { es: 'claro que sí', en: 'of course' }, { es: 'el clavo', en: 'the nail' }, { es: 'el carro', en: 'the car' }, { es: 'caro', en: 'pricey' }] }],
      sp
    );
    expect(out[card.id].map((x) => x.es)).toEqual(['caro', 'el clavo', 'el carro']);
    const q = nextQuestion({ ...sp, lookalikes: out, progress: { [card.id]: { box: 1, due: 0, seen: 1, correct: 1, last: 0, unsure: true } } }, 1, [], () => 0.3, true)!;
    expect(q.mode).toBe('lookalike');
    expect(q.explain).toMatch(/el clavo/);
  });

  it('never shows the same sentence twice, for any word; word-only questions fill in when sentences run out', () => {
    let sp = freshState().spanish;
    const start = new Date(2026, 11, 1, 20, 0).getTime();
    const seen = new Set<string>();
    let recent: string[] = [];
    let wordOnly = 0;
    let total = 0;
    for (let day = 0; day < 10; day++)
      for (let k = 0; k < 60; k++) {
        const t = start + day * 86_400_000 + k * 15_000;
        const q = nextQuestion(sp, t, recent, () => 0.4, true)!;
        total++;
        if (q.context.es) {
          const n = normSentence(q.context.es);
          expect(seen.has(n), `repeated: ${q.context.es}`).toBe(false);
          seen.add(n);
        } else wordOnly++;
        recent = [...recent, q.card.id].slice(-5);
        sp = answer(sp, q.card.id, k % 8 !== 7, t, false, { mode: q.mode, sentence: q.context.es });
      }
    expect(seen.size).toBe(sp.usedSentences.length);
    // Without Claude topping up sentences, the deck runs dry for some words; the rest of the
    // questions are word-only rather than repeats.
    expect(wordOnly).toBeGreaterThan(0);
    expect(wordOnly).toBeLessThan(total);
    // A new word's own sentence is kept for its introduction rather than spent on another word.
    const unseen = BASE_DECK.filter((c) => !sp.progress[c.id]);
    expect(unseen.length).toBeGreaterThan(0);
    expect(unseen.filter((c) => sp.usedSentences.includes(normSentence(c.es)))).toHaveLength(0);
    // Those running dry (and the next new words) are what Claude is asked to write sentences for.
    const need = needSentences(sp, 25);
    expect(need.length).toBe(25);
    expect(need.every((c) => !sp.progress[c.id] || freshContexts(c, sp).length < 2)).toBe(true);
  });

  it("Claude's new sentences and cards never bring back a sentence he's had", () => {
    const sp0 = freshState().spanish;
    const card = BASE_DECK.find((c) => c.word === 'la habitación')!;
    const sp = { ...sp0, usedSentences: [normSentence('La habitación es grande.')] };
    const ctx = cleanContexts([{ word: 'la habitación', sentences: [{ es: 'La habitación es grande.', en: 'The room is big.' }, { es: '¿La habitación tiene baño?', en: 'Does the room have a bathroom?' }] }], sp);
    expect(ctx[card.id].map((c) => c.es)).toEqual(['¿La habitación tiene baño?']);
    expect(freshContexts(card, { ...sp, contexts: ctx }).some((c) => c.es === '¿La habitación tiene baño?')).toBe(true);
    expect(cleanNewCards([{ word: 'grande', en: 'big', es: 'La habitación es grande.', sentence_en: 'The room is big.', level: 1 }], sp)).toHaveLength(0);
  });

  it('look-alikes are introduced one at a time (quisiera waits until quiero is solid)', () => {
    const byWord = (w: string) => BASE_DECK.find((c) => c.word === w)!;
    expect(tooAlike(byWord('quiero'), byWord('quisiera'))).toBe(true);
    expect(tooAlike(byWord('quiero'), byWord('quieres'))).toBe(true);
    expect(tooAlike(byWord('qué'), byWord('cuál'))).toBe(true);
    expect(tooAlike(byWord('por qué'), byWord('porque'))).toBe(true);
    expect(tooAlike(byWord('quiero'), byWord('la almohada'))).toBe(false);
    // Simulate a couple of weeks of practice: a new word never looks like one still being learned.
    let sp = freshState().spanish;
    const t0 = new Date(2026, 11, 1, 20, 0).getTime();
    let recent: string[] = [];
    for (let day = 0; day < 14; day++)
      for (let k = 0; k < 50; k++) {
        const t = t0 + day * 86_400_000 + k * 20_000;
        const q = nextQuestion(sp, t, recent, () => 0.4, true)!;
        if (!sp.progress[q.card.id]) {
          const learning = Object.entries(sp.progress).filter(([, p]) => p.box >= 1 && p.box < LEARNED_BOX).map(([id]) => BASE_DECK.find((c) => c.id === id)).filter(Boolean);
          const clash = learning.find((l) => tooAlike(q.card, l!));
          expect(clash, `${q.card.word} introduced while learning ${clash?.word}`).toBeUndefined();
        }
        recent = [...recent, q.card.id].slice(-5);
        sp = answer(sp, q.card.id, k % 7 !== 6, t, false, { mode: q.mode, sentence: q.context.es });
      }
  });

  it('grammar notes: pronouns first, question words once he knows a few', () => {
    let sp = freshState().spanish;
    expect(lessonDue(sp)?.id).toBe('pronouns');
    sp = markLesson(sp, 'pronouns');
    expect(lessonDue(sp)).toBeNull();
    for (const w of ['qué', 'quién', 'dónde']) sp = { ...sp, progress: { ...sp.progress, [BASE_DECK.find((c) => c.word === w)!.id]: { box: 3, due: 0, seen: 4, correct: 4, last: 0 } } };
    expect(lessonDue(sp)?.id).toBe('questions');
    expect(lessonDue(markLesson(sp, 'questions'))).toBeNull();
  });

  it('"which form fits?" uses the pronoun in the sentence to decide (only after the note)', () => {
    const quieres = BASE_DECK.find((c) => c.word === 'quieres')!;
    const base = freshState().spanish;
    const ctx = { es: '¿Tú quieres ir a la playa?', en: 'Do you want to go to the beach?' };
    expect(contrastQuestion(quieres, ctx, base)).toBeNull(); // note not seen yet
    const sp = markLesson(base, 'pronouns');
    const q = contrastQuestion(quieres, ctx, sp, () => 0.3)!;
    expect(q.mode).toBe('cloze');
    expect(q.options[q.answerIndex]).toBe('quieres');
    expect(q.options).toHaveLength(4);
    expect(new Set(q.options).size).toBe(4);
    expect(q.options.every((o) => ['quiero', 'quieres', 'quiere', 'queremos', 'quieren'].includes(o))).toBe(true);
    expect(q.explain).toMatch(/tú → quieres/);
    // No pronoun (several forms would fit), or a pronoun for someone else: no such question.
    expect(contrastQuestion(quieres, { es: '¿Quieres ir a la playa?', en: 'Do you want to go to the beach?' }, sp)).toBeNull();
    expect(contrastQuestion(quieres, { es: 'Yo sé que tú quieres ir.', en: 'I know you want to go.' }, sp)).toBeNull();
    // Question words, after their note: the other question words are the choices.
    const cuando = BASE_DECK.find((c) => c.word === 'cuándo')!;
    const qq = contrastQuestion(cuando, { es: cuando.es, en: cuando.sentenceEn }, markLesson(sp, 'questions'), () => 0.3)!;
    expect(qq.options[qq.answerIndex]).toBe('Cuándo');
    expect(qq.options.every((o) => ['qué', 'quién', 'cuál', 'cuándo', 'cuánto', 'cómo', 'dónde', 'por qué'].includes(o.toLowerCase()))).toBe(true);
    // Every pronoun-bearing deck sentence for a verb form makes a sound question.
    for (const c of BASE_DECK) {
      const cq = contrastQuestion(c, { es: c.es, en: c.sentenceEn }, markLesson(sp, 'questions'), () => 0.5);
      if (!cq) continue;
      expect(new Set(cq.options.map((o) => o.toLowerCase())).size, c.word).toBe(4);
      expect(cq.options[cq.answerIndex].toLowerCase()).toBe(c.word.replace(/[¿?]/g, ''));
    }
  });

  it('re-aims an existing deck at everyday Spanish once', () => {
    const cenote = BASE_DECK.find((c) => c.word === 'el cenote')!;
    const ruinas = BASE_DECK.find((c) => c.word === 'las ruinas')!;
    const taxi = BASE_DECK.find((c) => c.word === 'el taxi')!;
    const old = {
      settings: { spanishFocus: OLD_SPANISH_FOCUS },
      sessions: [],
      spanish: {
        progress: { [cenote.id]: { box: 1, due: 0, seen: 2, correct: 1, last: 0 }, [ruinas.id]: { box: 4, due: 9e12, seen: 6, correct: 6, last: 0 }, [taxi.id]: { box: 2, due: 9e12, seen: 2, correct: 2, last: 0 } },
        extraCards: [],
        contexts: { [taxi.id]: [{ es: 'Regateo con el taxi.', en: 'I haggle with the taxi.' }] },
        stories: [{ id: 'a', es: 'x', en: 'x', question: 'q', options: ['a', 'b', 'c', 'd'], answerIndex: 0, gloss: [], createdAt: '' }, { id: 'b', es: 'y', en: 'y', question: 'q', options: ['a', 'b', 'c', 'd'], answerIndex: 0, gloss: [], createdAt: '', seenAt: '2026-12-01' }]
      }
    };
    const m = migrate(old);
    expect(m.settings.spanishFocus).toBe(DEFAULT_SPANISH_FOCUS);
    expect(m.spanish.progress[cenote.id]).toMatchObject({ skipped: true, skipReason: 'niche' });
    expect(m.spanish.progress[ruinas.id].skipped).toBeUndefined(); // learned already: kept
    expect(m.spanish.progress[taxi.id].skipped).toBeUndefined();
    expect(m.spanish.contexts[taxi.id]).toHaveLength(1);
    expect(m.spanish.stories.map((x) => x.id)).toEqual(['b']);
    expect(m.spanish.refocused).toBe(true);
    // Once only: bringing a word back sticks, and an edited focus is left alone.
    const back = setSkipped(m.spanish, cenote.id, false);
    expect(back.progress[cenote.id].skipReason).toBeUndefined();
    expect(migrate({ ...m, spanish: back }).spanish.progress[cenote.id].skipped).toBeUndefined();
    expect(migrate({ ...old, settings: { spanishFocus: 'My own words' } }).settings.spanishFocus).toBe('My own words');
    // And the next new words are the basics.
    const next = nextQuestion(markLesson(m.spanish, 'pronouns'), Date.now(), [], () => 0.4, true)!;
    expect(m.spanish.progress[next.card.id]).toBeUndefined();
    expect(BASE_DECK.findIndex((c) => c.id === next.card.id)).toBeLessThan(BASE_DECK.findIndex((c) => c.word === '¿cuánto cuesta?'));
  });

  it('options never give the answer away with question marks', () => {
    expect(evenOut(['¿cuánto cuesta?', 'la cuenta', 'el cuarto', 'cincuenta'])).toEqual(['cuánto cuesta', 'la cuenta', 'el cuarto', 'cincuenta']);
    expect(evenOut(['how much is it?', 'the check', 'fifty', 'the room'])).toEqual(['how much is it', 'the check', 'fifty', 'the room']);
    expect(evenOut(['¿dónde está?', '¿qué hora es?', '¿cuánto cuesta?', '¿puede repetir?'])).toEqual(['¿dónde está?', '¿qué hora es?', '¿cuánto cuesta?', '¿puede repetir?']);
    expect(evenOut(['congratulations!', 'now', 'sunscreen', 'downtown'])).toEqual(['congratulations', 'now', 'sunscreen', 'downtown']);
    // Every card, every kind of question: the options are all questions or none are.
    const sp = freshState().spanish;
    const pool = BASE_DECK;
    let rand = 1;
    const r = () => ((rand = (rand * 16807) % 2147483647) / 2147483647);
    for (const card of pool)
      for (const mode of ['word', 'cloze', 'sentence', 'reverse', 'lookalike'] as const)
        for (const toEnglish of [true, false]) {
          const q = buildQuestion(card, mode, pool, r, undefined, lookalikesFor(card, sp), toEnglish);
          const qs = q.options.filter((o) => /[¿?]/.test(o)).length;
          expect(qs === 0 || qs === q.options.length, `${card.word} ${mode}: ${q.options.join(' / ')}`).toBe(true);
          const ex = q.options.filter((o) => /[¡!]/.test(o)).length;
          expect(ex === 0 || ex === q.options.length, `${card.word} ${mode}: ${q.options.join(' / ')}`).toBe(true);
          // No option is the only one with an article (el tren next to tres, cien, bien).
          if (mode === 'lookalike') {
            const re = toEnglish ? /^(the|a|an)\s/i : /^(el|la|los|las|un|una)\s/i;
            const art = q.options.filter((o) => re.test(o)).length;
            expect(art === 0 || art >= 2, `${card.word} ${mode}: ${q.options.join(' / ')}`).toBe(true);
          }
          // A wrong option that's already in the sentence is no real choice.
          if (q.mode === 'cloze' && q.highlight) for (const o of q.options) if (o !== q.options[q.answerIndex]) expect(findHighlight(`${q.highlight[0]} … ${q.highlight[2]}`, o), `${card.word}: ${o}`).toBeNull();
          expect(q.options[q.answerIndex]).toBeDefined();
          expect(new Set(q.options).size, `${card.word} ${mode} ${toEnglish}: ${q.options.join(" / ")}`).toBe(4);
        }
  });

  it('a word inside a name is not that word (Playa del Carmen is not "the beach")', () => {
    const sp = freshState().spanish;
    const playa = BASE_DECK.find((c) => c.word === 'la playa')!;
    expect(contextsFor(playa, sp).map((c) => c.es)).not.toContain('El camión va a Playa del Carmen.');
    expect(usesWord('Playa del Carmen es bonita.', 'la playa')).toBe(true); // first word: can't tell, allowed
    expect(usesWord('Vamos a la playa.', 'la playa')).toBe(true);
    expect(usesWord('El camión va a Playa del Carmen.', 'la playa')).toBe(false);
    expect(cleanContexts([{ word: 'la playa', sentences: [{ es: 'Vivo cerca de Playa del Carmen.', en: 'I live near Playa del Carmen.' }] }], sp)[playa.id] ?? []).toHaveLength(0);
  });

  it('a sentence that just rewords a recent one counts as seen (no endless "go straight, then turn left")', () => {
    expect(sameSituation('siga derecho y luego gire a la izquierda', 'siga derecho dos cuadras y gire a la izquierda', 'la cuadra')).toBe(true);
    expect(sameSituation('en la esquina gire a la izquierda', 'siga derecho y luego gire a la izquierda', 'la esquina')).toBe(true);
    expect(sameSituation('la farmacia está a la izquierda', 'el baño está a la izquierda', 'a la izquierda')).toBe(false);
    expect(sameSituation('quiero una toalla para la playa', 'quiero ir a la playa', 'la toalla')).toBe(false);
    expect(sameSituation('la cuenta por favor', 'un café por favor', 'la cuenta')).toBe(false);
    // Deck sentences are almost all their own situations.
    let alike = 0;
    for (const a of BASE_DECK) for (const b of BASE_DECK) if (a.id < b.id && sameSituation(normSentence(a.es), normSentence(b.es), a.word)) alike++;
    expect(alike).toBeLessThanOrEqual(2);

    const sp0 = freshState().spanish;
    const esquina = BASE_DECK.find((c) => c.word === 'la esquina')!;
    const izq = BASE_DECK.find((c) => c.word === 'a la izquierda')!;
    const derecho = BASE_DECK.find((c) => c.word === 'derecho')!;
    // Claude sends three route sentences in one batch: only the first of the same situation is kept.
    const ctx = cleanContexts(
      [
        { word: 'a la izquierda', sentences: [{ es: 'Siga derecho y luego gire a la izquierda.', en: 'Go straight, then turn left.' }, { es: 'Mi hotel está a la izquierda de la playa.', en: 'My hotel is to the left of the beach.' }] },
        { word: 'la esquina', sentences: [{ es: 'En la esquina, siga derecho y gire a la izquierda.', en: 'At the corner, go straight and turn left.' }, { es: 'Hay una tienda en la esquina.', en: 'There is a shop on the corner.' }] },
        { word: 'derecho', sentences: [{ es: 'Siga derecho y gire a la izquierda.', en: 'Go straight and turn left.' }, { es: 'El taxi va derecho al aeropuerto.', en: 'The taxi goes straight to the airport.' }] }
      ],
      sp0
    );
    expect(ctx[izq.id].map((c) => c.es)).toEqual(['Siga derecho y luego gire a la izquierda.', 'Mi hotel está a la izquierda de la playa.']);
    expect(ctx[esquina.id].map((c) => c.es)).toEqual(['Hay una tienda en la esquina.']);
    expect(ctx[derecho.id].map((c) => c.es)).toEqual(['El taxi va derecho al aeropuerto.']);
    // And once a route sentence has been shown, another word's reworded route sentence is skipped.
    const sp = { ...sp0, contexts: { [esquina.id]: [{ es: 'En la esquina, gire a la izquierda.', en: 'At the corner, turn left.' }] }, usedSentences: [normSentence('Siga derecho y luego gire a la izquierda.')], progress: { [esquina.id]: { box: 1, due: 0, seen: 1, correct: 1, last: 0 } } };
    expect(freshContexts(esquina, sp).map((c) => c.es)).not.toContain('En la esquina, gire a la izquierda.');
  });

  it('only keeps well-formed stories', () => {
    const ok = { es: 'Mi amigo va al gimnasio. Levanta pesas.', en: 'My friend goes to the gym. He lifts weights.', question: 'What does he lift?', options: ['Weights', 'A dog', 'Water', 'A car'], answer_index: 0, new_words: [] };
    expect(cleanStories([ok, { ...ok, answer_index: 7 }, { ...ok, options: ['a', 'a', 'b', 'c'] }])).toHaveLength(1);
  });

  it('brings missed cards back and only adds new words when doing well', () => {
    let sp = freshState().spanish;
    const t0 = 1_000_000;
    const first = pickCard(sp, t0)!;
    sp = answer(sp, first.id, false, t0);
    expect(sp.progress[first.id].box).toBe(1);
    // not due yet → next pick is a new card
    expect(pickCard(sp, t0 + 1000, first.id)!.id).not.toBe(first.id);
    // after 2 minutes it's due again
    expect(pickCard(sp, t0 + 3 * 60_000)!.id).toBe(first.id);
    // poor accuracy lowers how many words are in learning at once
    for (let i = 0; i < 10; i++) sp = answer(sp, BASE_DECK[i].id, i % 3 === 0, t0);
    expect(stats(sp, t0).learning).toBeGreaterThan(0);
    expect(nextQuestion(sp, t0)).not.toBeNull();
  });
});

import { explainApiError } from './claude';
describe('API errors in plain words', () => {
  it('names the usual problems', () => {
    expect(explainApiError(401, 'invalid x-api-key')).toMatch(/API key not accepted/);
    expect(explainApiError(400, 'Your credit balance is too low to access the Anthropic API.')).toMatch(/no API credit/);
    expect(explainApiError(404, 'model: claude-x')).toMatch(/wasn't found/);
    expect(explainApiError(529, 'Overloaded')).toMatch(/busy/);
  });
});
