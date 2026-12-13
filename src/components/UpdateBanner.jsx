import { useRegisterSW } from 'virtual:pwa-register/react'

const CHECK_EVERY_MS = 60 * 60 * 1000 // look for a new version hourly while the app stays open

// Tells you when a newer version of the app has been downloaded, and reloads on tap.
export default function UpdateBanner() {
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return
      setInterval(() => registration.update().catch(() => {}), CHECK_EVERY_MS)
      // also check whenever you come back to the app
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') registration.update().catch(() => {})
      })
    },
  })

  if (!needRefresh) return null
  return (
    <div className="update-banner" role="status">
      <span>A new version of the app is available.</span>
      <button type="button" onClick={() => updateServiceWorker(true)}>Reload</button>
    </div>
  )
}
