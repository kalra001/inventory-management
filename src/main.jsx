import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles.css'

// apply the saved theme before the first paint so there is no light flash
try {
  if (localStorage.getItem('theme') === 'dark') document.documentElement.dataset.theme = 'dark'
} catch { /* storage blocked: stay on the light theme */ }

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
