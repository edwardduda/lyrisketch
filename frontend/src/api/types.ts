// Mirrors Worker responses in frontend/cloudflare/worker.ts and analysis.ts.

export interface Project {
  id: number
  name: string
  color: string
  sort: number
}

export interface SongSummary {
  id: number
  project_id: number
  title: string
  updated_at: string
}

export interface DraftSummary {
  id: number
  name: string
  ordinal: number
  is_scaffold: boolean
  updated_at: string
}

export interface SongDetail extends SongSummary {
  drafts: DraftSummary[]
}

export interface Draft extends DraftSummary {
  song_id: number
  content: string
}

export interface Revision {
  id: number
  content: string
  created_at: string
}

export type RhymeType =
  | 'identical'
  | 'perfect'
  | 'slant'
  | 'assonance'
  | 'consonance'
  | 'weak'
  | 'none'

export interface SyllableProfile {
  onset: string[]
  nucleus: string[]
  coda: string[]
  stress: number | null
  weight: number
  flexible: boolean
  start: number
  end: number
}

export interface WordProfile {
  text: string
  norm: string
  start: number
  end: number
  pos: string | null
  source: 'cmudict' | 'derived' | 'heuristic'
  confidence: number
  phonemes: string[]
  variants: string[][]
  syllables: SyllableProfile[]
  syllable_counts: number[]
}

export interface MeterFit {
  name: 'iambic' | 'trochaic' | 'anapestic' | 'dactylic' | 'free'
  feet: number
  fit: number
}

export interface RhymeInfo {
  group: string | null
  type: RhymeType | null
  score: number
  tail: string[]
  overridden: boolean
}

export interface LineProfile {
  text: string
  text_hash: string
  analyzer_version: string
  words: WordProfile[]
  syllable_count: number
  syllable_range: [number, number]
  pattern: string
  meter: MeterFit
  meter_scores: number[]
  end_word: number | null
}

export interface LinePosition {
  line_number: number
  section: string
  section_index: number
  line_index: number
  align_key: string
}

export interface Explanation {
  kind: 'syllables' | 'stress' | 'rhyme' | 'pos' | 'confidence'
  severity: 'ok' | 'warn' | 'bad'
  message: string
  word_index: number | null
}

export interface LineComparison {
  reference_text: string
  line_score: number
  components: Record<string, number>
  word_scores: number[]
  syllable_scores: number[]
  explanations: Explanation[]
}

export interface AnalyzedLine {
  position: LinePosition
  text: string
  profile: LineProfile | null
  rhyme: RhymeInfo | null
  comparison: LineComparison | null
}

export interface SectionSummary {
  label: string
  section_index: number
  scheme: string
}

export interface DraftAnalysis {
  lines: AnalyzedLine[]
  sections: SectionSummary[]
  is_scaffold: boolean
  has_scaffold: boolean
}

/** Rhyme suggestions from the phonetic embedding model (lib/rhymes.ts). */
export type RhymeMode = 'perfect' | 'near' | 'all'
export type RhymeKind = 'perfect' | 'near' | 'assonance' | 'slant'
export interface RhymeSuggestion {
  word: string
  kind: RhymeKind
  /** IPA, only from the on-device model */
  phon?: string
  /** cosine similarity, only from the on-device model */
  score?: number
}
