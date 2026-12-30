import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { requestCards, requestContexts, requestLookalikes, requestNicheSort, requestPlan, requestStories } from './claude';
import { budgetSeconds, buildBuiltinPlan, closeStale, estimateSeconds, fillToTime, fitToTime, planMatches, scheduleTarget, startSession, toStraightSets, workoutTime } from './planner';
import { activeCards, freshContexts, LEARNED_BOX, needSentences, setSkipped, stats } from './srs';
import { NoteSetupError, sendNote, unsent } from './notes';
import { loadState, requestPersistence, saveState } from './storage';
import type { AppState, Note, Plan } from './types';
import { uid } from './util';

/** Whether a workout is in progress (read by the update check, which must not reload mid-workout). */
export let workoutRunning = false;

interface Store {
  state: AppState;
  update: (fn: (s: AppState) => AppState) => void;
  coachBusy: boolean;
  /** Ask Claude for a plan. `force` replaces even a Claude plan that hasn't been started. */
  refreshPlan: (force?: boolean) => Promise<void>;
  startWorkout: (plan: Plan) => void;
  /** Saves the active workout. Returns its id, or null if nothing was logged (then it's discarded). */
  finishWorkout: () => string | null;
  discardWorkout: () => void;
  /** Ask Claude for more cards, sentences and stories if they're running low (online only, throttled). */
  topUpSpanish: () => Promise<void>;
  /** Re-target the plan to the schedule (after changing training days). */
  ensureSchedule: () => boolean;
  /** Save a note on the phone now; it's sent to GitHub once there's a connection. */
  addNote: (text: string, extra?: Pick<Note, 'where' | 'sessionId'>) => void;
  deleteNote: (id: string) => void;
  /** Try sending waiting notes now. */
  syncNotes: (force?: boolean) => Promise<void>;
}

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore outside provider');
  return s;
}

