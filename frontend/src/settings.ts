import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'
import type { ThemeMode, ThemeTokens } from './lib/palette'

export type BuiltinThemeId =
  | 'system'
  | 'light'
  | 'dark'
  | 'cyberpunk'
  | 'frost'
  | 'sunset'
  | 'midnight'
  | 'sepia'

export type CustomThemeId = `custom-${string}`
export type ThemeId = BuiltinThemeId | CustomThemeId

/** A theme generated from a user's image. Only the tokens are kept, not the image. */
export interface CustomTheme {
  id: CustomThemeId
  name: string
  mode: ThemeMode
  tokens: ThemeTokens
}

export const CUSTOM_NAME_MAX = 32

export const isCustomTheme = (id: ThemeId): id is CustomThemeId => id.startsWith('custom-')

export type Lens = 'auto' | 'meter' | 'scaffold'

export const THEMES: { id: BuiltinThemeId; label: string; swatch: [string, string, string] }[] = [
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
  showSyllables: boolean
  showUnderlines: boolean
  showRhymes: boolean
  customThemes: CustomTheme[]
  set: (patch: Partial<Pick<SettingsState, 'theme' | 'underlineWidth' | 'lens' | 'showRhymes' | 'showSyllables' | 'showUnderlines'>>) => void
  /** Saves a new custom theme and switches to it. */
  addCustomTheme: (theme: Omit<CustomTheme, 'id'>) => void
  renameCustomTheme: (id: CustomThemeId, name: string) => void
  deleteCustomTheme: (id: CustomThemeId) => void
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
      showRhymes: true, showSyllables: true, showUnderlines: true,
      customThemes: [],
      set: (patch) => set(patch),
      addCustomTheme: (theme) => {
        const id: CustomThemeId = `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
        set((s) => ({ customThemes: [...s.customThemes, { ...theme, id }], theme: id }))
      },
      renameCustomTheme: (id, name) => {
        const trimmed = name.trim().slice(0, CUSTOM_NAME_MAX)
        if (!trimmed) return
        set((s) => ({ customThemes: s.customThemes.map((t) => (t.id === id ? { ...t, name: trimmed } : t)) }))
      },
      deleteCustomTheme: (id) =>
        set((s) => ({
          customThemes: s.customThemes.filter((t) => t.id !== id),
          theme: s.theme === id ? 'system' : s.theme,
        })),
    }),
    {
      name: 'songcraft-settings',
      storage: createJSONStorage(() => safeStorage),
      partialize: ({ theme, underlineWidth, lens, showRhymes, showSyllables, showUnderlines, customThemes }) => ({
        theme,
        underlineWidth,
        lens,
        showRhymes, showSyllables, showUnderlines,
        customThemes,
      }),
    },
  ),
)

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)')

export function resolveTheme(theme: BuiltinThemeId): Exclude<BuiltinThemeId, 'system'> {
  if (theme !== 'system') return theme
  return darkQuery().matches ? 'dark' : 'light'
}

/**
 * Keeps <html data-theme> and the underline width in sync with settings. Custom themes set
 * data-theme="custom" and write their tokens as inline custom properties on <html>.
 */
export function applySettings(): () => void {
  let inlineTokens: string[] = []
  const apply = () => {
    const { theme, underlineWidth, customThemes } = useSettings.getState()
    const root = document.documentElement
    const custom = isCustomTheme(theme) ? customThemes.find((t) => t.id === theme) : undefined
    for (const name of inlineTokens) root.style.removeProperty(name)
    inlineTokens = []
    if (custom) {
      for (const [name, value] of Object.entries(custom.tokens)) {
        root.style.setProperty(name, value)
        inlineTokens.push(name)
      }
      root.dataset.theme = 'custom'
    } else {
      // A custom id whose theme was removed falls back to following the system.
      root.dataset.theme = resolveTheme(isCustomTheme(theme) ? 'system' : theme)
    }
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
