// Talks to the Claude API straight from the phone. The key stays on the phone.
import { EXERCISES, EXERCISE_BY_ID } from '../data/exercises';
import { CALIBRATION_SESSIONS } from './defaults';
import { budgetSeconds, finished, isCalibrating, paceFactor, plannable, regularCount, sanitizePlan, scheduleTarget, weekInfo, weekSlots, type RawPlan, type ScheduleTarget } from './planner';
import { allCards, cleanContexts, cleanLookalikes, cleanNewCards, cleanStories, recentAccuracy, stats, usedFor } from './srs';
import type { AppState, Assessment, Context, Plan, Settings, SpanishCard, Story } from './types';
import { DAY_NAMES, daysBetween } from './util';

const API = 'https://api.anthropic.com/v1/messages';

/** Turn API errors into something you can act on from the phone. */
export function explainApiError(status: number, detail: string): string {
  const d = detail.toLowerCase();
  if (status === 401 || d.includes('x-api-key') || d.includes('authentication'))
    return 'API key not accepted. Copy it again from console.anthropic.com → API keys and paste it in Settings.';
  if (d.includes('credit balance') || d.includes('billing'))
    return 'The Anthropic account has no API credit. Add some at console.anthropic.com → Billing (this is separate from a Claude subscription).';
  if (status === 403) return `This API key isn't allowed to do that (${detail || 'permission denied'}).`;
  if (status === 404)
    return `Model “${'{model}'}” wasn't found. Check the model name in Settings.${detail ? ` (${detail})` : ''}`;
  if (status === 429) return 'Too many requests or spend limit reached. It will retry later; check limits at console.anthropic.com.';
  if (status === 529 || status >= 500) return 'Claude is busy right now. It will retry later.';
  return `Claude API ${status}${detail ? `: ${detail}` : ''}`;
}

interface ToolUseBlock { type: 'tool_use'; name: string; input: unknown }

/** Models that refused a forced tool_choice this session. */
const autoOnly = new Set<string>();

async function callClaude(settings: Settings, body: Record<string, unknown>, timeoutMs = 120_000): Promise<{ content: ToolUseBlock[] }> {
  if (!settings.apiKey) throw new Error('No API key yet. Add one in Settings.');
  const model = settings.model.trim() || 'claude-sonnet-5-5';
  const post = async (payload: Record<string, unknown>) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': settings.apiKey.trim(),
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({ model, ...payload }),
        signal: ctrl.signal
      });
      if (res.ok) return { ok: true as const, json: await res.json() };
      let detail = '';
      try {
        const j = await res.json();
        detail = j?.error?.message ?? '';
      } catch {
        /* ignore */
      }
      return { ok: false as const, status: res.status, detail };
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new Error('Claude took too long to answer. Will retry later.');
      if (e instanceof TypeError) throw new Error('No connection to Claude right now. Will retry when online.');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  };

  // Some models (e.g. ones that always think first) only allow tool_choice "auto".
  // Then ask that way; the prompt and the single tool still steer it to the right answer.
  const auto = { ...body, tool_choice: { type: 'auto' } };
  let r = await post(body.tool_choice && autoOnly.has(model) ? auto : body);
  if (!r.ok && r.status === 400 && /tool_choice/i.test(r.detail) && body.tool_choice) {
    autoOnly.add(model);
    r = await post(auto);
  }
  if (!r.ok) throw new Error(explainApiError(r.status, r.detail).replace('{model}', model));
  return r.json;
}

/** The tool call's input — or, if the model wrote JSON as text instead, that JSON. */
function toolInput<T>(resp: { content: ToolUseBlock[] }, name: string): T {
  const block = resp.content?.find((b) => b.type === 'tool_use' && b.name === name);
  if (block) return block.input as T;
  const text = (resp.content as unknown as { type: string; text?: string }[])
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text)
    .join('\n');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1)) as T;
    } catch {
      /* fall through */
    }
  }
  throw new Error('Claude answered, but not in the format the app needs. Will retry later.');
}