const AUTO_EVERY_MS = 10 * 60_000;

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState | null>(null);
  const ref = useRef<AppState | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const busyRef = useRef(false);
  const [coachBusy, setCoachBusy] = useState(false);
  const lastAuto = useRef(0);
  const lastCards = useRef(0);
  const lastSentences = useRef(0);
  const sorting = useRef(false);
  const lastSort = useRef(0);
  const notesBusy = useRef(false);
  /** token+repo that last failed setup: don't keep retrying it until it changes. */
  const badNoteSetup = useRef<string | null>(null);

  const commit = useCallback((next: AppState) => {
    ref.current = next;
    workoutRunning = !!next.active;
    setState(next);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void saveState(next), 250);
  }, []);

  const update = useCallback(
    (fn: (s: AppState) => AppState) => {
      if (ref.current) commit(fn(ref.current));
    },
    [commit]
  );

  // Keep the Spanish side stocked while online: new words, more example sentences, look-alikes, mini-stories.
  const topUpSpanish = useCallback(async () => {
    const s = ref.current;
    if (!s || !s.settings.apiKey || !navigator.onLine) return;
    // Once: Claude sorts out his Claude-made words that are too specific for now (seasickness…).
    if (!s.spanish.extrasSorted && !sorting.current && Date.now() - lastSort.current > 10 * 60_000) {
      sorting.current = true;
      lastSort.current = Date.now();
      const todo = s.spanish.extraCards.filter((c) => !s.spanish.progress[c.id]?.skipped && (s.spanish.progress[c.id]?.box ?? 0) < LEARNED_BOX);
      requestNicheSort(s, todo)
        .then((ids) =>
          update((cur) => {
            let sp = cur.spanish;
            for (const id of ids) sp = setSkipped(sp, id, true, Date.now(), 'niche');
            return { ...cur, spanish: { ...sp, extrasSorted: true } };
          })
        )
        .catch(() => {})
        .finally(() => (sorting.current = false));
    }
    const now = Date.now();
    // Called after every answer: cheap way out first.
    if (now - lastCards.current < 10 * 60_000 && now - lastSentences.current < 3 * 60_000) return;
    const st = stats(s.spanish);
    const cards = activeCards(s.spanish);
    const met = cards.filter((c) => (s.spanish.progress[c.id]?.box ?? 0) >= 1);
    const upcoming = cards.filter((c) => !s.spanish.progress[c.id]).sort((a, b) => a.level - b.level).slice(0, 8);
    // Words down to their last unused sentence (no sentence is ever repeated), and words with no look-alikes yet.
    const thin = needSentences(s.spanish, 25);
    const dry = thin.some((c) => s.spanish.progress[c.id] && freshContexts(c, s.spanish).length === 0);
    const noAlikes = [...met, ...upcoming].filter((c) => !s.spanish.lookalikes?.[c.id]).slice(0, 25);
    const jobs: Promise<void>[] = [];
    // Sentences: every 10 min while words are running low, every 3 min once one has run out.
    if (thin.length && now - lastSentences.current >= (dry ? 3 * 60_000 : 10 * 60_000)) {
      lastSentences.current = now;
      jobs.push(
        requestContexts(s, thin).then((contexts) => update((cur) => ({ ...cur, spanish: { ...cur.spanish, contexts: { ...cur.spanish.contexts, ...contexts } } })))
      );
    }
    // The rest: every few hours normally; sooner when running out of new words, stories or look-alikes.
    const low = st.unseen < 6 || (st.storiesWaiting === 0 && st.seen >= 5) || noAlikes.length >= 6;
    if (now - lastCards.current >= (low ? 10 * 60_000 : 3 * 3600_000)) {
      lastCards.current = now;
      if (st.unseen < 12)
        jobs.push(
          requestCards(s).then((cards) => {
            if (cards.length) update((cur) => ({ ...cur, spanish: { ...cur.spanish, extraCards: [...cur.spanish.extraCards, ...cards] } }));
          })
        );
      if (st.storiesWaiting < 3 && st.seen >= 5)
        jobs.push(
          requestStories(s).then((stories) => {
            if (stories.length) update((cur) => ({ ...cur, spanish: { ...cur.spanish, stories: [...cur.spanish.stories, ...stories].slice(-40) } }));
          })
        );
      if (noAlikes.length)
        jobs.push(
          requestLookalikes(s, noAlikes).then((lookalikes) => update((cur) => ({ ...cur, spanish: { ...cur.spanish, lookalikes: { ...cur.spanish.lookalikes, ...lookalikes } } })))
        );
    }
    await Promise.allSettled(jobs);
  }, [update]);

  const refreshPlan = useCallback(
    async (force = false) => {
      const s = ref.current;
      if (!s || busyRef.current || s.active) return;
      if (!s.settings.apiKey) {
        if (force) update((cur) => (cur.active ? cur : { ...cur, plan: buildBuiltinPlan(cur) }));
        return;
      }
      if (!navigator.onLine) return;
      if (!force && s.plan && s.plan.source === 'claude') {
        void topUpSpanish();
        return;
      }
      const planIdAtStart = s.plan?.id ?? null;
      busyRef.current = true;
      setCoachBusy(true);
      try {
        const { plan, assessment } = await requestPlan(s, { target: scheduleTarget(s) });
        update((cur) => {
          // Don't swap the plan out from under a workout that started meanwhile.
          if (cur.active || (cur.plan?.id ?? null) !== planIdAtStart) return { ...cur, claude: { lastError: null, lastSuccess: new Date().toISOString() } };
          return {
            ...cur,
            plan,
            assessment: assessment ?? cur.assessment,
            claude: { lastError: null, lastSuccess: new Date().toISOString() }
          };
        });
        void topUpSpanish();
      } catch (e) {
        update((cur) => ({ ...cur, claude: { ...cur.claude, lastError: (e as Error).message || 'Something went wrong' } }));
      } finally {
        busyRef.current = false;
        setCoachBusy(false);
      }
    },
    [update, topUpSpanish]
  );

  const syncNotes = useCallback(async (force = false) => {
    const s = ref.current;
    if (!s || notesBusy.current || !navigator.onLine) return;
    if (force) badNoteSetup.current = null;
    const key = `${s.settings.githubToken.trim()}|${s.settings.githubRepo.trim()}`;
    if (!s.settings.githubToken.trim() || badNoteSetup.current === key) return;
    const todo = unsent(s.notes);
    if (!todo.length) return;
    notesBusy.current = true;
    const mark = (id: string, patch: Partial<Note>) =>
      update((cur) => ({ ...cur, notes: cur.notes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }));
    try {
      for (const n of todo) {
        if (!ref.current?.notes.some((x) => x.id === n.id && !x.sentAt)) continue; // deleted or sent meanwhile
        try {
          const url = await sendNote(n, s.settings);
          mark(n.id, { sentAt: new Date().toISOString(), url, error: undefined });
        } catch (e) {
          if (e instanceof NoteSetupError) {
            badNoteSetup.current = key;
            mark(n.id, { error: e.message });
          }
          break; // offline or a setup problem: try again later
        }
      }
    } finally {
      notesBusy.current = false;
    }
  }, [update]);

  const addNote = useCallback(
    (text: string, extra: Pick<Note, 'where' | 'sessionId'> = {}) => {
      const t = text.trim();
      if (!t) return;
      update((cur) => ({ ...cur, notes: [...cur.notes, { id: uid(), text: t, at: new Date().toISOString(), ...extra }] }));
      void syncNotes();
    },
    [update, syncNotes]
  );

  const deleteNote = useCallback((id: string) => update((cur) => ({ ...cur, notes: cur.notes.filter((n) => n.id !== id) })), [update]);

  // Waiting notes: keep trying every minute while the app is open.
  useEffect(() => {
    const t = window.setInterval(() => void syncNotes(), 60_000);
    return () => window.clearInterval(t);
  }, [syncNotes]);

  /** If the saved plan is for a different day of the schedule (new week, missed days, changed training days), replace it. */
  const ensureSchedule = useCallback((): boolean => {
    const s = ref.current;
    if (!s || s.active) return false;
    const target = scheduleTarget(s);
    if (planMatches(s.plan, target)) {
      // Same workout, just a day later (a missed day): keep his plan, move the date.
      if (s.plan && s.plan.plannedDate !== target.date) commit({ ...s, plan: { ...s.plan, plannedDate: target.date } });
      return false;
    }
    commit({ ...s, plan: buildBuiltinPlan(s, target) });
    return true;
  }, [commit]);

  // Load saved data once.
  useEffect(() => {
    void requestPersistence();
    loadState().then((loaded) => {
      const s = closeStale(loaded);
      let ready = !s.plan && !s.active ? { ...s, plan: buildBuiltinPlan(s) } : s;
      // Plans saved before one-exercise-at-a-time: split the pairs, put dumbbells before cables,
      // then ask Claude for a fresh plan written the new way.
      const fixed = ready.plan && !ready.active ? toStraightSets(ready.plan) : { plan: ready.plan, changed: false };
      if (fixed.changed) ready = { ...ready, plan: fixed.plan };
      // Make sure a saved plan fits the time limit, and uses spare time (longer main-lift rests).
      if (ready.plan && !ready.active) {
        const budget = budgetSeconds(ready);
        const est = estimateSeconds(ready.plan.blocks);
        if (est > budget) ready = { ...ready, plan: { ...ready.plan, blocks: fitToTime(ready.plan.blocks, budget) } };
        else if (est < budget - 120) ready = { ...ready, plan: { ...ready.plan, blocks: fillToTime(ready.plan.blocks, budget) } };
      }
      commit(ready);
      const moved = ensureSchedule();
      lastAuto.current = Date.now();
      void refreshPlan(fixed.changed || moved);
      void syncNotes();
    });
  }, [commit, refreshPlan, ensureSchedule, syncNotes]);

  // Save right away when the app is hidden; check for a better plan when it comes back or goes online.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden' && ref.current) void saveState(ref.current);
      if (document.visibilityState === 'visible') {
        void syncNotes();
        // A workout left open since yesterday gets closed (dated at its last set).
        const cur = ref.current;
        if (cur?.active) {
          const closed = closeStale(cur);
          if (closed !== cur) commit(closed.plan ? closed : { ...closed, plan: buildBuiltinPlan(closed) });
        }
        // A new day can mean a new week or a missed day: re-target right away, offline too.
        const moved = ensureSchedule();
        if (moved || Date.now() - lastAuto.current > AUTO_EVERY_MS) {
          lastAuto.current = Date.now();
          void refreshPlan(moved);
        }
      }
    };
    const onOnline = () => {
      lastAuto.current = Date.now();
      void refreshPlan();
      void syncNotes();
    };
    const onHide = () => ref.current && void saveState(ref.current);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pagehide', onHide);
    };
  }, [refreshPlan, ensureSchedule, syncNotes, commit]);

  const startWorkout = useCallback((plan: Plan) => update((s) => (s.active ? s : { ...s, active: startSession(plan) })), [update]);

  const discardWorkout = useCallback(() => update((s) => ({ ...s, active: null })), [update]);

  const finishWorkout = useCallback((): string | null => {
    const s = ref.current;
    const a = s?.active;
    if (!s || !a) return null;
    if (!a.exercises.some((e) => e.sets.some((x) => x.done))) {
      commit({ ...s, active: null });
      return null;
    }
    // Dated at the last set if Finish is tapped much later (e.g. the next morning).
    const done = { ...a, finishedAt: workoutTime(a, new Date().toISOString()) };
    let next: AppState = { ...s, active: null, sessions: [...s.sessions, done] };
    // The plan sticks until it's done. A bonus or catch-up workout leaves the next plan in place
    // unless it no longer fits the schedule.
    const target = scheduleTarget(next);
    if (!next.plan || next.plan.id === a.planId || !planMatches(next.plan, target)) next = { ...next, plan: buildBuiltinPlan(next, target) };
    commit(next);
    void saveState(next);
    window.setTimeout(() => void refreshPlan(), 50);
    return done.id;
  }, [commit, refreshPlan]);

  const value = useMemo(
    () => (state ? { state, update, coachBusy, refreshPlan, startWorkout, finishWorkout, discardWorkout, ensureSchedule, addNote, deleteNote, syncNotes, topUpSpanish } : null),
    [state, update, coachBusy, refreshPlan, startWorkout, finishWorkout, discardWorkout, ensureSchedule, addNote, deleteNote, syncNotes, topUpSpanish]
  );

  if (!value) return <div className="boot" aria-busy="true" />;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
