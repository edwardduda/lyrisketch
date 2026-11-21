import { createContext, useContext } from 'react'

export interface Account {
  id: string
  email: string
  profile: { first_name: string; last_name: string } | null
}

export const AuthContext = createContext<{ account: Account; signingOut: boolean; signOut: () => Promise<void>; deleteAccount?: (password: string) => Promise<void> } | null>(null)

export function useAuth() {
  const auth = useContext(AuthContext)
  if (!auth) throw new Error('Account is unavailable outside the workspace.')
  return auth
}
