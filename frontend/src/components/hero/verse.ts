/*
 * The hero's two drafts and the analysis the app shows for them. The numbers are a snapshot of
 * the real analyzer (worker-wink-1.0.0), stored by hand so the hero never calls the API.
 *
 * VERSE is Draft 1, the scaffold. Analyze it in the app (Tools > Analyze > Whole song, meter
 * lens) and copy what Tools > Inspect shows for each line:
 *   text       the line exactly as written. Words are split on spaces.
 *   fits       one meter-fit score (0 to 1) per word: the mean of that word's syllable scores.
 *              It sets the underline shade, and good / fair / poor on hover (lib/format.ts).
 *   syllables  the count the inspector shows; `range` is the "(7-8)" hint when words can elide.
 *   meter      name, feet and fit (0 to 1) as in the inspector.
 *   pattern    the stress pattern: / stressed, \ secondary, x unstressed.
 *   rhyme      scheme letter (chip color comes from the letter, as in the app) and its type;
 *              null type is the anchor of its group. Use rhyme: null for an unrhymed line.
 */

export type RhymeType = 'identical' | 'perfect' | 'slant' | 'assonance' | 'consonance' | 'weak'
export type VerseLine = {
  text: string
  fits: number[]
  syllables: number
  range: [number, number]
  meter: { name: string; feet: number; fit: number }
  pattern: string
  rhyme: { group: string; type: RhymeType | null } | null
}
export type Verse = { section: string; draft: string; lines: VerseLine[] }

export const VERSE: Verse = {
  section: 'Verse 1',
  draft: 'Draft 1',
  lines: [
    {
      text: 'Woke up to a different sky',
      fits: [1, 1, 0, 1, 0.67, 0],
      syllables: 8,
      range: [7, 8],
      meter: { name: 'trochaic', feet: 4, fit: 0.625 },
      pattern: '/ x x x / x x /',
      rhyme: { group: 'A', type: null },
    },
    {
      text: 'Same old city, new goodbye',
      fits: [1, 0, 1, 1, 0.75],
      syllables: 7,
      range: [7, 7],
      meter: { name: 'trochaic', feet: 4, fit: 0.786 },
      pattern: '/ / / x / \\ /',
      rhyme: { group: 'A', type: 'perfect' },
    },
    {
      text: 'Footsteps echo down the street',
      fits: [0.75, 1, 0, 1, 1],
      syllables: 7,
      range: [7, 7],
      meter: { name: 'trochaic', feet: 4, fit: 0.786 },
      pattern: '/ \\ / x x x /',
      rhyme: { group: 'B', type: null },
    },
    {
      text: 'Chasing something incomplete',
      fits: [1, 1, 0.83],
      syllables: 7,
      range: [7, 7],
      meter: { name: 'trochaic', feet: 4, fit: 0.929 },
      pattern: '/ x / x \\ x /',
      rhyme: { group: 'B', type: 'perfect' },
    },
  ],
}

/*
 * REWRITE is Draft 2, compared to the scaffold (Tools > Compare > Whole song, scaffold lens):
 *   fits       per-word scaffold fit (comparison.word_scores), which shades the underlines
 *   fit        the line's overall fit to its scaffold line; the status message averages these
 *   focus      the line the compare panel shows, with its Fit-to-scaffold scores and notes
 * Lines pair with VERSE by position, as the app matches them by section and line index.
 */
export type Severity = 'ok' | 'warn' | 'bad'
export type RewriteLine = Pick<VerseLine, 'text' | 'fits' | 'syllables' | 'pattern' | 'rhyme'> & { fit: number }
export type Rewrite = {
  draft: string
  lines: RewriteLine[]
  focus: {
    line: number
    scores: { label: string; value: number }[]
    notes: { severity: Severity; text: string }[]
  }
}

export const REWRITE: Rewrite = {
  draft: 'Draft 2',
  lines: [
    { text: 'Rolled in on a silver tide', fits: [1, 1, 1, 1, 1, 0.55], fit: 0.918, syllables: 7, pattern: '/ x x x / x /', rhyme: { group: 'A', type: null } },
    { text: 'Same old story, new disguise', fits: [1, 1, 1, 1, 0.55], fit: 0.904, syllables: 7, pattern: '/ / / x / x /', rhyme: { group: 'A', type: 'assonance' } },
    { text: 'Shadows dancing down the lane', fits: [1, 1, 1, 1, 1], fit: 0.98, syllables: 7, pattern: '/ \\ / x x x /', rhyme: { group: 'B', type: null } },
    { text: "Looking for something I can't explain", fits: [0.6, 1, 0.6, 1, 0.75, 1], fit: 0.658, syllables: 9, pattern: '/ x x / x x x x /', rhyme: { group: 'B', type: 'perfect' } },
  ],
  focus: {
    line: 3,
    scores: [
      { label: 'Overall', value: 0.658 },
      { label: 'Syllables', value: 0.5 },
      { label: 'Stress', value: 0.75 },
      { label: 'Rhyme', value: 1 },
      { label: 'Grammar', value: 0.333 },
    ],
    notes: [
      { severity: 'bad', text: '+2 syllables (9 vs 7 in the scaffold)' },
      { severity: 'ok', text: "'explain' rhymes with 'lane' (perfect)" },
    ],
  },
}
