import { Fragment, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import RefreshBar from '../components/RefreshBar'
import OrderList from '../components/OrderList'
import { roundUp100, buildOrderRows, downloadOrderXlsx, ORDER_LIST_KEY } from '../lib/orderSheet'
import { useRefreshOnReturn } from '../hooks/useRefreshOnReturn'
import { rowsToCsv, downloadCsv, todayStr, daysAgoStr } from '../lib/csv'
import { STANDARD_SIZES_IN, FAMILIES, sizeKey, buildPlannerRows } from '../lib/orderPlan'

const SALES_WINDOWS = [30, 90, 180]

// the order list survives leaving the page (e.g. to check a PO) and a reload, until it is cleared
function loadSavedLines() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(ORDER_LIST_KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((l) => l && l.id && l.groupKey && l.productId) : []
  } catch {
    return []
  }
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
  { label: 'Available after Hold & Pending Dispatch (kg)', value: (r) => Math.round(r.availableKg) },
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
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [updatedAt, setUpdatedAt] = useState(null)
  const navigate = useNavigate()
  const [lines, setLines] = useState(loadSavedLines)
  const [downloading, setDownloading] = useState(false)
  const [listMessage, setListMessage] = useState(null)

  useEffect(() => {
    try {
      sessionStorage.setItem(ORDER_LIST_KEY, JSON.stringify(lines))
    } catch {
      /* storage blocked: the list just won't survive a reload */
    }
  }, [lines])

  useEffect(() => {
    load()
  }, [])

  // dispatches are reloaded when the sales window changes; the rest is loaded once
  useEffect(() => {
    loadDispatches()
  }, [salesDays])

  // silent = a background refresh: no loading screen, and a failure keeps the old data on screen.
  // Both loaders report whether they succeeded.
  async function load(silent = false) {
    if (!silent) setLoading(true)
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
    setLoading(false)
    if (err) {
      if (!silent) setError(err.message)
      return false
    }
    setStock(stockRes.data)
    setPoItems(poRes.data)
    setIncoming(incRes.data)
    setError(null)
    if (!silent) setUpdatedAt(new Date())
    return true
  }

  async function loadDispatches(silent = false) {
    const { data, error: err } = await fetchAll(() => supabase
      .from('dispatches')
      .select('dispatch_id, product_id, packets')
      .gte('date', daysAgoStr(salesDays))
      .order('dispatch_id', { ascending: true }))
    if (err) {
      if (!silent) setError(err.message)
      return false
    }
    setDispatches(data)
    return true
  }

  async function refreshAll() {
    setRefreshing(true)
    const results = await Promise.all([load(true), loadDispatches(true)])
    const ok = results.every(Boolean)
    setRefreshFailed(!ok)
    if (ok) setUpdatedAt(new Date())
    setRefreshing(false)
  }

  useRefreshOnReturn(refreshAll)

  // one row per variety + GSM + inch size. Products that differ only in cm size are
  // combined, so you can see at a glance whether that item exists and what is coming.
  const rows = useMemo(
    () => buildPlannerRows({ stock, dispatches, poItems, incoming, salesDays, monthsToHold }),
    [stock, dispatches, poItems, incoming, salesDays, monthsToHold]
  )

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

  // ---- order list ----
  const stockById = useMemo(() => new Map(stock.map((s) => [s.product_id, s])), [stock])
  const memberIndex = useMemo(() => {
    const m = new Map()
    for (const g of rows) for (const member of g.members) m.set(member.product_id, { group: g, member })
    return m
  }, [rows])
  const selectedKeys = useMemo(() => new Set(lines.map((l) => l.groupKey)), [lines])

  // quantities always go to the mill in 100 kg steps, rounded up
  const orderLines = useMemo(
    () => lines.map((l) => ({ ...l, kg: roundUp100(l.kg) })).filter((l) => l.kg > 0),
    [lines]
  )
  const orderTotalKg = orderLines.reduce((a, l) => a + l.kg, 0)

  // the cm size that sells most is the sensible default for an item
  const defaultProduct = (g) => [...g.members].sort((a, b) => b.soldKg - a.soldKg)[0].product_id
  const startKg = (g) => String(roundUp100(Math.max(g.suggestedKg, 1)))
  const newLine = (g, productId = defaultProduct(g), kg = startKg(g)) => ({
    id: `${g.key}#${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    groupKey: g.key,
    productId,
    kg,
  })

  function toggleRow(g) {
    setLines((ls) => (ls.some((l) => l.groupKey === g.key) ? ls.filter((l) => l.groupKey !== g.key) : [...ls, newLine(g)]))
    setListMessage(null)
  }

  function selectAllToOrder() {
    setLines((ls) => {
      const have = new Set(ls.map((l) => l.groupKey))
      return [...ls, ...visible.filter((r) => r.status === 'order' && !have.has(r.key)).map((r) => newLine(r))]
    })
  }

  const updateLine = (id, patch) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)))
  const removeLine = (id) => setLines((ls) => ls.filter((l) => l.id !== id))

  function splitLine(groupKey) {
    const g = rows.find((r) => r.key === groupKey)
    if (!g) return
    setLines((ls) => {
      const used = new Set(ls.filter((l) => l.groupKey === groupKey).map((l) => l.productId))
      const next = g.members.find((m) => !used.has(m.product_id)) ?? g.members[0]
      const at = ls.map((l) => l.groupKey).lastIndexOf(groupKey) + 1
      return [...ls.slice(0, at), newLine(g, next.product_id, ''), ...ls.slice(at)]
    })
  }

  function clearList() {
    if (lines.length === 0 || window.confirm('Clear the whole order list?')) {
      setLines([])
      setListMessage(null)
    }
  }

  async function downloadList() {
    setDownloading(true)
    setListMessage(null)
    try {
      await downloadOrderXlsx(buildOrderRows(orderLines, stockById), todayStr())
    } catch (e) {
      setListMessage(`Could not create the Excel file: ${e.message}`)
    } finally {
      setDownloading(false)
    }
  }

  // opens Purchase Orders with these items filled in; nothing is saved until you save the PO there
  function createDraftPo() {
    const items = buildOrderRows(orderLines, stockById).map((r) => ({ product_id: r.productId, ordered_qty_kg: r.kg }))
    navigate('/purchase-orders', { state: { fromPlanner: items } })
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
        <RefreshBar updatedAt={updatedAt} onRefresh={refreshAll} refreshing={refreshing} failed={refreshFailed} />
      </div>

      <p className="hint">
        One row per variety, GSM and <strong>inch size</strong> (cm size variants are combined). Shows what is available after holds and pending dispatch,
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
        <button type="button" onClick={selectAllToOrder} disabled={toOrderCount === 0}>
          Select all that need ordering ({toOrderCount})
        </button>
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
                  <th className="col-check"><span className="sr-only">Select</span></th>
                  <th>Item</th>
                  <th>Available after Hold & Pending Dispatch (kg)</th>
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
                      <tr className={`planner-row status-${r.status}${selectedKeys.has(r.key) ? ' selected' : ''}`}>
                        <td data-label="Select" className="col-check">
                          <input
                            type="checkbox"
                            checked={selectedKeys.has(r.key)}
                            onChange={() => toggleRow(r)}
                            aria-label={`Add ${r.family} ${r.gsm ?? ''} ${r.sizeIn} to the order list`}
                          />
                        </td>
                        <td data-label="Item">
                          <button type="button" className="row-toggle" onClick={() => toggle(r.key)} aria-expanded={open}>
                            <span className="row-caret">{open ? '▾' : '▸'}</span>
                            <span>
                              <strong>{r.family}{r.gsm ? ` ${r.gsm} gsm` : ''} · {r.sizeIn}</strong>
                              <small>{r.members.length} product{r.members.length === 1 ? '' : 's'} (cm: {[...new Set(r.members.map((m) => m.size_cm))].join(', ')})</small>
                            </span>
                          </button>
                        </td>
                        <td data-label="Available after Hold & Pending Dispatch (kg)" className={r.availableKg <= 0 ? 'low-stock' : ''}>{fmt(r.availableKg)}</td>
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
                          <td colSpan={10}>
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
                                    <th>Available after Hold & Pending Dispatch (kg)</th>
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
                  <tr><td colSpan={10}>No items match.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <OrderList
            lines={lines}
            groups={rows}
            memberIndex={memberIndex}
            validCount={orderLines.length}
            totalKg={orderTotalKg}
            busy={downloading}
            message={listMessage}
            onChange={updateLine}
            onRemove={removeLine}
            onSplit={splitLine}
            onClear={clearList}
            onDownload={downloadList}
            onCreatePo={createDraftPo}
          />

          <p className="hint">
            Standard sizes (inches): {STANDARD_SIZES_IN.join(', ')} — in Endura, Ultima and Easyfold. Other sizes are made to order, so they are hidden unless you tick "Include other sizes / varieties".
          </p>
        </>
      )}

      {lines.length > 0 && (
        <div className="order-bar">
          <span><strong>{orderLines.length}</strong> in the order list · {fmt(orderTotalKg)} kg</span>
          <button
            type="button"
            className="btn-primary"
            onClick={() => document.getElementById('order-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          >
            Review order list
          </button>
        </div>
      )}
    </div>
  )
}
