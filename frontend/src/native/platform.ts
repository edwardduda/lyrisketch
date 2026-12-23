import { Capacitor, registerPlugin } from '@capacitor/core'
import type { RhymeMode, RhymeSuggestion } from '../api/types'

export const isIOS = Capacitor.getPlatform() === 'ios'
export const apiOrigin = isIOS ? (import.meta.env.VITE_IOS_API_ORIGIN || 'https://lyrisketch.com').replace(/\/$/, '') : ''
export const apiURL = (path: string) => `${apiOrigin}/api${path}`
export const mobileCallback = 'https://lyrisketch.com/auth/ios-callback'

interface StoreOptions { key: string; secure?: boolean }
const bridge = registerPlugin<{
  get(options: StoreOptions): Promise<{ value: string | null }>
  set(options: StoreOptions & { value: string }): Promise<void>
  remove(options: StoreOptions): Promise<void>
}>('WorkspaceBridge')

/** On-device rhyme model (frontend/ios/App/App/RhymeBridge.swift). */
export const rhymeBridge = registerPlugin<{
  find(options: { word: string; mode: RhymeMode; k: number }): Promise<{ results: RhymeSuggestion[] }>
  warmUp(): Promise<void>
}>('RhymeBridge')

export const storage = (secure = false) => ({
  getItem: async (key: string) => (await bridge.get({ key, secure })).value,
  setItem: (key: string, value: string) => bridge.set({ key, value, secure }),
  removeItem: (key: string) => bridge.remove({ key, secure }),
})

export async function copyLyrics(text: string) {
  if (!isIOS) return navigator.clipboard.writeText(text)
  const { Clipboard } = await import('@capacitor/clipboard')
  await Clipboard.write({ string: text })
}

export async function exportLyrics(filename: string, text: string) {
  if (isIOS) {
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem')
    const { Share } = await import('@capacitor/share')
    const safeName = filename.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 180) + '.txt'
    const path = `exports/${crypto.randomUUID()}/${safeName}`
    const { uri } = await Filesystem.writeFile({ path, data: text, directory: Directory.Cache, encoding: Encoding.UTF8, recursive: true })
    try { await Share.share({ title: filename, files: [uri] }) }
    finally { await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => {}) }
    return
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename + '.txt'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