/** Checks the key AND that the model can answer in the app's structured format. */
export async function testConnection(settings: Settings): Promise<string> {
  const resp = await callClaude(
    settings,
    {
      max_tokens: 2000,
      tools: [{ name: 'ping', description: 'Confirm the connection.', input_schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } } }],
      tool_choice: { type: 'tool', name: 'ping' },
      messages: [{ role: 'user', content: 'Call the ping tool with ok set to true.' }]
    },
    60_000
  );
  toolInput<{ ok: boolean }>(resp, 'ping');
  return 'Connected';
}

// ───────── workout plans ─────────

const COACH_SYSTEM = `You are the strength coach inside a personal, offline-first lifting app. You write the lifter's NEXT workout, which stays on his phone until he does it. Always answer by calling the submit_workout tool; don't reply with plain text.

How the app works:
- He logs only weight and reps per set. He does not rate difficulty. When a set feels easy he adds reps or an extra set; when it's too hard he lowers the weight. Read his logs with that in mind: reps above target or extra sets mean "too easy", a lower weight than planned means "too heavy".
- Dumbbell weights are PER HAND and must come from his dumbbell list. Cable weights are the stack number in his increments. Bodyweight moves use weight 0.
- He does one exercise at a time (all sets, then the next exercise). A rest timer runs between sets and he studies Spanish flashcards during it, so longer rests are welcome.

Rules for every plan:
- One exercise at a time: straight sets, no supersets or pairs. List exercises in the order he does them.
- TIME LIMIT: the gym part of the workout must fit the gym-time budget (given below, already adjusted to how fast his workouts really go), counting: about 45 s to set up each exercise, about 75 s of his own warm-up sets before each main lift, each working set (about 40 s; one-arm exercises about 80 s since both sides are done), and the rests between sets. Chin tucks don't count: he does one set walking to the gym and one walking home. Use the whole budget: if there's room, give main lifts 180 s rest (longer rests help strength), then add one more accessory for something the day doesn't cover (arms, side delts, rear delts). He trains upper body 4–5 days a week, so each session doesn't need to do everything. The app trims plans that run over (cutting accessories first) and lengthens main-lift rests when there's time left.
- Rest (rest_seconds per exercise): 150–180 s for main presses and pulls, 60–90 s for accessories, 30–45 s for posture work.
- ORDER BY EQUIPMENT: all dumbbell/bench exercises first, then the pulldown/row machine (lat pulldown, seated row), then the cable machine. Never send him back to an earlier station. List chin tucks first (they're done on the way in and out). His gym has a single cable machine, often busy; the pulldown/row machine is a separate machine.
- No floor exercises (push-ups, floor press) unless his notes ask for them; they're left out of the list below by default.
- No warm-up section. He warms up with a lighter set or two of each main lift (not logged).
- Strength focus: main lifts mostly 5–10 reps; accessories 10–15; posture work 12–20.
- Posture (forward head): every session includes chin tucks plus one upper-back/rear-shoulder exercise. Across the week, pulling sets should be at least equal to pressing sets.
- Respect his "about me" notes (e.g. no legs unless switched on, no squats, nothing slow to set up).
- Only use exercise ids from the list given. Never invent ids.
- Progress gradually: at most one weight step up from what he last actually lifted (two during calibration if he clearly blew past the target). If he lowered a weight, start from what he used.
- When a dumbbell exercise reaches his heaviest dumbbell, progress with reps, slower lowering, pauses or the one-arm version instead of weight; say so in the item's note.
- Calibration: his first ${CALIBRATION_SESSIONS} regular sessions find his working weights. Move faster then.
- Weekly rhythm: heavy days right after rest days, light days on the 3rd+ day in a row (all sessions are upper body, so the same muscles work on back-to-back days). The workout's day and intensity are given below; follow them.
- The "note" is 1–2 short sentences to him in plain words, no hype, no emojis. Item notes are optional, under 15 words.`;

function exerciseCatalog(settings: Settings): string {
  return EXERCISES.filter((e) => plannable(e, settings))
    .map((e) => {
      const load = e.load === 'dumbbell' ? 'dumbbell, lb per hand' : e.load === 'cable' ? 'cable stack, lb' : e.load === 'machine' ? 'pulldown/row machine stack, lb' : 'bodyweight';
      return `${e.id} | ${e.name} | ${e.pattern} | ${load} | reps ${e.repRange[0]}–${e.repRange[1]}${e.holdSeconds ? ` | hold ${e.holdSeconds}s each rep` : ''}`;
    })
    .join('\n');
}

