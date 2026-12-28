import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import RefreshBar from '../components/RefreshBar'
import { useRefreshOnReturn } from '../hooks/useRefreshOnReturn'
import { todayStr, daysAgoStr } from '../lib/csv'
import { buildPlannerRows } from '../lib/orderPlan'
import StockChat from '../components/StockChat'

// "needs attention" thresholds
const HOLD_STALE_DAYS = 3
const SO_STALE_DAYS = 30
const SALES_DAYS = 90 // same basis as the Order Planner's default
const LIST_LIMIT = 5

const fmt = (n) => Math.round(Number(n ?? 0)).toLocaleString('en-IN')

function daysBetween(fromStr, toStr) {
  return Math.round((new Date(toStr) - new Date(fromStr)) / (24 * 60 * 60 * 1000))
}

function StatCard({ label, value, sub, to, tone }) {
  const body = (
    <>
      <span className="stat-label">{label}</span>
      <span className={`stat-value${tone ? ` ${tone}` : ''}`}>{value}</span>
      {sub && <span className="stat-sub">{sub}</span>}
    </>
  )
  return to
    ? <Link to={to} className="stat-card link">{body}</Link>
    : <div className="stat-card">{body}</div>
}

function Panel({ title, to, linkLabel, children }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h3>{title}</h3>
        {to && <Link to={to}>{linkLabel ?? 'See all'} →</Link>}
      </div>
      <div className="panel-scroll">{children}</div>
    </section>
  )
}

