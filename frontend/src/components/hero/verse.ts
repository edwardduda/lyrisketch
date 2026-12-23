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
      text: 'Rain ticks on the window',
      fits: [1, 0, 0, 1, 1],
      syllables: 6,
      range: [6, 6],
      meter: { name: 'trochaic', feet: 3, fit: 0.667 },
      pattern: '/ / x x / x',
      rhyme: { group: 'A', type: null },
    },
    {
      text: 'One more night in limbo',
      fits: [1, 0, 1, 1, 1],
      syllables: 6,
      range: [6, 6],
      meter: { name: 'trochaic', feet: 3, fit: 0.833 },
      pattern: '/ / / x / x',
      rhyme: { group: 'A', type: 'slant' },
    },
    {
      text: 'With every roll of thunder',
      fits: [0, 0.33, 1, 1, 1],
      syllables: 8,
      range: [7, 8],
      meter: { name: 'trochaic', feet: 4, fit: 0.625 },
      pattern: 'x / x x / x / x',
      rhyme: { group: 'B', type: null },
    },
    {
      text: 'I almost dial your number',
      fits: [0, 0.25, 1, 1, 1],
      syllables: 8,
      range: [7, 8],
      meter: { name: 'dactylic', feet: 3, fit: 0.688 },
      pattern: 'x / \\ / x x / x',
      rhyme: { group: 'B', type: 'slant' },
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
    ...VERSE.lines.slice(0, 3).map(({ text, fits, syllables, pattern, rhyme }) =>
      ({ text, fits: fits.map(() => 1), fit: 1, syllables, pattern, rhyme })),
    { text: 'I type and erase your number', fits: [1, 1, 0.75, 0, 1, 1], fit: 0.854, syllables: 8, pattern: 'x / x x / x / x', rhyme: { group: 'B', type: 'slant' } },
  ],
  focus: {
    line: 3,
    scores: [
      { label: 'Overall', value: 0.854 },
      { label: 'Syllables', value: 1 },
      { label: 'Stress', value: 0.719 },
      { label: 'Rhyme', value: 1 },
      { label: 'Grammar', value: 0.667 },
    ],
    notes: [
      { severity: 'bad', text: "The weak syllable in 'e-RASE' lands on a strong beat." },
      { severity: 'ok', text: "'number' rhymes with 'thunder' (slant)" },
    ],
  },
}
