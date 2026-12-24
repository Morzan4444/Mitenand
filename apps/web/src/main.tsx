import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { createQueryClient } from './api/queries'
import { App } from './App'
import { registerServiceWorker } from './pwa'
import './styles/tokens.css'
import './styles/base.css'
import './styles/components.css'
import './styles/layout.css'

if (import.meta.env.PROD) registerServiceWorker()

// "Back" can bring a page back as it was when it was left, perhaps by another person.
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return
  // Otherwise the old content would show until the page has loaded again.
  document.documentElement.hidden = true
  window.location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={createQueryClient()}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