export default function Home() {
  const [stock, setStock] = useState([])
  const [dispatches, setDispatches] = useState([])
  const [receipts, setReceipts] = useState([])
  const [poItems, setPoItems] = useState([])
  const [incoming, setIncoming] = useState([])
  const [holds, setHolds] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [updatedAt, setUpdatedAt] = useState(null)

  useEffect(() => {
    load()
  }, [])

  useRefreshOnReturn(() => load(true))

  // silent = a background refresh: no loading screen, and a failure keeps the old data on screen
  async function load(silent = false) {
    if (silent) setRefreshing(true)
    else setLoading(true)
    const results = await Promise.all([
      fetchAll(() => supabase.from('stock_summary').select('*').eq('active', true).order('product_id', { ascending: true })),
      fetchAll(() => supabase.from('dispatches').select('dispatch_id, product_id, date, packets').gte('date', daysAgoStr(SALES_DAYS)).order('dispatch_id', { ascending: true })),
      fetchAll(() => supabase.from('receipts').select('receipt_id, product_id, date, packets').gte('date', daysAgoStr(31)).order('receipt_id', { ascending: true })),
      fetchAll(() => supabase
        .from('po_item_status')
        .select('po_item_id, so_number, po_number, so_date, order_placed_date, product_id, ordered_qty_kg, received_kg, balance_kg, closed')
        .eq('closed', false)
        .order('po_item_id', { ascending: true })),
      fetchAll(() => supabase.from('incoming_stock').select('incoming_id, product_id, packets, po_item_id, expected_date, vehicle').eq('received', false).order('incoming_id', { ascending: true })),
      fetchAll(() => supabase.from('holds').select('hold_id, product_id, packets, held_by, held_date').eq('released', false).order('hold_id', { ascending: true })),
    ])
    const err = results.find((r) => r.error)?.error
    if (err) {
      if (silent) setRefreshFailed(true)
      else setError(err.message)
    } else {
      setError(null)
      setRefreshFailed(false)
      setUpdatedAt(new Date())
      setStock(results[0].data)
      setDispatches(results[1].data)
      setReceipts(results[2].data)
      setPoItems(results[3].data)
      setIncoming(results[4].data)
      setHolds(results[5].data)
    }
    setRefreshing(false)
    setLoading(false)
  }

  const view = useMemo(() => {
    const today = todayStr()
    const weekStart = daysAgoStr(6)
    const monthStart = `${today.slice(0, 7)}-01`
    const byId = new Map(stock.map((s) => [s.product_id, s]))
    const weight = (id) => Number(byId.get(id)?.packet_weight ?? 0)
    const kg = (row) => Number(row.packets) * weight(row.product_id)
    const label = (id) => {
      const s = byId.get(id)
      return s ? `${s.variety}${s.gsm ? ` ${s.gsm} gsm` : ''} · ${s.size_in ?? s.size_cm ?? ''}` : id
    }

    // stock totals
    const totals = stock.reduce((t, s) => {
      t.inStock += Number(s.quantity_kg ?? 0)
      t.onHold += Number(s.packets_on_hold ?? 0) * Number(s.packet_weight ?? 0)
      t.available += Number(s.quantity_after_hold_kg ?? 0)
      t.incoming += Number(s.quantity_incoming_kg ?? 0)
      return t
    }, { inStock: 0, onHold: 0, available: 0, incoming: 0 })

    // order planner (same calculation as the Order Planner page)
    const planner = buildPlannerRows({ stock, dispatches, poItems, incoming, salesDays: SALES_DAYS, monthsToHold: 1 })
      .filter((r) => r.stocked)
    const toOrder = planner.filter((r) => r.status === 'order').sort((a, b) => b.suggestedKg - a.suggestedKg)
    const outOfStock = planner.filter((r) => r.availableKg <= 0)
    const totalSuggested = toOrder.reduce((a, r) => a + r.suggestedKg, 0)

    // activity
    const sumKg = (rows, from) => rows.filter((r) => r.date >= from).reduce((a, r) => a + kg(r), 0)
    const activity = {
      dispatched: { today: sumKg(dispatches, today), week: sumKg(dispatches, weekStart), month: sumKg(dispatches, monthStart) },
      received: { today: sumKg(receipts, today), week: sumKg(receipts, weekStart), month: sumKg(receipts, monthStart) },
    }

    // top sellers this month
    const soldByProduct = new Map()
    for (const d of dispatches) {
      if (d.date >= monthStart) soldByProduct.set(d.product_id, (soldByProduct.get(d.product_id) ?? 0) + kg(d))
    }
    const topSellers = [...soldByProduct.entries()]
      .map(([id, v]) => ({ id, kg: v }))
      .sort((a, b) => b.kg - a.kg)
      .slice(0, 5)

    const lastDispatches = [...dispatches].reverse().slice(0, LIST_LIMIT)
    const lastReceipts = [...receipts].reverse().slice(0, LIST_LIMIT)

    // needs attention
    const staleHolds = holds
      .map((h) => ({ ...h, days: daysBetween(h.held_date, today) }))
      .filter((h) => h.days >= HOLD_STALE_DAYS)
      .sort((a, b) => b.days - a.days)
    const staleSos = poItems
      .map((p) => ({ ...p, date: p.so_date ?? p.order_placed_date }))
      .filter((p) => Number(p.balance_kg) > 0 && Number(p.received_kg) === 0 && p.date)
      .map((p) => ({ ...p, days: daysBetween(p.date, today) }))
      .filter((p) => p.days >= SO_STALE_DAYS)
      .sort((a, b) => b.days - a.days)

    // POs placed but still without an SO number (from the open PO items), oldest first
    const noSoMap = new Map()
    for (const p of poItems) {
      if (String(p.so_number ?? '').trim()) continue
      const e = noSoMap.get(p.po_number) ?? { po_number: p.po_number, date: p.order_placed_date, items: 0, kg: 0 }
      e.items += 1
      e.kg += Number(p.ordered_qty_kg ?? 0)
      noSoMap.set(p.po_number, e)
    }
    const noSo = [...noSoMap.values()].map((e) => ({ ...e, days: e.date ? daysBetween(e.date, today) : 0 })).sort((a, b) => b.days - a.days)

    return { noSo, today, totals, toOrder, outOfStock, totalSuggested, activity, topSellers, lastDispatches, lastReceipts, staleHolds, staleSos, label, kg, monthStart }
  }, [stock, dispatches, receipts, poItems, incoming, holds])

  const maxTop = Math.max(...view.topSellers.map((t) => t.kg), 1)

  return (
    <div className="page">
      <div className="page-header">
        <h1>Home</h1>
        <RefreshBar updatedAt={updatedAt} onRefresh={() => load(true)} refreshing={refreshing} failed={refreshFailed} />
      </div>

      {loading && <p>Loading…</p>}
      {error && <p className="error">{error}</p>}

      {!loading && !error && (
        <>
          <div className="stat-grid">
            <StatCard label="In stock" value={`${fmt(view.totals.inStock)} kg`} to="/stock" sub="all active products" />
            <StatCard label="On hold" value={`${fmt(view.totals.onHold)} kg`} to="/holds" />
            <StatCard label="Available after hold & pending dispatch" value={`${fmt(view.totals.available)} kg`} />
            <StatCard label="Incoming from mill" value={`${fmt(view.totals.incoming)} kg`} to="/incoming-stock" sub="dispatched, not yet received" />
            <StatCard
              label="Items to order"
              value={view.toOrder.length}
              tone={view.toOrder.length > 0 ? 'bad' : 'good'}
              to="/order-planner"
              sub={view.toOrder.length > 0 ? `suggested ${fmt(view.totalSuggested)} kg` : 'nothing to order'}
            />
            <StatCard
              label="Standard items out of stock"
              value={view.outOfStock.length}
              tone={view.outOfStock.length > 0 ? 'bad' : 'good'}
              to="/order-planner"
              sub="nothing available after hold & pending dispatch"
            />
          </div>

          <h2>Activity</h2>
          <div className="home-grid">
            <Panel title="Dispatched">
              <table className="mini-table">
                <thead><tr><th>Today</th><th>Last 7 days</th><th>This month</th></tr></thead>
                <tbody><tr>
                  <td>{fmt(view.activity.dispatched.today)} kg</td>
                  <td>{fmt(view.activity.dispatched.week)} kg</td>
                  <td>{fmt(view.activity.dispatched.month)} kg</td>
                </tr></tbody>
              </table>
            </Panel>
            <Panel title="Received">
              <table className="mini-table">
                <thead><tr><th>Today</th><th>Last 7 days</th><th>This month</th></tr></thead>
                <tbody><tr>
                  <td>{fmt(view.activity.received.today)} kg</td>
                  <td>{fmt(view.activity.received.week)} kg</td>
                  <td>{fmt(view.activity.received.month)} kg</td>
                </tr></tbody>
              </table>
            </Panel>
          </div>

          <div className="home-grid">
            <Panel title="Top 5 sellers this month (kg)" to="/product-movement" linkLabel="Product Movement">
              {view.topSellers.length === 0 && <p className="hint">No dispatches yet this month.</p>}
              <div className="bar-chart tight">
                {view.topSellers.map((t) => (
                  <div className="bar-row" key={t.id} title={`${t.id}: ${fmt(t.kg)} kg`}>
                    <div className="bar-label"><strong>{view.label(t.id)}</strong><span>{t.id}</span></div>
                    <div className="bar-track"><div className="bar-fill" style={{ width: `${(t.kg / maxTop) * 100}%` }} /></div>
                    <div className="bar-value">{fmt(t.kg)} kg</div>
                  </div>
                ))}
              </div>
            </Panel>

            <Panel title="Last 5 dispatches" to="/dispatches">
              <table className="mini-table date-first">
                <thead><tr><th>Date</th><th>Item</th><th>Packets</th><th>kg</th></tr></thead>
                <tbody>
                  {view.lastDispatches.map((d) => (
                    <tr key={d.dispatch_id}><td>{d.date}</td><td>{view.label(d.product_id)}</td><td>{d.packets}</td><td>{fmt(view.kg(d))}</td></tr>
                  ))}
                  {view.lastDispatches.length === 0 && <tr><td colSpan={4}>None in the last {SALES_DAYS} days.</td></tr>}
                </tbody>
              </table>
            </Panel>

            <Panel title="Last 5 receipts" to="/receipts">
              <table className="mini-table date-first">
                <thead><tr><th>Date</th><th>Item</th><th>Packets</th><th>kg</th></tr></thead>
                <tbody>
                  {view.lastReceipts.map((d) => (
                    <tr key={d.receipt_id}><td>{d.date}</td><td>{view.label(d.product_id)}</td><td>{d.packets}</td><td>{fmt(view.kg(d))}</td></tr>
                  ))}
                  {view.lastReceipts.length === 0 && <tr><td colSpan={4}>None in the last 31 days.</td></tr>}
                </tbody>
              </table>
            </Panel>
          </div>

          <h2>Needs attention</h2>
          <div className="home-grid">
            <Panel title="Items to order (top 5)" to="/order-planner" linkLabel="Order Planner">
              <table className="mini-table items-table">
                <thead><tr><th>Item</th><th>Avail. kg</th><th>Coming kg</th><th>Order kg</th></tr></thead>
                <tbody>
                  {view.toOrder.slice(0, LIST_LIMIT).map((r) => (
                    <tr key={r.key}>
                      <td>{r.family}{r.gsm ? ` ${r.gsm} gsm` : ''} · {r.sizeIn}</td>
                      <td className={r.availableKg <= 0 ? 'low-stock' : ''}>{fmt(r.availableKg)}</td>
                      <td>{fmt(r.comingKg)}</td>
                      <td><strong>{fmt(r.suggestedKg)}</strong></td>
                    </tr>
                  ))}
                  {view.toOrder.length === 0 && <tr><td colSpan={4}>Nothing to order right now.</td></tr>}
                </tbody>
              </table>
            </Panel>

            <Panel title={`Holds open ${HOLD_STALE_DAYS}+ days`} to="/holds">
              <table className="mini-table">
                <thead><tr><th>Item</th><th>Packets</th><th>Held by</th><th>Days</th></tr></thead>
                <tbody>
                  {view.staleHolds.slice(0, LIST_LIMIT).map((h) => (
                    <tr key={h.hold_id}><td>{view.label(h.product_id)}</td><td>{h.packets}</td><td>{h.held_by}</td><td>{h.days}</td></tr>
                  ))}
                  {view.staleHolds.length === 0 && <tr><td colSpan={4}>No old holds.</td></tr>}
                </tbody>
              </table>
              {view.staleHolds.length > LIST_LIMIT && <p className="hint">+ {view.staleHolds.length - LIST_LIMIT} more</p>}
            </Panel>

            <Panel title="POs waiting for an SO number" to="/purchase-orders" linkLabel="Purchase Orders">
              <table className="mini-table">
                <thead><tr><th>PO</th><th>Items</th><th>Qty (kg)</th><th>Days</th></tr></thead>
                <tbody>
                  {view.noSo.slice(0, LIST_LIMIT).map((p) => (
                    <tr key={p.po_number}><td>{p.po_number}</td><td>{p.items}</td><td>{fmt(p.kg)}</td><td>{p.days}</td></tr>
                  ))}
                  {view.noSo.length === 0 && <tr><td colSpan={4}>Every PO has an SO number.</td></tr>}
                </tbody>
              </table>
              {view.noSo.length > LIST_LIMIT && <p className="hint">+ {view.noSo.length - LIST_LIMIT} more</p>}
            </Panel>

            <Panel title={`SOs with nothing received in ${SO_STALE_DAYS}+ days`} to="/pending-by-product" linkLabel="Pending by Product">
              <table className="mini-table">
                <thead><tr><th>SO</th><th>Item</th><th>Balance (kg)</th><th>Days</th></tr></thead>
                <tbody>
                  {view.staleSos.slice(0, LIST_LIMIT).map((p) => (
                    <tr key={p.po_item_id}><td>{p.so_number || p.po_number}</td><td>{view.label(p.product_id)}</td><td>{fmt(p.balance_kg)}</td><td>{p.days}</td></tr>
                  ))}
                  {view.staleSos.length === 0 && <tr><td colSpan={4}>All open SOs have received something.</td></tr>}
                </tbody>
              </table>
              {view.staleSos.length > LIST_LIMIT && <p className="hint">+ {view.staleSos.length - LIST_LIMIT} more</p>}
            </Panel>
          </div>

          <h2>Stock Check</h2>
          <p className="hint">Type an item to see how much is available after holds and pending dispatch, for example “Endura 290 28*40”. Sizes work either way round (28*40 or 40*28).</p>
          <StockChat stock={stock} />
        </>
      )}
    </div>
  )
}
