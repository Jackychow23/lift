// Grammar the deck leans on: who's who (pronouns), verb endings, question words.
// Short notes shown once at the right moment (and re-readable from the Spanish tab), plus the
// word families the app uses to space look-alikes apart and to ask "which form?" questions.

/** Person: 0 yo · 1 tú · 2 él/ella/usted · 3 nosotros · 4 ellos/ellas/ustedes. */
export const PERSON_OF: Record<string, number> = {
  yo: 0,
  tú: 1,
  él: 2,
  ella: 2,
  usted: 2,
  nosotros: 3,
  nosotras: 3,
  ellos: 4,
  ellas: 4,
  ustedes: 4
};

/** Verb forms in person order (yo, tú, él/ella/usted, nosotros, ellos/ustedes). */
export const FORM_FAMILIES: Record<string, string[]> = {
  ser: ['soy', 'eres', 'es', 'somos', 'son'],
  estar: ['estoy', 'estás', 'está', 'estamos', 'están'],
  tener: ['tengo', 'tienes', 'tiene', 'tenemos', 'tienen'],
  querer: ['quiero', 'quieres', 'quiere', 'queremos', 'quieren'],
  poder: ['puedo', 'puedes', 'puede', 'podemos', 'pueden'],
  ir: ['voy', 'vas', 'va', 'vamos', 'van'],
  hablar: ['hablo', 'hablas', 'habla', 'hablamos', 'hablan']
};

/** Question words: easy to mix up, so they arrive one at a time and get a side-by-side note. */
export const QUESTION_WORDS = ['qué', 'quién', 'cuál', 'cuándo', 'cuánto', 'cómo', 'dónde', 'por qué'];

export type LessonBlock = { p: string } | { rows: [string, string][]; caption?: string } | { tip: string };

export interface Lesson {
  id: 'pronouns' | 'questions';
  title: string;
  blocks: LessonBlock[];
}

export const LESSONS: Lesson[] = [
  {
    id: 'pronouns',
    title: 'Who’s doing it: pronouns and verb endings',
    blocks: [
      {
        caption: 'The pronouns',
        rows: [
          ['yo', 'I'],
          ['tú', 'you (a friend, someone your age)'],
          ['usted', 'you (polite: strangers, drivers, waiters)'],
          ['él / ella', 'he / she'],
          ['nosotros', 'we'],
          ['ellos / ellas', 'they'],
          ['ustedes', 'you all (in Mexico, for everyone)']
        ]
      },
      { p: 'The verb’s ending already says who, so Spanish usually leaves the pronoun out: Quiero un café = I want a coffee. You add it for emphasis or to be clear: ¿Y tú?' },
      {
        caption: 'One verb, five endings (querer = to want)',
        rows: [
          ['yo quiero', 'I want'],
          ['tú quieres', 'you want'],
          ['él / ella / usted quiere', 'he / she wants, you (polite) want'],
          ['nosotros queremos', 'we want'],
          ['ellos / ustedes quieren', 'they / you all want']
        ]
      },
      { tip: 'The pattern: -o = I · -s = you · no -s = he/she/usted · -mos = we · -n = they. It holds for almost every verb: tengo, tienes, tiene… puedo, puedes, puede…' },
      { p: 'Usted takes the he/she form. That’s why a waiter asks ¿Quiere algo más? (not quieres): he’s speaking to you politely.' },
      { p: 'Quisiera = I’d like: the polite, softer quiero. Me gustaría means the same. Both are good for ordering.' },
      {
        caption: 'Two verbs for “to be”',
        rows: [
          ['ser: soy, eres, es', 'who or what: Soy de Los Ángeles. Es mi hermano.'],
          ['estar: estoy, estás, está', 'where or how, right now: Estoy en el hotel. ¿Cómo estás?']
        ]
      },
      { tip: 'A few common verbs are irregular in the yo form (soy, voy, tengo). Learn those as words; the other endings still follow the pattern.' }
    ]
  },
  {
    id: 'questions',
    title: 'Question words side by side',
    blocks: [
      {
        rows: [
          ['¿qué?', 'what? · ¿Qué es esto?'],
          ['¿quién?', 'who? · ¿Quién es él?'],
          ['¿cuál?', 'which (one)? · ¿Cuál es tu hotel?'],
          ['¿cuándo?', 'when? · ¿Cuándo es la boda?'],
          ['¿cuánto?', 'how much? · ¿Cuánto es? (cuántos = how many)'],
          ['¿cómo?', 'how? · ¿Cómo estás?'],
          ['¿dónde?', 'where? · ¿Dónde está el baño?'],
          ['¿por qué?', 'why? · ¿Por qué no?']
        ]
      },
      { tip: 'They all carry an accent when they ask something. Without it they’re other words: que = that, como = like, porque = because.' },
      { p: 'Anchors: cuánto ~ quantity (how much), cuál ~ quality (which kind).' },
      { p: 'Not question words, even though they start with qu-: quiero (I want) and quisiera (I’d like). They come from querer.' }
    ]
  }
];
