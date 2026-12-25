import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import { useRefreshOnReturn } from '../hooks/useRefreshOnReturn'
import { useAuth } from '../hooks/useAuth'
import { todayStr, kgOf } from '../lib/csv'
import SearchableSelect from '../components/SearchableSelect'
import { varietyWords, parseEntryText, findProducts, explainNoMatch } from '../lib/quickEntry'

const num = (n) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })

function evalLine(line, products, words) {
  const parsed = parseEntryText(line.text, words)
  if (parsed.empty) return { status: 'empty' }
  if (parsed.errors.length) return { status: 'error', message: parsed.errors[0] }
  if (parsed.missing.length) return { status: 'incomplete', message: `Still needs: ${parsed.missing.join(', ')}` }
  const { candidates, approx } = findProducts(parsed, products)
  if (candidates.length === 0) return { status: 'error', message: explainNoMatch(parsed, products) }
  const product = candidates.length === 1 ? candidates[0] : candidates.find((c) => c.product_id === line.pick) || null
  if (!product) return { status: 'pick', candidates, message: 'More than one product fits. Add the packet weight to the line, or pick one:' }
  return { status: 'ok', product, approx, packets: parsed.packets, notes: parsed.notes }
}

// Type a godown sheet as written and save all of its lines at once. Nothing is saved until Save.
export default function QuickEntry() {
  const { user } = useAuth()
  const nextId = useRef(1)
  const mkLine = () => ({ id: nextId.current++, text: '', pick: '', po: '' })
  const mkChallan = () => ({ id: nextId.current++, challan_no: '', vehicle: '', remarks: '', lines: [mkLine()] })

  const [mode, setMode] = useState('dispatch') // 'dispatch' | 'receipt'
  const [date, setDate] = useState(todayStr())
  const [challans, setChallans] = useState(() => [mkChallan()])
  const [products, setProducts] = useState([])
  const [openPoItems, setOpenPoItems] = useState([]) // open PO items that have an SO number
  const [dupInfo, setDupInfo] = useState({})
  const [focusId, setFocusId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)
  const [photoUrl, setPhotoUrl] = useState(null)
  const [zoom, setZoom] = useState(100)

  const isDispatch = mode === 'dispatch'
  const table = isDispatch ? 'dispatches' : 'receipts'

  useEffect(() => { loadProducts() }, [])
  useRefreshOnReturn(() => { loadProducts(); if (!isDispatch) loadPoItems() })
  useEffect(() => { if (!isDispatch) loadPoItems() }, [isDispatch])
  useEffect(() => () => { if (photoUrl) URL.revokeObjectURL(photoUrl) }, [photoUrl])

  useEffect(() => {
    if (!focusId) return
    document.getElementById(focusId)?.focus()
    setFocusId(null)
  }, [focusId])

  async function loadProducts() {
    const { data } = await fetchAll(() => supabase
      .from('stock_summary')
      .select('product_id, variety, gsm, size_cm, size_in, packet_weight, packets_in_stock, packets_available')
      .eq('active', true)
      .order('product_id'))
    setProducts(data ?? [])
  }

  // like the Receipts page, only POs whose SO number has arrived, and only items still open
  async function loadPoItems() {
    const { data } = await fetchAll(() => supabase
      .from('po_item_status')
      .select('po_item_id, po_id, po_number, so_number, product_id, balance_kg, closed')
      .eq('closed', false)
      .not('so_number', 'is', null)
      .order('so_number')
      .order('po_item_id'))
    setOpenPoItems(data ?? [])
  }

  const words = useMemo(() => varietyWords(products), [products])

  const evaluated = useMemo(() => {
    const out = challans.map((c) => ({ ...c, lines: c.lines.map((l) => ({ ...l, r: evalLine(l, products, words) })) }))
    // dispatches: all lines of the sheet together may not exceed stock
    const need = {}
    for (const c of out) for (const l of c.lines) if (l.r.status === 'ok') need[l.r.product.product_id] = (need[l.r.product.product_id] || 0) + l.r.packets
    for (const c of out) {
      for (const l of c.lines) {
        if (l.r.status !== 'ok') continue
        const p = l.r.product
        const total = need[p.product_id]
        if (isDispatch) {
          if (total > Number(p.packets_in_stock)) l.r = { ...l.r, stockError: `Only ${num(p.packets_in_stock)} in stock, and this sheet dispatches ${num(total)} of it.` }
          else if (total > Number(p.packets_available)) l.r = { ...l.r, stockWarn: `Only ${num(p.packets_available)} available after holds; this sheet dispatches ${num(total)}.` }
        } else {
          // PO for this line: what you picked; if you picked nothing and only one open PO has
          // this product, that one is filled in (shown, and you can change it or choose No PO)
          const items = openPoItems.filter((i) => i.product_id === p.product_id)
          const sel = l.po
          const valid = sel === 'none' || (sel && items.some((i) => String(i.po_item_id) === String(sel)))
          const eff = valid ? sel : ''
          const item = eff === 'none' ? null
            : eff ? items.find((i) => String(i.po_item_id) === String(eff))
              : items.length === 1 ? items[0] : null
          const poOptions = [{ value: 'none', label: 'No PO' }, ...items.map((i) => ({ value: i.po_item_id, label: `${i.so_number} (${i.po_number}) — balance ${num(i.balance_kg)} kg` }))]
          l.r = { ...l.r, poItems: items, poOptions, poItem: item, poAuto: !eff && !!item, poNone: eff === 'none' }
        }
      }
    }
    return out
  }, [challans, products, words, isDispatch, openPoItems])

  const allLines = evaluated.flatMap((c) => c.lines)
  const okLines = allLines.filter((l) => l.r.status === 'ok')
  const blockers = allLines.filter((l) => !['empty', 'ok'].includes(l.r.status) || l.r.stockError).length
  const totalPackets = okLines.reduce((s, l) => s + l.r.packets, 0)
  const totalKg = okLines.reduce((s, l) => s + (l.r.product.packet_weight != null ? kgOf(l.r.packets, l.r.product.packet_weight) : 0), 0)

  function patchChallan(cid, patch) {
    setChallans((cs) => cs.map((c) => (c.id === cid ? { ...c, ...patch } : c)))
  }
  function patchLine(cid, lid, patch) {
    setChallans((cs) => cs.map((c) => (c.id === cid ? { ...c, lines: c.lines.map((l) => (l.id === lid ? { ...l, ...patch } : l)) } : c)))
  }
  function addLine(cid, focus = true) {
    const line = mkLine()
    setChallans((cs) => cs.map((c) => (c.id === cid ? { ...c, lines: [...c.lines, line] } : c)))
    if (focus) setFocusId(`qe-l-${line.id}`)
  }
  function removeLine(cid, lid) {
    setChallans((cs) => cs.map((c) => {
      if (c.id !== cid) return c
      const lines = c.lines.filter((l) => l.id !== lid)
      return { ...c, lines: lines.length ? lines : [mkLine()] }
    }))
  }
  function addChallan() {
    const c = mkChallan()
    setChallans((cs) => [...cs, c])
    setFocusId(`qe-c-${c.id}-no`)
  }
  function removeChallan(cid) {
    setChallans((cs) => (cs.length > 1 ? cs.filter((c) => c.id !== cid) : [mkChallan()]))
  }

  function onLineKey(e, c, l, idx) {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const next = c.lines[idx + 1]
    if (next) setFocusId(`qe-l-${next.id}`)
    else if (l.text.trim()) addLine(c.id)
  }

  async function checkDuplicate(c) {
    const no = c.challan_no.trim()
    if (!no) { setDupInfo((d) => ({ ...d, [c.id]: null })); return }
    const { data } = await supabase.from(table).select('date').eq('challan_no', no)
    setDupInfo((d) => ({ ...d, [c.id]: data && data.length ? { n: data.length, dates: [...new Set(data.map((r) => r.date))].join(', ') } : null }))
  }

  function onPhoto(e) {
    const f = e.target.files?.[0]
    if (!f) return
    setPhotoUrl(URL.createObjectURL(f))
    setZoom(100)
  }

  async function save() {
    setError(null)
    setMessage(null)
    const rows = []
    for (const c of evaluated) {
      for (const l of c.lines) {
        if (l.r.status !== 'ok') continue
        const row = {
          product_id: l.r.product.product_id,
          date,
          packets: l.r.packets,
          vehicle: c.vehicle.trim() || null,
          challan_no: c.challan_no.trim() || null,
          remarks: c.remarks.trim() || null,
          edited_by: user.id,
        }
        if (!isDispatch) row.po_item_id = l.r.poItem ? l.r.poItem.po_item_id : null
        rows.push(row)
      }
    }
    if (rows.length === 0 || blockers > 0) return

    const warnings = []
    const nos = [...new Set(rows.map((r) => r.challan_no).filter(Boolean))]
    if (nos.length) {
      const { data, error: dupErr } = await supabase.from(table).select('challan_no').in('challan_no', nos)
      if (dupErr) { setError(dupErr.message); return }
      const counts = {}
      for (const r of data ?? []) counts[r.challan_no] = (counts[r.challan_no] || 0) + 1
      for (const [no, n] of Object.entries(counts)) warnings.push(`Challan ${no} already has ${n} ${isDispatch ? 'dispatch' : 'receipt'} line${n === 1 ? '' : 's'}.`)
    }
    const noChallan = rows.filter((r) => !r.challan_no).length
    if (noChallan) warnings.push(`${noChallan} line${noChallan === 1 ? ' has' : 's have'} no challan number.`)
    for (const l of okLines) if (l.r.stockWarn) warnings.push(`${l.r.product.product_id}: ${l.r.stockWarn}`)
    if (warnings.length && !window.confirm(`${[...new Set(warnings)].join('\n')}\n\nSave anyway?`)) return

    setBusy(true)
    const { error: insErr } = await supabase.from(table).insert(rows)
    setBusy(false)
    if (insErr) { setError(`Nothing was saved. ${insErr.message}`); return }
    setMessage(`Saved ${rows.length} line${rows.length === 1 ? '' : 's'} (${num(totalPackets)} packets) as ${isDispatch ? 'dispatches' : 'receipts'} dated ${date}.`)
    setChallans([mkChallan()])
    setDupInfo({})
    loadProducts()
  }

  return (
    <div className="page">
      <h1>Quick entry</h1>
      <p className="hint">Type a godown sheet the way it is written. Nothing is saved until you press Save.</p>

      <div className="qe-top">
        <div className="qe-tabs">
          <button type="button" className={isDispatch ? 'qe-tab on' : 'qe-tab'} onClick={() => { setMode('dispatch'); setDupInfo({}) }}>Dispatches</button>
          <button type="button" className={!isDispatch ? 'qe-tab on' : 'qe-tab'} onClick={() => { setMode('receipt'); setDupInfo({}) }}>Receipts</button>
        </div>
        <label className="qe-inline">Sheet date <input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      </div>

      <div className="qe-grid">
        <div className="panel qe-photo">
          <div className="panel-head">
            <strong>Sheet photo</strong>
            {photoUrl && (
              <span className="qe-zoom">
                <button type="button" onClick={() => setZoom((z) => Math.max(50, z - 25))}>−</button>
                {zoom}%
                <button type="button" onClick={() => setZoom((z) => Math.min(400, z + 25))}>+</button>
                <button type="button" onClick={() => setPhotoUrl(null)}>Remove</button>
              </span>
            )}
          </div>
          {!photoUrl && (
            <>
              <p className="hint">Pick the photo to see it beside the entry boxes. It stays on this device: it is not uploaded, read or stored.</p>
              <input type="file" accept="image/*" onChange={onPhoto} />
            </>
          )}
          {photoUrl && <div className="qe-photo-box"><img src={photoUrl} alt="Godown sheet" style={{ width: `${zoom}%` }} /></div>}
        </div>

        <div className="qe-sheet">
          {evaluated.map((c) => (
            <div className="panel qe-challan" key={c.id}>
              <div className="qe-challan-head">
                <label>Challan No.
                  <input
                    id={`qe-c-${c.id}-no`}
                    value={c.challan_no}
                    onChange={(e) => { patchChallan(c.id, { challan_no: e.target.value }); setDupInfo((d) => ({ ...d, [c.id]: null })) }}
                    onBlur={() => checkDuplicate(c)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setFocusId(`qe-c-${c.id}-veh`) } }}
                  />
                </label>
                <label>Vehicle
                  <input
                    id={`qe-c-${c.id}-veh`}
                    value={c.vehicle}
                    onChange={(e) => patchChallan(c.id, { vehicle: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setFocusId(`qe-c-${c.id}-rem`) } }}
                  />
                </label>
                <label>Remarks
                  <input
                    id={`qe-c-${c.id}-rem`}
                    value={c.remarks}
                    onChange={(e) => patchChallan(c.id, { remarks: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setFocusId(`qe-l-${c.lines[0].id}`) } }}
                  />
                </label>
                <button type="button" className="danger" onClick={() => removeChallan(c.id)} title="Remove this challan">✕</button>
              </div>
              {dupInfo[c.id] && <p className="error qe-note">⚠ Challan {c.challan_no.trim()} already has {dupInfo[c.id].n} {isDispatch ? 'dispatch' : 'receipt'} line{dupInfo[c.id].n === 1 ? '' : 's'} (dated {dupInfo[c.id].dates}).</p>}

              {c.lines.map((l, idx) => (
                <div className="qe-line" key={l.id}>
                  <div className="qe-line-row">
                    <input
                      id={`qe-l-${l.id}`}
                      value={l.text}
                      placeholder="endura 58.5x91.4 350 18.7 22x3,1x1 => 67"
                      onChange={(e) => patchLine(c.id, l.id, { text: e.target.value, pick: '' })}
                      onKeyDown={(e) => onLineKey(e, c, l, idx)}
                      autoComplete="off"
                      autoCapitalize="off"
                    />
                    <button type="button" onClick={() => removeLine(c.id, l.id)} title="Remove this line">✕</button>
                  </div>
                  {l.r.status === 'incomplete' && <p className="hint qe-note">{l.r.message}</p>}
                  {l.r.status === 'error' && <p className="error qe-note">{l.r.message}</p>}
                  {l.r.status === 'pick' && (
                    <p className="qe-note">
                      <span className="error">{l.r.message}</span>{' '}
                      <select value={l.pick} onChange={(e) => patchLine(c.id, l.id, { pick: e.target.value })}>
                        <option value="">Choose…</option>
                        {l.r.candidates.map((p) => <option key={p.product_id} value={p.product_id}>{p.product_id} — {p.packet_weight} kg</option>)}
                      </select>
                    </p>
                  )}
                  {l.r.status === 'ok' && (
                    <p className="qe-note qe-ok">
                      ✓ {l.r.product.product_id} · {l.r.product.variety} · {l.r.product.size_cm} cm · {l.r.product.gsm} gsm · {l.r.product.packet_weight} kg
                      {' → '}<strong>{num(l.r.packets)} packets</strong>
                      {l.r.product.packet_weight != null && ` (${num(kgOf(l.r.packets, l.r.product.packet_weight))} kg)`}
                      {l.r.approx && <span className="hint"> · size matched approximately</span>}
                      {l.r.notes.length > 0 && <span className="hint"> · {l.r.notes.join(' ')}</span>}
                      {isDispatch && <span className="hint"> · in stock {num(l.r.product.packets_in_stock)}, after holds {num(l.r.product.packets_available)}</span>}
                      {l.r.stockError && <span className="error"> · {l.r.stockError}</span>}
                      {l.r.stockWarn && <span className="error"> · ⚠ {l.r.stockWarn}</span>}
                    </p>
                  )}
                  {!isDispatch && l.r.status === 'ok' && (
                    <div className="qe-po">
                      <span className="hint">PO (optional)</span>
                      <SearchableSelect
                        options={l.r.poOptions}
                        value={l.r.poNone ? 'none' : l.r.poItem ? l.r.poItem.po_item_id : ''}
                        onChange={(v) => patchLine(c.id, l.id, { po: String(v) })}
                        placeholder={l.r.poItems.length ? 'Type SO / PO number to search…' : 'No open PO has this product'}
                        disabled={l.r.poItems.length === 0}
                      />
                      {l.r.poAuto && <span className="hint">Filled in: the only open PO with this product.</span>}
                    </div>
                  )}
                </div>
              ))}
              <button type="button" onClick={() => addLine(c.id)}>+ Add item</button>
            </div>
          ))}

          <div className="qe-actions">
            <button type="button" onClick={addChallan}>+ New challan</button>
            <button type="button" onClick={() => { setChallans([mkChallan()]); setDupInfo({}); setError(null); setMessage(null) }}>Clear all</button>
          </div>

          <div className="panel qe-summary">
            <strong>{okLines.length} line{okLines.length === 1 ? '' : 's'} ready · {num(totalPackets)} packets · {num(totalKg)} kg</strong>
            {blockers > 0 && <span className="error"> · {blockers} line{blockers === 1 ? '' : 's'} need attention</span>}
            <div>
              <button type="button" onClick={save} disabled={busy || okLines.length === 0 || blockers > 0}>
                {busy ? 'Saving…' : `Save ${okLines.length} ${isDispatch ? 'dispatch' : 'receipt'} line${okLines.length === 1 ? '' : 's'}`}
              </button>
            </div>
            {error && <p className="error">{error}</p>}
            {message && <p className="hint">{message}</p>}
          </div>
        </div>
      </div>
    </div>
  )
}
