import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import Auth from './auth/Auth'
import { isIOS } from './native/platform'
import './themes.css'
import './index.css'
import './auth/auth.css'

if (isIOS) document.documentElement.dataset.platform = 'ios'
createRoot(document.getElementById('root')!).render(isIOS ? <Auth /> : <StrictMode><Auth /></StrictMode>)
