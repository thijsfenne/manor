import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles.css'
import { CanvasPlayground } from './CanvasPlayground'

const theme = new URLSearchParams(window.location.search).get('theme')
document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark'

const host = document.getElementById('root')
if (!host) throw new Error('manor: #root is missing from canvas-playground.html')

createRoot(host).render(
  <StrictMode>
    <CanvasPlayground />
  </StrictMode>,
)
