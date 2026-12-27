import { useMemo, useState } from 'react'
import { buildStockGroups, buildStockListText, DEFAULT_LOW_AT } from '../lib/stockList'

// Builds the available-stock message for WhatsApp from live stock. Read-only: nothing is saved.
export default function StockShareList({ rows }) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('Available Mill Pack Stock')
  const [lowAt, setLowAt] = useState(DEFAULT_LOW_AT)
  const [excluded, setExcluded] = useState([])
  const [copied, setCopied] = useState(false)

  const allGroups = useMemo(() => buildStockGroups(rows), [rows])
  const groups = useMemo(() => allGroups.filter((g) => !excluded.includes(g.variety)), [allGroups, excluded])
  const low = Number(lowAt) >= 0 ? Number(lowAt) : DEFAULT_LOW_AT
  const text = useMemo(() => buildStockListText(groups, { title, lowAt: low }), [groups, title, low])

  function toggle(variety) {
    setExcluded((ex) => (ex.includes(variety) ? ex.filter((v) => v !== variety) : [...ex, variety]))
    setCopied(false)
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const el = document.getElementById('stock-share-text')
      if (el) { el.select(); document.execCommand('copy') }
    }
    setCopied(true)
  }

  if (!open) {
    return <button type="button" onClick={() => setOpen(true)}>WhatsApp list</button>
  }

  return (
    <div className="panel" style={{ flexBasis: '100%' }}>
      <div className="panel-head">
        <h2 style={{ margin: 0 }}>WhatsApp stock list</h2>
        <button type="button" onClick={() => setOpen(false)}>Close</button>
      </div>
      <p className="hint">Built from live stock after holds and pending dispatch. Items with no stock are left out.</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', margin: '0.5rem 0' }}>
        <label>Heading <input value={title} onChange={(e) => { setTitle(e.target.value); setCopied(false) }} /></label>
        <label>Show packets when ≤ <input type="number" min="0" value={lowAt} style={{ width: '5rem' }} onChange={(e) => { setLowAt(e.target.value); setCopied(false) }} /></label>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', margin: '0.5rem 0' }}>
        {allGroups.map((g) => (
          <label key={g.variety}>
            <input type="checkbox" checked={!excluded.includes(g.variety)} onChange={() => toggle(g.variety)} /> {g.variety}
          </label>
        ))}
      </div>
      <textarea id="stock-share-text" readOnly value={text} rows={16} style={{ width: '100%', fontFamily: 'inherit' }} />
      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem', flexWrap: 'wrap' }}>
        <button type="button" onClick={copy}>{copied ? 'Copied ✓' : 'Copy'}</button>
      </div>
    </div>
  )
}
