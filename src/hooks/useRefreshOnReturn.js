import { useEffect, useRef } from 'react'

// Reloads a page's data when you come back to the app (switch back to the tab, reopen the
// phone app, or the connection returns), so you never keep looking at old numbers.
//  - runs quietly in the background: pass a function that does NOT show a loading screen
//    and does NOT wipe forms, search text or open rows
//  - at most once every `minSeconds` when returning to the app, so quick tab flips don't spam
//  - skipped while the device is offline; a returning connection always refreshes
export function useRefreshOnReturn(refresh, minSeconds = 30) {
  const latest = useRef(refresh)
  useEffect(() => {
    latest.current = refresh
  })

  useEffect(() => {
    let last = Date.now() // the page has just loaded its data
    let running = false

    async function run(force) {
      if (running) return
      if (document.visibilityState === 'hidden') return
      if (navigator.onLine === false) return
      if (!force && Date.now() - last < minSeconds * 1000) return
      running = true
      last = Date.now()
      try {
        await latest.current()
      } catch {
        // a failed background refresh keeps whatever is already on screen
      } finally {
        running = false
      }
    }

    const onVisible = () => {
      if (document.visibilityState === 'visible') run(false)
    }
    const onOnline = () => run(true)
    const onPageShow = (e) => {
      if (e.persisted) run(false)
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [minSeconds])
}
