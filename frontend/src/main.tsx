import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import Auth from './auth/Auth'
import './themes.css'
import './index.css'
import './auth/auth.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Auth />
  </StrictMode>,
)