function historyText(s: AppState, limit = 12): string {
  const xs = finished(s).slice(-limit);
  if (!xs.length) return 'No workouts logged yet.';
  return xs
    .map((x) => {
      const head = `${x.finishedAt!.slice(0, 10)} (${DAY_NAMES[(new Date(x.finishedAt!).getDay() + 6) % 7]}) · ${x.title}${x.bonus ? ' (bonus repeat)' : ''} · day ${x.dayType} · ${x.intensity ?? 'heavy'}`;
      const lines = x.exercises.map((e) => {
        const t = e.sets[0]?.target;
        const planned = e.sets.filter((z) => !z.extra).length;
        const did = e.sets.filter((z) => z.done).map((z) => (z.weight > 0 ? `${z.weight}×${z.reps}` : `${z.reps}`));
        const skipped = e.sets.filter((z) => !z.done).length;
        const extra = e.sets.filter((z) => z.extra && z.done).length;
        return `  ${e.exerciseId}: planned ${planned}×${t?.reps}${t && t.weight > 0 ? ` @ ${t.weight}` : ''}; did ${did.join(', ') || 'nothing'}${skipped ? `; skipped ${skipped}` : ''}${extra ? `; +${extra} extra` : ''}`;
      });
      return [head, ...lines].join('\n');
    })
    .join('\n');
}

function postureText(s: AppState): string {
  const xs = s.posture.slice(-3);
  if (!xs.length) return 'No posture checks yet.';
  return xs
    .map((p) => `${p.date.slice(0, 10)}: neck-flexor hold ${p.neckHoldSeconds ?? '–'} s; wall test ${p.wallTest ?? '–'}`)
    .join('\n');
}

export function needsAssessment(s: AppState, now = new Date()): boolean {
  if (regularCount(s) < CALIBRATION_SESSIONS) return false;
  if (!s.assessment) return true;
  return daysBetween(new Date(s.assessment.date), now) >= 28;
}

function planTool(settings: Settings, withAssessment: boolean) {
  const ids = EXERCISES.filter((e) => plannable(e, settings)).map((e) => e.id);
  return {
    name: 'submit_workout',
    description: 'Submit the next workout plan.',
    input_schema: {
      type: 'object',
      required: ['title', 'focus', 'note', 'exercises', ...(withAssessment ? ['assessment'] : [])],
      properties: {
        title: { type: 'string', description: 'Short, e.g. "Upper A"' },
        focus: { type: 'string', description: 'Under 8 words' },
        note: { type: 'string', description: '1–2 sentences to the lifter' },
        exercises: {
          type: 'array',
          description: 'In the order he does them: chin tucks first (done on the way in and out), then dumbbell/bench work, the pulldown/row machine, then cable work.',
          items: {
            type: 'object',
            required: ['exercise_id', 'sets', 'reps', 'weight', 'rest_seconds'],
            properties: {
              exercise_id: { type: 'string', enum: ids },
              sets: { type: 'integer' },
              reps: { type: 'integer' },
              weight: { type: 'number' },
              rest_seconds: { type: 'integer' },
              hold_seconds: { type: 'integer' },
              note: { type: 'string' }
            }
          }
        },
        ...(withAssessment
          ? { assessment: { type: 'string', description: 'Weak points and priorities from his numbers so far, 3–5 short sentences, plain words.' } }
          : {})
      }
    }
  };
}

/** Notes he typed during recent workouts, for the coach. */
function notesText(s: AppState): string {
  const recent = s.notes.filter((n) => Date.now() - Date.parse(n.at) < 21 * 86_400_000).slice(-12);
  if (!recent.length) return 'NOTES FROM HIM: none recently.';
  const fmt = (n: (typeof recent)[number]) =>
    `- ${new Date(n.at).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}${n.where ? ` (${n.where})` : ''}: ${n.text.replace(/\s+/g, ' ')}`;
  return `NOTES FROM HIM during recent workouts (oldest first). Act on anything about pain, equipment, time, or exercises he likes or dislikes; a pain note means swap or lighten that movement. Ignore notes about the app itself:\n${recent.map(fmt).join('\n')}`;
}

