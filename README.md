# Lift

A strength log for Jacky's phone. It works offline at the gym, shows today's workout, logs weight and reps, runs the rest timer with Spanish flashcards, and gets each next workout from Claude whenever there's signal.

## Getting it onto the phone

The app has to be hosted on an `https://` address once. After the first visit it runs from the phone, with or without signal.

### Option A: GitHub Pages (free; the setup file is included)

1. Create a new GitHub repository (e.g. `lift`) and push this folder to its `main` branch.
2. In the repo, open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. The included workflow builds and publishes the app. After a minute or two it's at
   `https://<your-username>.github.io/lift/`.

### Option B: Vercel or Netlify

Import the repo. Use build command `npm run build` and output folder `dist`. No other settings are needed.

### Install it on the Galaxy S24

1. Open the address in **Chrome** on the phone.
2. Tap **⋮ → Add to home screen → Install**.
3. Open Lift from the home screen once while online, so it saves itself for offline use.

## Turning on Claude

1. Go to **console.anthropic.com**, create an API key, and set a monthly spend limit (a few dollars is plenty).
2. In the app, open **Settings**, paste the key, and tap **Test connection**.

The key stays on the phone. It's never put in backups and never sent anywhere except Anthropic's API.

### When Claude writes plans

- Right after a workout, if there's signal.
- Otherwise, the next time the app is opened with signal.
- Until then there's always a built-in plan, so the app never gets stuck.
- A plan stays on screen until it's done. A new one replaces the built-in plan only if that workout hasn't been started yet.

## How the training works

- **Calibration (first 8 workouts):** weights start light and climb faster while the app finds your working weights. After that, Claude writes a short weak-points note on the Progress screen and refreshes it monthly.
- **Weekly schedule:** the plan follows the week. By default:
  - Monday: Upper A (bench + row), heavy
  - Tuesday: Upper B (overhead press + pulldown), heavy
  - Wednesday: Upper A, light (third day in a row: about 10–15% lighter, a few more reps)
  - Thursday: Upper B, light
  (A/B shown here for a fresh start; it carries on from your last workout.)
  - Friday: optional; the weekend is rest

  Pick other days in **Settings → Training days**. Heavy/light follows the days you actually train in a row, so a rest day makes the next one heavy again. Progression only counts heavy days.
