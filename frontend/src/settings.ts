import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'

export type ThemeId =
  | 'system'
  | 'light'
  | 'dark'
  | 'cyberpunk'
  | 'frost'
  | 'sunset'
  | 'midnight'
  | 'sepia'

export type Lens = 'auto' | 'meter' | 'scaffold'

export const THEMES: { id: ThemeId; label: string; swatch: [string, string, string] }[] = [
  { id: 'system', label: 'System', swatch: ['#fbfaf7', '#1c2225', '#2e4a4c'] },
  { id: 'light', label: 'Light', swatch: ['#fbfaf7', '#1e2a2d', '#2e4a4c'] },
  { id: 'dark', label: 'Dark', swatch: ['#1c2225', '#0f1517', '#cfe0dc'] },
  { id: 'cyberpunk', label: 'Cyberpunk', swatch: ['#170d28', '#07030e', '#ff2bd6'] },
  { id: 'frost', label: 'Frost', swatch: ['#f8fbfd', '#1c3246', '#2b6a9a'] },
  { id: 'sunset', label: 'Sunset', swatch: ['#fff7f1', '#3a1e2b', '#c4513b'] },
  { id: 'midnight', label: 'Midnight', swatch: ['#0f172a', '#04070f', '#8fb4ff'] },
  { id: 'sepia', label: 'Sepia', swatch: ['#f8efdc', '#392d21', '#6b4e2d'] },
]

export const UNDERLINE = { min: 1, max: 6, step: 0.5, default: 2.5 }

interface SettingsState {
  theme: ThemeId
  underlineWidth: number
  lens: Lens
  showRhymes: boolean
  set: (patch: Partial<Omit<SettingsState, 'set'>>) => void
}

// localStorage can be unavailable (private mode, blocked site data); settings then simply
// don't persist.
const safeStorage: StateStorage = {
  getItem: (k) => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  setItem: (k, v) => {
    try {
      localStorage.setItem(k, v)
    } catch {
      /* not persisted */
    }
  },
  removeItem: (k) => {
    try {
      localStorage.removeItem(k)
    } catch {
      /* ignore */
    }
  },
}

/** Per-device display preferences (theme, underline thickness, analysis display). */
export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      theme: 'system',
      underlineWidth: UNDERLINE.default,
      lens: 'auto',
      showRhymes: true,
      set: (patch) => set(patch),
    }),
    {
      name: 'songcraft-settings',
      storage: createJSONStorage(() => safeStorage),
      partialize: ({ theme, underlineWidth, lens, showRhymes }) => ({
        theme,
        underlineWidth,
        lens,
        showRhymes,
      }),
    },
  ),
)

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)')

export function resolveTheme(theme: ThemeId): Exclude<ThemeId, 'system'> {
  if (theme !== 'system') return theme
  return darkQuery().matches ? 'dark' : 'light'
}

/** Keeps <html data-theme> and the underline width in sync with settings. */
export function applySettings(): () => void {
  const apply = () => {
    const { theme, underlineWidth } = useSettings.getState()
    const root = document.documentElement
    root.dataset.theme = resolveTheme(theme)
    root.style.setProperty('--seg-width', `${underlineWidth}px`)
  }
  apply()
  const unsubscribe = useSettings.subscribe(apply)
  const mq = darkQuery()
  mq.addEventListener('change', apply)
  return () => {
    unsubscribe()
    mq.removeEventListener('change', apply)
  }
}
