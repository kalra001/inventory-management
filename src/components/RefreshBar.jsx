// "Updated 10:42 · ↻ Refresh" for pages that show a report. If a background refresh
// fails, the old data stays on screen and this says so.
function formatTime(date) {
  if (!date) return '—'
  return date.toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  })
}

export default function RefreshBar({ updatedAt, onRefresh, refreshing, failed }) {
  return (
    <div className="refresh-bar">
      <span className={failed ? 'error' : 'hint'}>
        {failed ? `Couldn't refresh — showing data from ${formatTime(updatedAt)}` : `Updated ${formatTime(updatedAt)}`}
      </span>
      <button type="button" className="refresh-btn" onClick={onRefresh} disabled={refreshing}>
        {refreshing ? 'Refreshing…' : '↻ Refresh'}
      </button>
    </div>
  )
}
