import { Fragment, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import { rowsToCsv, downloadCsv, todayStr, daysAgoStr } from '../lib/csv'

// Standard stocked sizes (inches). Orientation does not matter: 28*40 also matches 40*28.
const STANDARD_SIZES_IN = [
  '20*38', '21*36', '22*28', '22*32', '23*33', '23*36', '23*39', '25*30',
  '25*33', '25*36', '26*38', '28*36', '28*40', '31.5*41.5',
]
// Varieties that are kept in stock. Anything else (or any other size) is made to order.
const FAMILIES = ['Endura', 'Ultima', 'Easyfold']
const FAMILY_PATTERNS = [
  ['Endura', /endura/i],
  ['Ultima', /ultima/i],
  ['Easyfold', /easy\s*fold/i],
]

const SALES_WINDOWS = [30, 90, 180]

function sizeKey(str) {
  if (!str) return null
  const nums = String(str).replace(/\s+/g, '').split(/[*xX]/).map(Number)
  if (nums.length !== 2 || nums.some((n) => Number.isNaN(n))) return null
  return nums.sort((a, b) => a - b).join('*')
}
const STANDARD_BY_KEY = new Map(STANDARD_SIZES_IN.map((s) => [sizeKey(s), s]))

function familyOf(s) {
  const text = `${s.variety} ${s.product_id}`
  for (const [name, pattern] of FAMILY_PATTERNS) if (pattern.test(text)) return name
  return null
}

const fmt = (n) => Math.round(n).toLocaleString('en-IN')

const STATUS = {
  order: { label: 'Order', rank: 0 },
  coming: { label: 'Covered by SO', rank: 1 },
  ok: { label: 'OK', rank: 2 },
  nosales: { label: 'No recent sales', rank: 3 },
}

const CSV_COLUMNS = [
  { label: 'Status', value: (r) => STATUS[r.status].label },
  { label: 'Variety', value: (r) => r.family },
  { label: 'GSM', value: (r) => r.gsm },
  { label: 'Size (in)', value: (r) => r.sizeIn },
  { label: 'Products (cm sizes)', value: (r) => r.members.map((m) => `${m.product_id} [${m.size_cm}]`).join('; ') },
  { label: 'Available after Hold (kg)', value: (r) => Math.round(r.availableKg) },
  { label: 'In Transit (kg)', value: (r) => Math.round(r.inTransitKg) },
  { label: 'Pending at Mill - not yet dispatched (kg)', value: (r) => Math.round(r.notDispatchedKg) },
  { label: 'Total Coming (kg)', value: (r) => Math.round(r.comingKg) },
  { label: 'Sales per Month (kg)', value: (r) => Math.round(r.avgMonthlyKg) },
  { label: 'Months of Cover (incl. coming)', value: (r) => (r.coverMonths === null ? '' : r.coverMonths.toFixed(1)) },
  { label: 'Suggested Order (kg)', value: (r) => r.suggestedKg },
  { label: 'Open SOs', value: (r) => r.items.map((i) => `${i.so || i.po} ${i.product_id}: ${Math.round(i.balance)} kg`).join('; ') },
]

export default function OrderPlanner() {
  const [stock, setStock] = useState([])
  const [dispatches, setDispatches] = useState([])
  const [poItems, setPoItems] = useState([])
  const [incoming, setIncoming] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  const [salesDays, setSalesDays] = useState(90)
  const [monthsToHold, setMonthsToHold] = useState(1)
  const [search, setSearch] = useState('')
  const [family, setFamily] = useState('')
  const [size, setSize] = useState('')
  const [onlyToOrder, setOnlyToOrder] = useState(false)
  const [showOther, setShowOther] = useState(false)
  const [expanded, setExpanded] = useState(() => new Set())

  useEffect(() => {
    load()
  }, [])

  // dispatches are reloaded when the sales window changes; the rest is loaded once
  useEffect(() => {
    loadDispatches()
  }, [salesDays])

  async function load() {
    setLoading(true)
    const [stockRes, poRes, incRes] = await Promise.all([
      fetchAll(() => supabase
        .from('stock_summary')
        .select('*')
        .eq('active', true)
        .order('product_id', { ascending: true })),
      fetchAll(() => supabase
        .from('po_item_status')
        .select('po_item_id, so_number, po_number, so_date, order_placed_date, product_id, ordered_qty_kg, received_kg, balance_kg, closed')
        .eq('closed', false)
        .order('po_item_id', { ascending: true })),
      fetchAll(() => supabase
        .from('incoming_stock')
        .select('incoming_id, product_id, packets, po_item_id, expected_date, vehicle')
        .eq('received', false)
        .order('incoming_id', { ascending: true })),
    ])
    const err = stockRes.error || poRes.error || incRes.error
    if (err) setError(err.message)
    else {
      setStock(stockRes.data)
      setPoItems(poRes.data)
      setIncoming(incRes.data)
    }
    setLoading(false)
  }

  async function loadDispatches() {
    const { data, error: err } = await fetchAll(() => supabase
      .from('dispatches')
      .select('dispatch_id, product_id, packets')
      .gte('date', daysAgoStr(salesDays))
      .order('dispatch_id', { ascending: true }))
    if (err) setError(err.message)
    else setDispatches(data)
  }

  // one row per variety + GSM + inch size. Products that differ only in cm size are
  // combined, so you can see at a glance whether that item exists and what is coming.
  const rows = useMemo(() => {
    const weight = new Map(stock.map((s) => [s.product_id, Number(s.packet_weight ?? 0)]))

    // kg dispatched per product within the sales window
    const soldKg = new Map()
    for (const d of dispatches) {
      const kg = Number(d.packets) * (weight.get(d.product_id) ?? 0)
      soldKg.set(d.product_id, (soldKg.get(d.product_id) ?? 0) + kg)
    }

    // incoming (in transit): linked to a PO item, or not linked to any SO
    const transitByItem = new Map()
    const unlinked = new Map() // product_id -> { kg, rows }
    for (const i of incoming) {
      const kg = Number(i.packets) * (weight.get(i.product_id) ?? 0)
      if (i.po_item_id) {
        transitByItem.set(i.po_item_id, (transitByItem.get(i.po_item_id) ?? 0) + kg)
      } else {
        const u = unlinked.get(i.product_id) ?? { kg: 0, rows: [] }
        u.kg += kg
        u.rows.push(i)
        unlinked.set(i.product_id, u)
      }
    }

    // open SO items per product. Stock in transit that is linked to an SO is already
    // part of that SO's balance, so it is split out rather than added a second time.
    const itemsByProduct = new Map()
    for (const it of poItems) {
      const balance = Math.max(0, Number(it.balance_kg ?? 0))
      const transit = transitByItem.get(it.po_item_id) ?? 0
      if (balance <= 0 && transit <= 0) continue
      const row = {
        id: it.po_item_id,
        product_id: it.product_id,
        so: it.so_number,
        po: it.po_number,
        soDate: it.so_date ?? it.order_placed_date,
        ordered: Number(it.ordered_qty_kg ?? 0),
        received: Number(it.received_kg ?? 0),
        balance,
        transit,
        notDispatched: Math.max(0, balance - transit),
      }
      if (!itemsByProduct.has(it.product_id)) itemsByProduct.set(it.product_id, [])
      itemsByProduct.get(it.product_id).push(row)
    }

    // per product, then grouped by variety + gsm + inch size
    const groups = new Map()
    for (const s of stock) {
      const fam = familyOf(s)
      const key = sizeKey(s.size_in)
      const standardSize = STANDARD_BY_KEY.has(key)
      const items = itemsByProduct.get(s.product_id) ?? []
      const un = unlinked.get(s.product_id) ?? { kg: 0, rows: [] }
      const inTransitKg = items.reduce((a, i) => a + i.transit, 0) + un.kg
      const notDispatchedKg = items.reduce((a, i) => a + i.notDispatched, 0)

      const member = {
        product_id: s.product_id,
        size_cm: s.size_cm,
        size_in: s.size_in,
        availableKg: Number(s.quantity_after_hold_kg ?? 0),
        holdKg: Number(s.packets_on_hold ?? 0) * Number(s.packet_weight ?? 0),
        inTransitKg,
        notDispatchedKg,
        avgMonthlyKg: 0, // filled below
        soldKg: soldKg.get(s.product_id) ?? 0,
      }

      const groupKey = `${fam ?? s.variety}|${s.gsm ?? ''}|${key ?? s.size_in}`
      let g = groups.get(groupKey)
      if (!g) {
        g = {
          key: groupKey,
          family: fam ?? s.variety,
          stocked: Boolean(fam) && standardSize,
          gsm: s.gsm,
          sizeIn: standardSize ? STANDARD_BY_KEY.get(key) : s.size_in,
          sizeKey: key,
          members: [],
          items: [],
          unlinkedRows: [],
          unlinkedKg: 0,
        }
        groups.set(groupKey, g)
      }
      g.members.push(member)
      g.items.push(...items)
      g.unlinkedRows.push(...un.rows.map((u) => ({ ...u })))
      g.unlinkedKg += un.kg
    }

    const months = salesDays / 30
    const list = []
    for (const g of groups.values()) {
      g.members.forEach((m) => { m.avgMonthlyKg = m.soldKg / months })
      const sum = (f) => g.members.reduce((a, m) => a + m[f], 0)
      const availableKg = sum('availableKg')
      const inTransitKg = sum('inTransitKg')
      const notDispatchedKg = sum('notDispatchedKg')
      const comingKg = inTransitKg + notDispatchedKg
      const avgMonthlyKg = sum('avgMonthlyKg')
      const targetKg = avgMonthlyKg * monthsToHold
      const suggestedKg = Math.max(0, Math.ceil(targetKg - (availableKg + comingKg)))

      let status
      if (avgMonthlyKg <= 0) status = 'nosales'
      else if (suggestedKg > 0) status = 'order'
      else if (availableKg < targetKg) status = 'coming'
      else status = 'ok'

      list.push({
        ...g,
        members: [...g.members].sort((a, b) => String(a.size_cm).localeCompare(String(b.size_cm), undefined, { numeric: true })),
        holdKg: sum('holdKg'),
        availableKg,
        inTransitKg,
        notDispatchedKg,
        comingKg,
        avgMonthlyKg,
        targetKg,
        suggestedKg,
        coverMonths: avgMonthlyKg > 0 ? (availableKg + comingKg) / avgMonthlyKg : null,
        status,
      })
    }
    return list
  }, [stock, dispatches, poItems, incoming, salesDays, monthsToHold])

  const visible = useMemo(() => {
    const tokens = search.toLowerCase().split(/\s+/).filter(Boolean)
    return rows
      .filter((r) => showOther || r.stocked)
      .filter((r) => !family || r.family === family)
      .filter((r) => !size || r.sizeKey === sizeKey(size))
      .filter((r) => !onlyToOrder || r.status === 'order')
      .filter((r) => {
        if (tokens.length === 0) return true
        // both orientations of the size, so "40*28" finds 28*40
        const flipped = r.sizeIn?.split('*').reverse().join('*')
        const hay = [r.family, r.gsm, r.sizeIn, flipped, ...r.members.flatMap((m) => [m.product_id, m.size_cm])]
          .filter((v) => v !== null && v !== undefined)
          .join(' ')
          .toLowerCase()
        return tokens.every((t) => hay.includes(t))
      })
      .sort((a, b) => {
        if (STATUS[a.status].rank !== STATUS[b.status].rank) return STATUS[a.status].rank - STATUS[b.status].rank
        if (a.status === 'order') return b.suggestedKg - a.suggestedKg
        if (a.status === 'coming') return (a.coverMonths ?? 0) - (b.coverMonths ?? 0)
        return String(a.family).localeCompare(String(b.family))
          || (a.gsm ?? 0) - (b.gsm ?? 0)
          || (parseFloat(a.sizeIn) || 0) - (parseFloat(b.sizeIn) || 0)
      })
  }, [rows, search, family, size, onlyToOrder, showOther])

  const toOrderCount = visible.filter((r) => r.status === 'order').length
  const totalSuggested = visible.reduce((a, r) => a + r.suggestedKg, 0)

  function toggle(key) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <div className="page">
      <div className="page-header">
        <h1>Order Planner</h1>
        <input
          className="search-box"
          placeholder="Search e.g. Endura 28*40 290…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button
          type="button"
          disabled={visible.length === 0}
          onClick={() => downloadCsv(`order-planner-${todayStr()}.csv`, rowsToCsv(visible, CSV_COLUMNS))}
        >
          Download CSV
        </button>
      </div>

      <p className="hint">
        One row per variety, GSM and <strong>inch size</strong> (cm size variants are combined). Shows what is available after holds,
        what is already coming from the mill, and how much to order to hold <strong>{monthsToHold} month{monthsToHold === 1 ? '' : 's'}</strong> of sales.
        Suggested order = sales for those months − (available + coming). Click a row to see the cm sizes and SOs behind it.
      </p>

      <div className="planner-controls">
        <label>
          Variety
          <select value={family} onChange={(e) => setFamily(e.target.value)}>
            <option value="">All</option>
            {FAMILIES.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
        </label>
        <label>
          Size (in)
          <select value={size} onChange={(e) => setSize(e.target.value)}>
            <option value="">All</option>
            {STANDARD_SIZES_IN.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label>
          Months of stock to hold
          <input
            type="number"
            min="0.5"
            step="0.5"
            value={monthsToHold}
            onChange={(e) => setMonthsToHold(Math.max(0.5, Number(e.target.value) || 1))}
          />
        </label>
        <label>
          Sales based on
          <select value={salesDays} onChange={(e) => setSalesDays(Number(e.target.value))}>
            {SALES_WINDOWS.map((d) => <option key={d} value={d}>Last {d} days</option>)}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={onlyToOrder} onChange={(e) => setOnlyToOrder(e.target.checked)} />
          Only items to order
        </label>
        <label className="check">
          <input type="checkbox" checked={showOther} onChange={(e) => setShowOther(e.target.checked)} />
          Include other sizes / varieties
        </label>
      </div>

      {loading && <p>Loading…</p>}
      {error && <p className="error">{error}</p>}

      {!loading && !error && (
        <>
          <div className="ledger-summary">
            <strong>{toOrderCount} item{toOrderCount === 1 ? '' : 's'} to order</strong>
            <span className="hint">suggested total {fmt(totalSuggested)} kg</span>
            <span className="hint">{visible.length} rows shown</span>
          </div>

          <div className="table-scroll">
            <table className="card-table compact-table planner-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Available after Hold (kg)</th>
                  <th>In Transit (kg)</th>
                  <th>Pending at Mill (kg)</th>
                  <th>Total Coming (kg)</th>
                  <th>Sales / Month (kg)</th>
                  <th>Months of Cover</th>
                  <th>Suggested Order (kg)</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const open = expanded.has(r.key)
                  return (
                    <Fragment key={r.key}>
                      <tr className={`planner-row status-${r.status}`}>
                        <td data-label="Item">
                          <button type="button" className="row-toggle" onClick={() => toggle(r.key)} aria-expanded={open}>
                            <span className="row-caret">{open ? '▾' : '▸'}</span>
                            <span>
                              <strong>{r.family}{r.gsm ? ` ${r.gsm} gsm` : ''} · {r.sizeIn}</strong>
                              <small>{r.members.length} product{r.members.length === 1 ? '' : 's'} (cm: {[...new Set(r.members.map((m) => m.size_cm))].join(', ')})</small>
                            </span>
                          </button>
                        </td>
                        <td data-label="Available after Hold (kg)" className={r.availableKg <= 0 ? 'low-stock' : ''}>{fmt(r.availableKg)}</td>
                        <td data-label="In Transit (kg)">{fmt(r.inTransitKg)}</td>
                        <td data-label="Pending at Mill (kg)">{fmt(r.notDispatchedKg)}</td>
                        <td data-label="Total Coming (kg)"><strong>{fmt(r.comingKg)}</strong></td>
                        <td data-label="Sales / Month (kg)">{fmt(r.avgMonthlyKg)}</td>
                        <td data-label="Months of Cover">{r.coverMonths === null ? '—' : r.coverMonths.toFixed(1)}</td>
                        <td data-label="Suggested Order (kg)">{r.suggestedKg > 0 ? <strong>{fmt(r.suggestedKg)}</strong> : '—'}</td>
                        <td data-label="Status"><span className={`pill pill-${r.status}`}>{STATUS[r.status].label}</span></td>
                      </tr>
                      {open && (
                        <tr className="planner-detail">
                          <td colSpan={9}>
                            <div className="planner-detail-body">
                              <p className="hint">
                                Sold {fmt(r.avgMonthlyKg * (salesDays / 30))} kg in the last {salesDays} days
                                ({fmt(r.avgMonthlyKg)} kg/month). Target to hold: {fmt(r.targetKg)} kg.
                                On hold: {fmt(r.holdKg)} kg.
                              </p>

                              <strong className="detail-heading">Products in this item</strong>
                              <table className="sub-table">
                                <thead>
                                  <tr>
                                    <th>Product ID</th>
                                    <th>Size (cm)</th>
                                    <th>Available after Hold (kg)</th>
                                    <th>In Transit (kg)</th>
                                    <th>Pending at Mill (kg)</th>
                                    <th>Sales / Month (kg)</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {r.members.map((m) => (
                                    <tr key={m.product_id}>
                                      <td>{m.product_id}</td>
                                      <td>{m.size_cm}</td>
                                      <td className={m.availableKg <= 0 ? 'low-stock' : ''}>{fmt(m.availableKg)}</td>
                                      <td>{fmt(m.inTransitKg)}</td>
                                      <td>{fmt(m.notDispatchedKg)}</td>
                                      <td>{fmt(m.avgMonthlyKg)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>

                              {r.items.length === 0 && r.unlinkedRows.length === 0 && (
                                <p className="hint">No open SO or incoming stock for this item.</p>
                              )}
                              {r.items.length > 0 && (
                                <>
                                  <strong className="detail-heading">Open SOs</strong>
                                  <table className="sub-table">
                                    <thead>
                                      <tr>
                                        <th>SO Number</th>
                                        <th>PO Number</th>
                                        <th>Product ID</th>
                                        <th>SO Date</th>
                                        <th>Ordered (kg)</th>
                                        <th>Received (kg)</th>
                                        <th>Balance (kg)</th>
                                        <th>In Transit (kg)</th>
                                        <th>Not yet Dispatched (kg)</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {r.items.map((i) => (
                                        <tr key={i.id}>
                                          <td>{i.so || '— (no SO no. yet)'}</td>
                                          <td>{i.po}</td>
                                          <td>{i.product_id}</td>
                                          <td>{i.soDate}</td>
                                          <td>{fmt(i.ordered)}</td>
                                          <td>{fmt(i.received)}</td>
                                          <td>{fmt(i.balance)}</td>
                                          <td>{fmt(i.transit)}</td>
                                          <td>{fmt(i.notDispatched)}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </>
                              )}
                              {r.unlinkedRows.length > 0 && (
                                <p className="hint">
                                  Plus {fmt(r.unlinkedKg)} kg in transit that is not linked to any SO
                                  ({r.unlinkedRows.length} entr{r.unlinkedRows.length === 1 ? 'y' : 'ies'}
                                  {r.unlinkedRows.some((u) => u.expected_date) ? `, expected ${r.unlinkedRows.map((u) => u.expected_date).filter(Boolean).sort()[0]} onwards` : ''}).
                                </p>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
                {visible.length === 0 && (
                  <tr><td colSpan={9}>No items match.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="hint">
            Standard sizes (inches): {STANDARD_SIZES_IN.join(', ')} — in Endura, Ultima and Easyfold. Other sizes are made to order, so they are hidden unless you tick "Include other sizes / varieties".
          </p>
        </>
      )}
    </div>
  )
}
