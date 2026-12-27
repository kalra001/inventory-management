import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import RefreshBar from '../components/RefreshBar'
import { useRefreshOnReturn } from '../hooks/useRefreshOnReturn'
import { rowsToCsv, downloadCsv, todayStr, daysAgoStr, kgOf } from '../lib/csv'

const PERIOD_OPTIONS = [30, 90, 180, 365]

const TOP_COLUMNS = [
  { label: 'Rank', value: (r) => r.rank },
  { label: 'Product ID', value: (r) => r.product_id },
  { label: 'Variety', value: (r) => r.variety },
  { label: 'GSM', value: (r) => r.gsm },
  { label: 'Size (cm)', value: (r) => r.size_cm },
  { label: 'Dispatched (kg)', value: (r) => r.dispatchedKg },
  { label: 'Dispatched (packets)', value: (r) => r.dispatchedPackets },
  { label: 'Last Dispatch', value: (r) => r.lastDispatch },
  { label: 'Available after Hold & Pending Dispatch (packets)', value: (r) => r.packets_available },
  { label: 'Available after Hold & Pending Dispatch (kg)', value: (r) => r.quantity_after_hold_kg },
]

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const CHART_COUNT = 30

// the last 12 calendar months ending with the current one, e.g. ['2025-12', ... '2026-11']
function lastTwelveMonths(today) {
  let y = Number(today.slice(0, 4))
  let m = Number(today.slice(5, 7))
  const out = []
  for (let i = 0; i < 12; i++) {
    out.unshift(`${y}-${String(m).padStart(2, '0')}`)
    m -= 1
    if (m === 0) { m = 12; y -= 1 }
  }
  return out
}

function monthLabel(key) {
  return `${MONTH_NAMES[Number(key.slice(5, 7)) - 1]} ${key.slice(2, 4)}`
}

function productLabel(r) {
  return [r.variety, r.gsm ? `${r.gsm} gsm` : null, r.size_cm].filter(Boolean).join(' · ')
}