export async function requestPlan(s: AppState, opts: { target?: ScheduleTarget } = {}): Promise<{ plan: Plan; assessment: Assessment | null }> {
  const target = opts.target ?? scheduleTarget(s);
  const dayType = target.dayType;
  const slots = weekSlots(s.settings.trainingDays);
  const withAssessment = needsAssessment(s);
  const wk = weekInfo(s);
  const n = regularCount(s);
  const settings = s.settings;
  const user = `ABOUT ME (written by the lifter):
${settings.aboutMe}

TIME LIMIT: ${settings.sessionMinutes} minutes per workout. Gym-time budget for the plan estimate: ${Math.round(budgetSeconds(s) / 60)} minutes${paceFactor(s) < 0.97 ? ` (his workouts run faster than the estimate, so the budget is stretched to match)` : ''}. Chin tucks are done on the way and not counted.

EQUIPMENT
Dumbbells (lb, per hand): ${settings.dumbbells.join(', ')}
Cable stack: ${settings.cableIncrement} lb steps up to ${settings.cableMax}
${settings.equipment.pulldown_row ? `Pulldown/seated row machine (Precor, separate from the cable machine, so it's free when the cable machine is taken): ${settings.machineIncrement} lb steps up to ${settings.machineMax}` : 'No pulldown/row machine.'}
Legs switched ${settings.includeLegs ? 'ON' : 'OFF'}

EXERCISES HE CAN DO (id | name | pattern | load | rep guide) — load tells you the station: dumbbell = benches, machine = the pulldown/row machine, cable = the cable machine
${exerciseCatalog(settings)}

STATUS
Regular sessions done: ${n}${isCalibrating(s) ? ` (calibration: session ${n + 1} of ${CALIBRATION_SESSIONS} is next)` : ''}
WEEKLY SCHEDULE: he trains ${slots.map((x) => DAY_NAMES[x.weekday]).join(', ')}; the other days are rest. Day A and day B take turns across weeks (after a 3-day week of A B A, the next week starts with B); a third day in a row is a light day. A bonus day (optional) can follow once the week's workouts are done.
This week: ${wk.regularCount} of ${slots.length} workouts done. If he missed a day, he picks up where he left off — don't try to make up missed work. Heavy/light follows the days he actually trains in a row (a rest day resets it to heavy).
NEXT WORKOUT: ${target.dayName} (${target.date}) — workout ${target.slot + 1} of ${slots.length} this week — day ${dayType} (A leans on horizontal press/row, B on overhead press/pulldown) — ${target.intensity.toUpperCase()} day.
${target.intensity === 'light'
  ? 'LIGHT DAY (third+ day in a row): main lifts about 10–15% lighter than his last heavy day, 2–3 more reps, same exercises or close variations. Never heavier than his last heavy-day weight. Keep accessories easy-moderate. The point is practice and recovery, not a test.'
  : 'HEAVY DAY (first or second training day in a row): progress the main lifts from his last HEAVY day for each exercise (ignore light-day weights when progressing).'}
${s.assessment ? `Current weak-point notes (${s.assessment.date.slice(0, 10)}): ${s.assessment.text}` : 'No weak-point assessment yet.'}
${notesText(s)}

POSTURE CHECKS
${postureText(s)}

RECENT WORKOUTS (oldest first)
${historyText(s)}

Write his next workout with submit_workout.${withAssessment ? ' Also include an "assessment": which muscles or lifts look weak relative to the others, and what the plan will prioritise.' : ''}`;

  const resp = await callClaude(settings, {
    max_tokens: 8000,
    system: COACH_SYSTEM,
    tools: [planTool(settings, withAssessment)],
    tool_choice: { type: 'tool', name: 'submit_workout' },
    messages: [{ role: 'user', content: user }]
  });
  const raw = toolInput<RawPlan & { assessment?: string }>(resp, 'submit_workout');
  const plan = sanitizePlan(raw, s, target);
  const assessment =
    withAssessment && typeof raw.assessment === 'string' && raw.assessment.trim()
      ? { date: new Date().toISOString(), text: raw.assessment.trim().slice(0, 800) }
      : null;
  return { plan, assessment };
}

// ───────── Spanish cards ─────────

const spanishSystem = (settings: Settings) => `You write Spanish practice for a beginner who studies between sets at the gym. He learns mainly through comprehensible input (Dreaming Spanish), so every card teaches one word or short phrase INSIDE a short, natural sentence. Use Mexican Spanish where it differs. Each sentence must contain the word exactly as written (same form and spelling, article optional), so it can be blanked out for a fill-in-the-blank question. Sentences: 3–9 words for level 1–2, up to 12 for level 3+. Give natural English, and translate the target word into English even if travellers often keep it in Spanish (colectivo → shared van, cenote → swimming hole), because the English is shown as a hint and as answer choices. The English must never contain a Spanish word, apart from place names (Playa del Carmen). No duplicates of words he already has. Always answer by calling the provided tool; don't reply with plain text.

WHAT HE'S LEARNING SPANISH FOR (written by him; choose words, sentences and story situations that serve this):
${settings.spanishFocus}`;

export async function requestCards(s: AppState, count = 20): Promise<SpanishCard[]> {
  const st = stats(s.spanish);
  const acc = recentAccuracy(s.spanish);
  const known = allCards(s.spanish).map((c) => c.word);
  const weak = Object.entries(s.spanish.progress)
    .filter(([, p]) => p.seen >= 3 && p.correct / p.seen < 0.6)
    .map(([id]) => allCards(s.spanish).find((c) => c.id === id)?.word)
    .filter(Boolean);
  const targetLevel = Math.max(1, Math.min(5, st.level + (acc !== null && acc > 0.85 ? 1 : 0)));
  const user = `He has ${st.seen} words in rotation, ${st.mastered} well learned. Recent accuracy: ${acc === null ? 'not enough data' : Math.round(acc * 100) + '%'}.
Aim new cards at level ${targetLevel} (1 = very first words, 2 = simple past/near future, 3 = everyday conversation).
Choose from the most frequent Spanish words and set phrases he doesn't have yet (roughly the top 1,500 in everyday speech): pronouns, common verbs in yo/tú/él-usted forms, question words, time, numbers, everyday nouns and adjectives, connectors, polite phrases. Never niche or activity-specific words (boats, seasickness, snorkeling, cenotes, ruins). Don't add two look-alike words in one batch (e.g. quiero and quisiera); he learns those one at a time.
Words he finds hard: ${weak.join(', ') || 'none yet'}. Include a few cards that reuse those words in new sentences, with a different target word. Give every card a memory hook.
Words he already has (do not repeat as targets): ${known.join(', ')}

Write ${count} new cards with add_cards.`;
  const resp = await callClaude(s.settings, {
    max_tokens: 8000,
    system: spanishSystem(s.settings),
    tools: [
      {
        name: 'add_cards',
        description: 'Add new flashcards to the deck.',
        input_schema: {
          type: 'object',
          required: ['cards'],
          properties: {
            cards: {
              type: 'array',
              items: {
                type: 'object',
                required: ['word', 'en', 'es', 'sentence_en', 'level', 'category'],
                properties: {
                  word: { type: 'string', description: 'Spanish target word/phrase; nouns with article' },
                  en: { type: 'string', description: 'English meaning of the word' },
                  es: { type: 'string', description: 'Spanish sentence using the word' },
                  sentence_en: { type: 'string', description: 'English meaning of the sentence' },
                  level: { type: 'integer' },
                  category: { type: 'string', description: 'One word, e.g. body, gym, food, verb, time, travel' },
                  hook: { type: 'string', description: 'Memory hook for an English speaker: a related English word (e.g. mano → manual) or a quick vivid picture. Never invent a false etymology; say "think of" for associations.' }
                }
              }
            }
          }
        }
      }
    ],
    tool_choice: { type: 'tool', name: 'add_cards' },
    messages: [{ role: 'user', content: user }]
  });
  const raw = toolInput<{ cards: unknown }>(resp, 'add_cards');
  return cleanNewCards(raw.cards, s.spanish);
}

/** More sentences for words he's learning, so each review shows the word in a new context. */
export async function requestContexts(s: AppState, cards: SpanishCard[]): Promise<Record<string, Context[]>> {
  if (!cards.length) return s.spanish.contexts;
  const known = allCards(s.spanish).filter((c) => s.spanish.progress[c.id]?.box >= 1).map((c) => c.word);
  const user = `Words he knows so far: ${known.join(', ')}

He never sees the same sentence twice, so he learns each word itself rather than one sentence. For EACH of these words, write 3 new short Spanish sentences. Every sentence must be a different everyday situation: different from each other, from the sentences he's already had for that word, and from the other words' sentences in this list. Spread them across everyday situations like home, friends, family, work, food, shopping, the weekend, plans, the weather, what happened yesterday, a phone call, travel. Direction words especially: not every sentence a route ("go straight, then turn left") — also where things are, asking for help, describing a place, a phone call. Vary the form where natural (plural, other verb person, question vs statement). Keep the rest of each sentence to very common words, ideally ones from the known list. 3–9 words each.

Recent sentences for other words (don't reuse these situations): ${(s.spanish.usedSentences ?? []).slice(-20).join(' | ') || 'none yet'}
${cards
  .map((c) => {
    const had = [c.es, ...usedFor(c, s.spanish)].slice(-8);
    return `- ${c.word} (${c.en}); already had (don't repeat or lightly reword): ${had.join(' | ')}`;
  })
  .join('\n')}

Answer with add_sentences.`;
  const resp = await callClaude(s.settings, {
    max_tokens: 8000,
    system: spanishSystem(s.settings),
    tools: [
      {
        name: 'add_sentences',
        description: 'Add example sentences for existing words.',
        input_schema: {
          type: 'object',
          required: ['items'],
          properties: {
            items: {
              type: 'array',
              items: {
                type: 'object',
                required: ['word', 'sentences'],
                properties: {
                  word: { type: 'string', description: 'The word exactly as given' },
                  sentences: {
                    type: 'array',
                    items: { type: 'object', required: ['es', 'en'], properties: { es: { type: 'string' }, en: { type: 'string' } } }
                  }
                }
              }
            }
          }
        }
      }
    ],
    tool_choice: { type: 'tool', name: 'add_sentences' },
    messages: [{ role: 'user', content: user }]
  });
  return cleanContexts(toolInput<{ items: unknown }>(resp, 'add_sentences').items, s.spanish);
}

/**
 * Real Spanish words that look or sound like each word but mean something else (toalla: talla,
 * tabla), for the "just the word" check near the end of learning a word.
 */
export async function requestLookalikes(s: AppState, cards: SpanishCard[]): Promise<Record<string, Context[]>> {
  if (!cards.length) return s.spanish.lookalikes;
  const user = `For EACH word below, give 3 or 4 real, common Spanish words or short phrases that LOOK or SOUND similar (similar spelling, same start or ending, one or two letters different) but mean something clearly different — the ones a beginner could mix up when only half remembering. Not synonyms, not related words with the same meaning, not other forms of the same word. Prefer common everyday words. Give each with a short English meaning (no Spanish in the English). Match the form: with an article if the word has one.
${cards.map((c) => `- ${c.word} (${c.en})`).join('\n')}

Example: la toalla (the towel) → la talla (the size), la tabla (the board), la tela (the fabric).
Answer with add_lookalikes.`;
  const resp = await callClaude(s.settings, {
    max_tokens: 6000,
    system: spanishSystem(s.settings),
    tools: [
      {
        name: 'add_lookalikes',
        description: 'Look-alike words for existing words.',
        input_schema: {
          type: 'object',
          required: ['items'],
          properties: {
            items: {
              type: 'array',
              items: {
                type: 'object',
                required: ['word', 'lookalikes'],
                properties: {
                  word: { type: 'string', description: 'The word exactly as given' },
                  lookalikes: {
                    type: 'array',
                    items: { type: 'object', required: ['es', 'en'], properties: { es: { type: 'string' }, en: { type: 'string' } } }
                  }
                }
              }
            }
          }
        }
      }
    ],
    tool_choice: { type: 'tool', name: 'add_lookalikes' },
    messages: [{ role: 'user', content: user }]
  });
  const out = cleanLookalikes(toolInput<{ items: unknown }>(resp, 'add_lookalikes').items, s.spanish);
  // Words it had nothing for: don't ask again (the deck's closest words stand in).
  for (const c of cards) out[c.id] ??= [];
  return out;
}

/**
 * Once, after the re-aim at everyday Spanish: which of his Claude-made words (not yet learned)
 * are too specific for now (seasickness, snorkel). Returns their card ids.
 */
export async function requestNicheSort(s: AppState, cards: SpanishCard[]): Promise<string[]> {
  if (!cards.length) return [];
  const user = `He now wants everyday Spanish first (see his focus above). Below are words in his deck he hasn't learned yet. List the ones that are too specific for now: tied to a particular activity or niche (boats, seasickness, snorkeling, cenotes, ruins, sunscreen, tours, tickets for attractions…). Keep anything common in everyday speech, polite phrases, prices, numbers, time, food ordering basics, directions and hotel basics (towel, pillow, blanket).
${cards.map((c) => `- ${c.word} (${c.en})`).join('\n')}

Answer with set_aside: the exact words to set aside (can be empty).`;
  const resp = await callClaude(s.settings, {
    max_tokens: 2000,
    system: spanishSystem(s.settings),
    tools: [
      {
        name: 'set_aside',
        description: 'Words too specific for now.',
        input_schema: { type: 'object', required: ['words'], properties: { words: { type: 'array', items: { type: 'string' } } } }
      }
    ],
    tool_choice: { type: 'tool', name: 'set_aside' },
    messages: [{ role: 'user', content: user }]
  });
  const words = toolInput<{ words: unknown }>(resp, 'set_aside').words;
  if (!Array.isArray(words)) return [];
  const byWord = new Map(cards.map((c) => [c.word.toLowerCase(), c.id]));
  return words.map((w) => byWord.get(String(w).trim().toLowerCase())).filter((id): id is string => !!id);
}

/** Short readings built mostly from words he knows — comprehensible input between sets. */
export async function requestStories(s: AppState, count = 6): Promise<Story[]> {
  const known = allCards(s.spanish).filter((c) => s.spanish.progress[c.id]?.box >= 1).map((c) => c.word);
  const st = stats(s.spanish);
  const user = `He has ${known.length} words in rotation (${st.mastered} well learned): ${known.join(', ') || 'only a few so far'}.

Write ${count} mini-stories with add_stories. Each:
- 2–3 short sentences in Spanish (Mexican Spanish), present tense unless he clearly knows past forms. About 90% of the words should be from his list or very common words (el, la, y, es, está, en, con, a, de, muy, no, sí, mi, tu, un, una, hoy).
- At most 2 words he doesn't know yet; list them in new_words with English.
- One comprehension question IN ENGLISH about the story with 4 short options, exactly one correct, the wrong ones plausible.
- Everyday situations, a different one each story: home, friends, family, work, food, shopping, the weekend, plans, the weather, a trip. Don't repeat the scenes of earlier stories (no more haggling over taxi prices or ordering tacos without chile). Vary the people. Write him as "tú" or tell it about other people.
- "en" is a natural English translation of the whole story.`;
  const resp = await callClaude(s.settings, {
    max_tokens: 8000,
    system: spanishSystem(s.settings),
    tools: [
      {
        name: 'add_stories',
        description: 'Add short reading stories.',
        input_schema: {
          type: 'object',
          required: ['stories'],
          properties: {
            stories: {
              type: 'array',
              items: {
                type: 'object',
                required: ['es', 'en', 'question', 'options', 'answer_index', 'new_words'],
                properties: {
                  es: { type: 'string' },
                  en: { type: 'string' },
                  question: { type: 'string' },
                  options: { type: 'array', items: { type: 'string' } },
                  answer_index: { type: 'integer', description: '0-based index of the correct option' },
                  new_words: {
                    type: 'array',
                    items: { type: 'object', required: ['es', 'en'], properties: { es: { type: 'string' }, en: { type: 'string' } } }
                  }
                }
              }
            }
          }
        }
      }
    ],
    tool_choice: { type: 'tool', name: 'add_stories' },
    messages: [{ role: 'user', content: user }]
  });
  return cleanStories(toolInput<{ stories: unknown }>(resp, 'add_stories').stories);
}

export const exerciseName = (id: string) => EXERCISE_BY_ID[id]?.name ?? id;
