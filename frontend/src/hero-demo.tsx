// Dev-only page for the homepage hero: `npm run dev`, then open /hero-demo.html.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HeroDemo } from './components/hero/HeroDemo'
import './themes.css'

createRoot(document.getElementById('root')!).render(<StrictMode><HeroDemo /></StrictMode>)