function TopBarChart({ rows }) {
  const top = rows.slice(0, CHART_COUNT)
  if (top.length === 0) return null
  const max = Math.max(...top.map((r) => r.dispatchedKg), 1)
  return (
    <div className="bar-chart" role="img" aria-label="Top products by kg dispatched">
      {top.map((r) => (
        <div
          className="bar-row"
          key={r.product_id}
          title={`${r.product_id}: ${r.dispatchedKg} kg (${r.dispatchedPackets} packets)`}
        >
          <div className="bar-label">
            <strong>{r.product_id}</strong>
            <span>{productLabel(r)}</span>
          </div>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${(r.dispatchedKg / max) * 100}%` }} />
          </div>
          <div className="bar-value">{Math.round(r.dispatchedKg).toLocaleString('en-IN')} kg</div>
        </div>
      ))}
    </div>
  )
}

function TrendCard({ item, months }) {
  const max = Math.max(...item.monthly, 1)
  const total = item.monthly.reduce((a, b) => a + b, 0)
  const W = 240
  const H = 56
  const slot = W / months.length
  const barW = slot - 4
  const peakIdx = item.monthly.indexOf(Math.max(...item.monthly))
  return (
    <div className="trend-card">
      <div className="trend-title">
        <strong>{item.product_id}</strong>
        <span>{productLabel(item)}</span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="trend-svg"
        role="img"
        aria-label={`${item.product_id} monthly dispatch in kg, last 12 months`}
      >
        <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} className="trend-axis" />
        {item.monthly.map((kg, i) => {
          const h = kg > 0 ? Math.max((kg / max) * (H - 4), 2) : 0
          return (
            <g key={months[i]}>
              <rect x={i * slot} y={0} width={slot} height={H} fill="transparent">
                <title>{`${monthLabel(months[i])}: ${Math.round(kg)} kg`}</title>
              </rect>
              {h > 0 && (
                <rect
                  x={i * slot + 2}
                  y={H - h}
                  width={barW}
                  height={h}
                  rx="2"
                  className={i === peakIdx ? 'trend-bar peak' : 'trend-bar'}
                  pointerEvents="none"
                />
              )}
            </g>
          )
        })}
      </svg>
      <div className="trend-axis-labels">
        <span>{monthLabel(months[0])}</span>
        <span>{monthLabel(months[months.length - 1])}</span>
      </div>
      <div className="trend-meta">
        12-mo total <strong>{Math.round(total).toLocaleString('en-IN')} kg</strong>
        {' · '}peak <strong>{monthLabel(months[peakIdx])}</strong> ({Math.round(item.monthly[peakIdx])} kg)
      </div>
    </div>
  )
}

export default function ProductMovement() {
  const [stock, setStock] = useState([])
  const [dispatches, setDispatches] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [period, setPeriod] = useState(90)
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
    const [stockRes, dispRes] = await Promise.all([
      fetchAll(() => supabase
        .from('stock_summary')
        .select('*')
        .eq('active', true)
        .order('product_id', { ascending: true })),
      fetchAll(() => supabase
        .from('dispatches')
        .select('dispatch_id, product_id, date, packets')
        .order('dispatch_id', { ascending: true })),
    ])
    const err = stockRes.error || dispRes.error
    if (err) {
      if (silent) setRefreshFailed(true)
      else setError(err.message)
    } else {
      setStock(stockRes.data)
      setDispatches(dispRes.data)
      setError(null)
      setRefreshFailed(false)
      setUpdatedAt(new Date())
    }
    setRefreshing(false)
    setLoading(false)
  }

  // per product: last dispatch date ever, plus totals for the chosen period
  const { topRows, trendMonths, trendItems } = useMemo(() => {
    const today = todayStr()
    const months = lastTwelveMonths(today)
    const monthIndex = new Map(months.map((m, i) => [m, i]))
    const monthlyPackets = new Map() // product_id -> 12 monthly packet totals
    const periodStart = daysAgoStr(period)

    const lastDispatch = new Map()
    const periodPackets = new Map()
    for (const d of dispatches) {
      const prev = lastDispatch.get(d.product_id)
      if (!prev || d.date > prev) lastDispatch.set(d.product_id, d.date)
      if (d.date >= periodStart) {
        periodPackets.set(d.product_id, (periodPackets.get(d.product_id) ?? 0) + Number(d.packets))
      }
      const mi = monthIndex.get(d.date.slice(0, 7))
      if (mi !== undefined) {
        if (!monthlyPackets.has(d.product_id)) monthlyPackets.set(d.product_id, Array(12).fill(0))
        monthlyPackets.get(d.product_id)[mi] += Number(d.packets)
      }
    }

    const top = stock
      .filter((s) => (periodPackets.get(s.product_id) ?? 0) > 0)
      .map((s) => {
        const dispatchedPackets = periodPackets.get(s.product_id)
        return {
          ...s,
          dispatchedPackets,
          dispatchedKg: kgOf(dispatchedPackets, s.packet_weight ?? 0),
          lastDispatch: lastDispatch.get(s.product_id),
        }
      })
      .sort((a, b) => b.dispatchedKg - a.dispatchedKg || b.dispatchedPackets - a.dispatchedPackets)
      .map((r, i) => ({ ...r, rank: i + 1 }))

    const trends = top.slice(0, CHART_COUNT).map((r) => ({
      ...r,
      monthly: (monthlyPackets.get(r.product_id) ?? Array(12).fill(0)).map((p) => p * Number(r.packet_weight ?? 0)),
    }))

    return { topRows: top, trendMonths: months, trendItems: trends }
  }, [stock, dispatches, period])

  return (
    <div className="page">
      <div className="page-header">
        <h1>Product Movement</h1>
        <RefreshBar updatedAt={updatedAt} onRefresh={() => load(true)} refreshing={refreshing} failed={refreshFailed} />
      </div>

      {loading && <p>Loading…</p>}
      {error && <p className="error">{error}</p>}

      {!loading && !error && (
        <>
          <div className="page-header">
            <h2>Top 30 Products (by kg dispatched)</h2>
            <select value={period} onChange={(e) => setPeriod(Number(e.target.value))}>
              {PERIOD_OPTIONS.map((d) => (
                <option key={d} value={d}>Last {d} days</option>
              ))}
            </select>
            <button
              type="button"
              disabled={topRows.length === 0}
              onClick={() => downloadCsv(`top-products-${period}d-${todayStr()}.csv`, rowsToCsv(topRows, TOP_COLUMNS))}
            >
              Download CSV
            </button>
          </div>
          <TopBarChart rows={topRows} />

          <h3>Monthly dispatch trend — same products, last 12 months (kg)</h3>
          <p className="hint">Each chart has its own scale. The darker bar is that product's busiest month. Hover a bar for the exact figure.</p>
          <div className="trend-grid">
            {trendItems.map((item) => (
              <TrendCard key={item.product_id} item={item} months={trendMonths} />
            ))}
          </div>
        </>
      )}
    </div>
  )
}
