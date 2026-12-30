import { BASE_DECK, NICHE_FOR_NOW } from '../data/spanish';
import type { AppState, CardProgress, Settings, SpanishState } from './types';
import { workoutTime } from './util';

export const DEFAULT_ABOUT_ME = `Goal: strength. Training 4 days a week, about 30 minutes each, sometimes a 5th day.
Coming back after 2–3 years without regular lifting. Old barbell numbers from back then: deadlift 345×4, bench 155×6, squat 240×4 — not current, just a reference.
Posture: my neck/head sits too far forward. I want work that strengthens posture in every week.
Skipping legs for now until the routine is consistent. I don't like squats. I like deadlifts but they take too long to set up.
Keep setup quick: no power rack, no barbells or plates, and I'd rather avoid the Smith machine.
If a set feels easy I add reps or a set; if it's too hard I lower the weight. I don't rate difficulty.
I warm up by doing the workout itself at a lighter weight first, so no separate warm-up.`;

export const DEFAULT_SPANISH_FOCUS = `Everyday Spanish first, so I can get by on a trip to the Cancún–Tulum area in early February (a friend's wedding) and keep going after it. Priority: the most common words and set phrases — pronouns, the most common verbs in yo/tú/él/usted forms, question words, numbers, time, everyday nouns and adjectives, polite phrases (quisiera, me gustaría, ¿me da…?, ¿puedo…?, ¿tiene…?). Trip words only where they're everyday too: prices, ordering food, directions, the hotel (towel, pillow, blanket). No niche words yet (boats, seasickness, cenotes, snorkeling, ruins). Sentences and stories should cover many everyday situations — home, friends, family, work, food, shopping, the weekend, plans, the weather, travel — not the same few scenes. Mexican Spanish.`;

/** The focus text before the everyday re-aim (switched over automatically if he never edited it). */
export const OLD_SPANISH_FOCUS = `A week in the Cancún–Tulum area for a friend's wedding. I want Spanish that helps me get around: agreeing taxi prices (no meters) and understanding prices in pesos, colectivos and ADO buses, checking in and asking for things at the hotel, ordering and paying at taquerías and restaurants, asking directions, the beach, cenotes and ruins, and simple small talk with people at the wedding. Mexican Spanish.`;

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  model: 'claude-sonnet-5-5',
  dumbbells: [5, 10, 15, 20, 25, 30, 35, 40, 45, 50],
  cableIncrement: 5,
  cableMax: 200,
  machineIncrement: 5,
  machineMax: 225,
  equipment: {
    flat_bench: true,
    adjustable_bench: false,
    rope: true,
    lat_bar: true,
    v_bar: true,
    d_handle: true,
    straight_bar: true,
    pulldown_row: true
  },
  includeLegs: false,
  allowFloor: false,
  sessionMinutes: 30,
  holdMode: 'auto',
  trainingDays: [0, 1, 2, 3],
  sound: true,
  aboutMe: DEFAULT_ABOUT_ME,
  spanishFocus: DEFAULT_SPANISH_FOCUS,
  spanishDailyGoal: 20,
  githubToken: '',
  githubRepo: 'Jackychow23/lift-notes'
};

export function freshState(): AppState {
  return {
    version: 1,
    settings: structuredClone(DEFAULT_SETTINGS),
    plan: null,
    active: null,
    sessions: [],
    posture: [],
    assessment: null,
    spanish: { progress: {}, extraCards: [], recent: [], contexts: {}, stories: [], daily: {}, usedSentences: [], lookalikes: {}, lessonsSeen: [], refocused: true },
    claude: { lastError: null, lastSuccess: null },
    notes: []
  };
}

/** Fill in anything missing from an older or imported save. */
export function migrate(raw: unknown): AppState {
  const base = freshState();
  if (!raw || typeof raw !== 'object') return base;
  const s = raw as Partial<AppState>;
  // Saves from before the travel deck: their Claude-written cards, sentences and stories were
  // gym-themed, so start those fresh (built-in deck progress is keyed by word and just restarts).
  const preTravel = typeof s.settings?.spanishFocus !== 'string';
  return {
    ...base,
    ...s,
    version: 1,
    settings: {
      ...base.settings,
      ...(s.settings ?? {}),
      // The old trip-focused text he never edited switches to the everyday one.
      ...(s.settings?.spanishFocus === OLD_SPANISH_FOCUS ? { spanishFocus: DEFAULT_SPANISH_FOCUS } : {}),
      equipment: { ...base.settings.equipment, ...(s.settings?.equipment ?? {}) }
    },
    // Workouts finished (tapped Finish) long after their last set are dated at the last set.
    sessions: Array.isArray(s.sessions) ? s.sessions.map((x) => (x.finishedAt ? { ...x, finishedAt: workoutTime(x) } : x)) : [],
    posture: Array.isArray(s.posture) ? s.posture : [],
    notes: Array.isArray(s.notes) ? s.notes : [],
    spanish: refocus({
      progress: s.spanish?.progress ?? {},
      extraCards: preTravel ? [] : s.spanish?.extraCards ?? [],
      recent: s.spanish?.recent ?? [],
      contexts: preTravel ? {} : s.spanish?.contexts ?? {},
      stories: preTravel ? [] : s.spanish?.stories ?? [],
      daily: s.spanish?.daily ?? {},
      usedSentences: Array.isArray(s.spanish?.usedSentences) ? s.spanish.usedSentences : [],
      lookalikes: s.spanish?.lookalikes ?? {},
      lessonsSeen: Array.isArray(s.spanish?.lessonsSeen) ? s.spanish.lessonsSeen : [],
      refocused: s.spanish?.refocused,
      extrasSorted: s.spanish?.extrasSorted
    }),
    claude: { ...base.claude, ...(s.claude ?? {}) }
  };
}

/**
 * Once: re-aim the deck at everyday Spanish. Niche trip words he hasn't learned are set aside
 * (Settings brings any back), and unread stories written for the trip focus (taxi haggling,
 * spicy tacos) are dropped so new everyday ones replace them. Example sentences stay (they're
 * still good, and near-repeats are filtered out anyway).
 */
function refocus(sp: SpanishState): SpanishState {
  if (sp.refocused) return sp;
  const progress: Record<string, CardProgress> = { ...sp.progress };
  for (const w of NICHE_FOR_NOW) {
    const card = BASE_DECK.find((c) => c.word === w);
    if (!card) continue;
    const p = progress[card.id];
    if (p && p.box >= 3) continue; // learned already: keep it
    progress[card.id] = { ...(p ?? { box: 0, due: Date.now(), seen: 0, correct: 0, last: 0 }), skipped: true, skipReason: 'niche' };
  }
  return { ...sp, progress, stories: sp.stories.filter((x) => x.seenAt), refocused: true };
}

/** Sessions before the plan starts pushing the weights. */
export const CALIBRATION_SESSIONS = 8;
