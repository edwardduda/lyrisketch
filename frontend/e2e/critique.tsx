// Local browser QA only. Not imported by the production entry point.
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Session } from '@supabase/supabase-js'
import { AuthContext } from '../src/auth/AuthContext'
import { setApiSession } from '../src/auth/session'
import App from '../src/App'
import '../src/themes.css'
import '../src/index.css'
const id = '11111111-1111-4111-8111-111111111111'
setApiSession({ access_token: id, user: { id } } as Session)
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><AuthContext.Provider value={{ account: { id, email: 'local@example.test', profile: { first_name: 'Local', last_name: 'Writer' } }, signingOut: false, signOut: async () => {} }}><App /></AuthContext.Provider></QueryClientProvider>)
