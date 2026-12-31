import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles.css'
import './quickAsk.css'
import { applyStoredLook } from './look'
import { QuickAskPage } from './QuickAskPage'

applyStoredLook()

const host = document.getElementById('root')
if (!host) throw new Error('manor: #root is missing from quick-ask.html')

createRoot(host).render(
  <StrictMode>
    <QuickAskPage />
  </StrictMode>,
)
