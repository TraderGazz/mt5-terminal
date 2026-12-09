import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Service-worker recovery is registered in index.html, before the module loads.
if (performance.mark) performance.mark('terminal:module');
createRoot(document.getElementById('root')!).render(<App />)