- **A and B take turns across weeks:** the next workout is always the other one from your last, so a 3-day week (A B A) is followed by B A B, not A B A again. Bonus repeats don't count.
- **Dated by your sets:** a workout counts on the day you did its sets, even if you tap **Finish** the next morning. One left open is closed automatically after 6 idle hours, dated at its last set (one with nothing logged is dropped).
- **Missed a day:** the next training day picks up where you left off (miss Wednesday and Thursday gets Wednesday's workout). If one is still left when the week's days run out, Friday–Sunday offers it as an optional catch-up (tap **Not this week** to hide it, e.g. when travelling). Every Monday starts a fresh week. The strip on the Today screen shows the week: ✓ done, the next workout highlighted, then what's planned (L = light).
- **Time limit:** every plan is built to fit **Settings → Workout length** (30 min by default), counting set-up, your warm-up sets, each set and the rests; accessories are cut first if it won't fit. During a workout the top bar shows time left, and a note appears if you're running long.
- **Chin tucks on the way:** they're listed first under **On the way in & out** and don't count toward gym time: one set walking in, one walking home. The app keeps them for last while there's gym work left.
- **Uses spare time:** the app learns how long your workouts really take from the times you log sets (last 5 workouts). If you finish faster than planned, it fills the gap: first full 3-minute rests on the main lifts (better for strength than short rests), then one more accessory (hammer curls, side raises or rear-delt flys), then an extra set of a main lift. Claude's plans get the same budget.
- **One exercise at a time:** finish all sets of an exercise, then move on. The rests are longer (2½–3 min for main lifts, 75 s for accessories, 30–45 s for posture work), which is time for the Spanish cards.
- **Equipment order:** dumbbell/bench work first, then the pulldown/row machine (lat pulldown, seated row), then the cable machine, so you never walk back. Claude's plans are put in that order too.
- **Pulldown/row machine:** the Precor pulldown/seated row machine is its own station with its own weights (5 lb steps up to 225 by default: 10 lb plates plus the 5 lb add-on lever). Change them, or turn the machine off, in **Settings → Gym equipment**.
- **Swapping:** the swap list always shows cable options first, then dumbbell ones. Floor work (push-ups, floor press) is left out unless you switch it on in Settings.
- **Swapping:** the swap button offers stand-ins for the same muscles, grouped by station. After a swap, the exercise the plan had is always at the top under **Planned for today**, and picking it brings back the plan's own weights and reps.
- **Cable machine taken:** one button in the workout swaps every cable exercise you haven't started for a dumbbell one (the pulldown/row machine is separate, so it stays). Tap it again to swap back.
- **Notes:** at the bottom of the workout screen. A note is saved on the phone right away, tagged with the exercise and set you were on. The coach reads recent notes when it writes the next plan (pain → it swaps or lightens that movement). Notes can also be sent to a **private** GitHub repo (default `Jackychow23/lift-notes`) as issues, as soon as the phone is online, so Claude in chat can read them. This repo is public, so notes never go here: the app refuses a public repo. Setup, once:
  1. Create a private repo named `lift-notes` (github.com/new → Private).
  2. Make a fine-grained token (github.com/settings/personal-access-tokens/new): only `lift-notes`, permission **Issues: Read and write**.
  3. Paste it in **Settings → Notes** and tap **Test**. The token stays on the phone and is left out of backups.
  4. For Claude in chat to read the notes, give the Claude GitHub app access to `lift-notes` too.

  **Copy recent notes** in Settings copies them for pasting into a chat without any of this.
- **Timed holds (chin tucks):** tap the check (or “Start set … with the hold timer”). In Automatic mode you tap Start once: one buzz = hold, two buzzes = relax, and it counts the reps and logs the set. “Tap each rep” starts each hold when you tap instead.
- **Rest screen:** besides the Spanish card, it has buttons for the form notes of the exercise you just did and the next one.
- **Bonus day:** once the week's workouts are done, an optional bonus repeats that week's weakest workout with the same targets.
- **Progression:**
  - Beat the top of the rep range → the weight goes up.
  - Hit the target → same weight, one more rep next time.
  - Drop the weight mid-workout → the plan follows the weight you actually used.
  - At the 50 lb dumbbells → it adds reps and slower lowering instead of weight.
- **Safety rails:** Claude's plans are checked before they're used:
  - only known exercises and equipment you have
  - real dumbbell and stack weights
  - weight never jumps more than one step (two during calibration) over what you last lifted
  - about 16 working sets at most
- **Posture check:** monthly. A timed neck hold and a wall test, tracked on Progress.

## Spanish cards

- **Everyday Spanish first:** the deck starts with the basics: pronouns (yo, tú, usted…), the most common verbs in the I/you/he-she forms (soy, quiero, quisiera, puedo, tengo, voy…), question words, everyday words (pillow, blanket, day, week…) and set phrases for ordering and asking (quisiera…, me gustaría…, ¿puedo…?, ¿tiene…?). Trip words that are everyday too (prices, ordering, directions, the hotel) follow. Claude's new words, sentences and stories aim at common everyday Spanish across many situations, not the same few trip scenes.
- **Niche words set aside:** trip words too specific for now (cenote, ruins, sunscreen, and any Claude-made ones like seasickness) that you hadn't learned yet are under **Settings → Rest timer + Spanish → Set aside as too specific for now**. Bring any back there, or all at once.
- **Grammar notes:** a one-screen note on pronouns and verb endings (who's doing it: quiero / quieres / quiere, tú vs usted, ser vs estar) comes first, and a side-by-side note on the question words comes once you know a few of them. Re-read them any time at the bottom of the Spanish tab.
- **Which form fits?** Once you know a verb form (or question word) and have had its note, some fill-in-the-blank questions offer its family as the choices: in "¿Tú ___ ir a la playa?" the pronoun decides between quiero, quieres and quiere.
- **Look-alikes one at a time:** a new word never looks like one you're still learning (quisiera waits until quiero is solid; qué, quién and cuál come one after another), because similar words learned together get mixed up.
- **How words move:** a new word goes through two quick learning steps (back after ~2 min, then ~15 min) and is **learned** after the next right answer; then it comes back after 1, 3, 7, 16 and 35 days. A miss sends it back to the start. After each answer a bar shows where that word stands (blue = learning steps, green = learned and how strong), and the Spanish tab shows the whole deck: learned · learning · new.
- **Look-alike check:** the last step before a word counts as learned is just the word (Spanish → English, or English → Spanish) with wrong answers that look like it (toalla: talla, tabla, tela), so a vague memory isn't enough. Claude writes the look-alikes; offline, the closest-looking words in the deck stand in.
- **Not sure:** after a right answer, tap **Not sure** (one tap; tap again to undo) if you guessed or weren't certain. The word doesn't move up; it comes back in a couple of minutes as a look-alike check, and moves up from there if you get it.
- **Confident / Skip:** under **Next card** after answering. Both take two taps (the first tap says what will happen, and it cancels itself after 4 seconds). **Confident** counts the word as learned and tests it again in about a week (then 16 and 35 days if you keep getting it right). **Skip** never shows the word again; bring it back under **Settings → Rest timer + Spanish → Skipped words**.
- **One new word at a time:** at least two other cards come between new words (once there's anything else to show), and back-to-back new words come from different topics. Words that work in each other's place (con permiso / disculpe / perdón / ¿mande?, el boleto / la entrada, bien / está bien / claro, …) are never wrong answers for each other; the list is `SAME_USE` in `src/data/spanish.ts`.
- **No looping:** learned words don't count toward the words being learned at once (up to 4–12, more when you're getting them right), so they never hold up new words, and the last few cards aren't repeated if anything else is available.
- **Spanish tab:** practice any time, not just between sets. It shows today's count against a daily goal (20 cards; change it in **Settings → Rest timer + Spanish**) and a streak. A session there can bring in a few more new words at once while your answers are mostly right. Reviewing a card before it's due is extra practice: a right answer doesn't push it ahead, a miss sends it back. When new words or stories run low, it asks Claude for more as soon as you're online.
- **Spanish shortcut:** long-press the Lift icon on the home screen → **Spanish** opens straight into practice. Drag that shortcut onto the home screen to give it its own icon.
- Each card teaches a word inside a short sentence, as multiple choice. Every built-in word has a memory hook (e.g. mano → manual); tap **Hint** to see it first. A right answer after a hint doesn't move the card up.
- **No sentence ever comes back,** for any word, so you learn the word rather than one sentence. Each review uses a sentence you haven't had: other deck sentences that use it, plus new ones Claude writes (it's asked for more whenever a word is down to its last one, and for the next few new words). If a word runs out before Claude can add more (offline, no key), you get a word-only question instead of a repeat.
- Question types rotate: what the word means, fill in the blank, what the whole sentence means, and how to say it in Spanish.
- Every few cards, a 2–3 sentence mini-story (written by Claude from words you know, saved for offline) checks real reading.
- Missed cards come back within minutes; known ones come back days or weeks later.
- New words arrive only while recent accuracy is good.
- **Hear it:** the speaker button reads the Spanish out loud with the phone's own voice (tap again for slower). Before answering it's there for the word and sentence questions (not fill-in-the-blank, which would give it away); after answering, for the word and the sentence. It works offline once a Spanish voice is installed on the phone: **Settings → General management → Text-to-speech** → the engine's settings → install Spanish (Mexico or US). **Settings → Rest timer + Spanish** shows which voice it's using and has a Test button.
- Cards move on from "what does this word mean" to "what does this sentence mean" to "how do you say it in Spanish".
- When the built-in deck of 126 cards runs low, Claude writes new ones at your level.

## Changing things (it's meant to evolve)

| To change | Edit |
|---|---|
| Goals, likes/dislikes, injuries (what Claude reads) | In the app: **Settings → About me** |
| Training days | In the app: **Settings → Training days** |
| Dumbbells, cable and machine steps, attachments, legs on/off | In the app: **Settings → Gym equipment** |
| Where notes are sent | In the app: **Settings → Notes** |
| Spanish daily goal, what Spanish is for | In the app: **Settings → Rest timer + Spanish** |
| Exercises, how-to notes, "feel it here / not here" | `src/data/exercises.ts` (photos go in `public/exercises/<id>/0.webp` and `1.webp`) |
| Spanish starter deck | `src/data/spanish.ts` |
| Built-in A/B workouts, weekly schedule, light-day rules, progression, safety rails | `src/lib/planner.ts` |
| What Claude is told when planning | `src/lib/claude.ts` (`COACH_SYSTEM`) |
| Calibration length, default model | `src/lib/defaults.ts` |
| Colors and layout | `src/styles.css` |

## Backups

All data lives on the phone (IndexedDB). Use **Settings → Save backup** now and then, especially before switching phones or clearing Chrome's data. **Restore backup** loads that file back in.

## Development

```bash
npm install
npm run dev      # local dev server
npm test         # planner, guardrails and flashcard tests
npm run build    # production build in dist/
```

Exercise photos are from [free-exercise-db](https://github.com/yuhonas/free-exercise-db) (public domain). The chin-tuck drawings were made for this app.
