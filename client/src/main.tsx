import { traceMobileBoot } from '@/lib/mobileTrace'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Legacy service-worker retirement runs in index.html, before the module loads.
traceMobileBoot();
createRoot(document.getElementById('root')!).render(<App />)
