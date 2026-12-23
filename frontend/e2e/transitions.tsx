// Browser-only fixture: npm run dev, then /e2e/transitions.html?delay=1200.
// Every API method is replaced; this page never contacts a backend or AI service.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthContext } from '../src/auth/AuthContext'
import { api } from '../src/api/client'
import type { Draft, SongDetail } from '../src/api/types'
import App from '../src/App'
import '../src/themes.css'
import '../src/index.css'

const delay = Math.max(0, Number(new URLSearchParams(location.search).get('delay') ?? 1200))
const wait = async <T,>(value: T) => { await new Promise(resolve => setTimeout(resolve, delay)); return value }
const projects = [{ id: 1, name: 'Transition studies', color: '#7cb4f0', sort: 0 }]
const drafts: Draft[] = [1, 2, 3, 4].map(id => ({ id, song_id: id === 4 ? 1 : id, ordinal: id === 4 ? 1 : 0, name: id === 4 ? 'Second draft' : 'Original', is_scaffold: id !== 4, updated_at: '2026-10-26T12:00:00Z', content: `[Verse]\n${['', 'The light moves over water', 'The rain has reached the window', 'The morning finds the garden', 'The light rests on the water'][id]}\nWe find a little time\n\n[Chorus]\nThe words are waiting here\nOne line after another` }))
const songs: SongDetail[] = ['Waterlight', 'Window rain', 'Morning garden'].map((title, i) => ({ id: i + 1, project_id: 1, title, updated_at: '2026-10-26T12:00:00Z', drafts: drafts.filter(d => d.song_id === i + 1) }))
for (const key of Object.keys(api) as (keyof typeof api)[]) {
  Object.assign(api, { [key]: async () => { throw new Error(`The local transition fixture does not implement ${key}.`) } })
}
Object.assign(api, {
  overrides: () => wait([]),
  health: async () => ({ ok: true }),
  projects: () => wait(projects),
  songs: ({ q }: { q?: string }) => wait(songs.filter(s => !q || s.title.toLowerCase().includes(q.toLowerCase()))),
  song: (id: number) => wait(songs.find(s => s.id === id)!),
  draft: (id: number) => wait(drafts.find(d => d.id === id)!),
  revisions: () => wait([{ id: 1, content: '[Verse]\nEarlier words', created_at: '2026-10-26T11:00:00Z' }, { id: 2, content: '[Verse]\nCurrent words', created_at: '2026-10-26T12:00:00Z' }]),
  analysis: (id: number) => wait({ lines: [], sections: [], is_scaffold: id !== 4, has_scaffold: true }),
  saveDraft: (id: number, patch: Partial<Draft>) => wait(Object.assign(drafts.find(d => d.id === id)!, patch)),
  critiqueConfig: () => wait({ available: false, message: 'Local preview: critique submission is disabled.', consent: false }),
  critiques: () => wait([]),
})
const cache = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={cache}><AuthContext.Provider value={{ account: { id: 'local-transition-qa', email: 'local@example.test', profile: { first_name: 'Local', last_name: 'Preview' } }, signingOut: false, signOut: async () => {} }}><App /></AuthContext.Provider></QueryClientProvider></StrictMode>)
