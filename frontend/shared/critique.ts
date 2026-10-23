import { z } from 'zod'

export const focuses = {
  overall: 'Overall', meaning: 'Meaning/story', imagery: 'Imagery',
  sound: 'Rhyme/sound', rhythm: 'Rhythm/phrasing', structure: 'Hook/structure',
} as const
export const reasons = {
  misunderstood: 'Misunderstood meaning', assumptions: 'Unsupported assumptions', generic: 'Generic feedback',
  inaccurate: 'Inaccurate craft advice', focus: 'Missed requested focus', tone: 'Tone', other: 'Other',
} as const
export const focusSchema = z.enum(['overall', 'meaning', 'imagery', 'sound', 'rhythm', 'structure'])
export const outcomeSchema = z.enum(['pending', 'completed', 'truncated', 'empty', 'failed', 'interrupted'])
export const critiqueInput = z.object({
  request_id: z.uuid(), draft_id: z.number().int().positive(),
  text: z.string().max(20000).refine(s => s.trim().length > 0, 'Highlight some lyrics first.'),
  focus: focusSchema, question: z.string().max(2000).default(''), parent_id: z.uuid().nullable().default(null),
}).strict()
export const feedbackInput = z.object({
  event_id: z.uuid(), rating: z.enum(['like', 'dislike']),
  category: z.enum(['misunderstood', 'assumptions', 'generic', 'inaccurate', 'focus', 'tone', 'other']).nullable().default(null),
  explanation: z.string().max(4000).default(''), correction: z.string().max(10000).default(''),
}).strict().refine(v => v.rating !== 'dislike' || (v.category && v.explanation.trim()), 'Choose a reason and explain what was unhelpful.')
export type CritiqueInput = z.infer<typeof critiqueInput>
export type FeedbackInput = z.infer<typeof feedbackInput>
export type Focus = keyof typeof focuses
export type Outcome = z.infer<typeof outcomeSchema>
export type Feedback = FeedbackInput & { created_at: string }
export interface Critique {
  id: string; draft_id: number | null; input: CritiqueInput; status: Outcome; created_at: string;
  delivery?: 'immediate' | 'batch';
  response: string | null; error: string | null; feedback: Feedback | null; consent: boolean;
}
export interface CritiqueConfig { available: boolean; message: string | null; consent: boolean; batch_enabled?: boolean }
export interface CritiqueExport {
  schema_version: 1; id: string; owner_id: string; draft_id: number | null;
  input: CritiqueInput; audit: Record<string, unknown>; result: Record<string, unknown> | null;
  status: Outcome; created_at: string; consent: boolean; consent_epoch: number;
  feedback_history: Feedback[];
}
