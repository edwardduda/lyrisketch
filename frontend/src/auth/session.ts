import type { Session } from '@supabase/supabase-js'

// The epoch also invalidates completed requests whose responses arrive after logout.
let session: Session | null = null
let epoch = 0
const requests = new Set<AbortController>()
export const SESSION_EXPIRED_EVENT = 'songcraft:session-expired'

export function setApiSession(next: Session | null) {
  if (session?.user.id !== next?.user.id || Boolean(session) !== Boolean(next)) {
    epoch++
    for (const controller of requests) controller.abort()
    requests.clear()
  }
  session = next
}

export const sessionEpoch = () => epoch
export const currentUserId = () => session?.user.id ?? null

export function beginRequest() {
  const controller = new AbortController()
  const started = epoch
  const token = session?.access_token
  requests.add(controller)
  return {
    token,
    signal: controller.signal,
    current: () => started === epoch,
    finish: () => requests.delete(controller),
  }
}
