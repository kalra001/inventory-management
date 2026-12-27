import { useEffect, useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'

// same pages as before, just grouped so the menu is easier to scan
const NAV_GROUPS = [
  {
    label: 'Stock',
    links: [
      { to: '/', label: 'Home', end: true },
      { to: '/stock', label: 'Stock' },
      { to: '/holds', label: 'Holds' },
      { to: '/product-ledger', label: 'Product Ledger' },
      { to: '/product-movement', label: 'Product Movement' },
    ],
  },
  {
    label: 'Movement',
    links: [
      { to: '/quick-entry', label: 'Quick Entry' },
      { to: '/receipts', label: 'Receipts' },
      { to: '/incoming-stock', label: 'Incoming Stock' },
      { to: '/dispatches', label: 'Dispatches' },
      { to: '/challans', label: 'Challans' },
      { to: '/pending-dispatches', label: 'Pending Dispatches' },
    ],
  },
  {
    label: 'Purchasing',
    links: [
      { to: '/order-planner', label: 'Order Planner' },
      { to: '/purchase-orders', label: 'Purchase Orders' },
      { to: '/pending-by-product', label: 'Pending by Product' },
      { to: '/kpi-purchases', label: 'KPI Purchases' },
      { to: '/bills', label: 'Bills' },
      { to: '/so-ledger', label: 'SO Ledger' },
    ],
  },
  {
    label: 'Reels',
    links: [
      { to: '/reel-stock', label: 'Reel Stock' },
      { to: '/reel-receipts', label: 'Reel Receipts' },
      { to: '/reel-dispatches', label: 'Reel Dispatches' },
    ],
  },
  {
    label: 'Setup',
    links: [
      { to: '/traders', label: 'Traders' },
      { to: '/products', label: 'Products' },
    ],
  },
]

// a godown login sees nothing but the Challans page
const GODOWN_NAV = [{ label: 'Godown', links: [{ to: '/challans', label: 'Challans' }] }]

export default function NavBar() {
  const { signOut, isGodown } = useAuth()
  const [open, setOpen] = useState(false)
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')
  const location = useLocation()

  function toggleTheme() {
    const next = !dark
    setDark(next)
    if (next) document.documentElement.dataset.theme = 'dark'
    else delete document.documentElement.dataset.theme
    try { localStorage.setItem('theme', next ? 'dark' : 'light') } catch { /* private mode: just don't remember */ }
  }

  // close the phone menu after navigating
  useEffect(() => {
    setOpen(false)
  }, [location.pathname])

  return (
    <>
      <header className="topbar">
        <button
          type="button"
          className="menu-btn"
          aria-label="Open menu"
          aria-expanded={open}
          aria-controls="sidebar"
          onClick={() => setOpen((o) => !o)}
        >
          ☰
        </button>
        <span className="topbar-title">Inventory</span>
      </header>

      {open && <div className="sidebar-backdrop" onClick={() => setOpen(false)} />}

      <nav id="sidebar" className={`sidebar${open ? ' open' : ''}`}>
        <div className="sidebar-brand">Inventory</div>
        {(isGodown ? GODOWN_NAV : NAV_GROUPS).map((group) => (
          <div className="sidebar-group" key={group.label}>
            <div className="sidebar-group-label">{group.label}</div>
            {group.links.map((l) => (
              <NavLink key={l.to} to={l.to} end={l.end}>{l.label}</NavLink>
            ))}
          </div>
        ))}
        <div className="sidebar-footer">
          <button type="button" className="link-button" onClick={toggleTheme}>
            {dark ? '☀ Light mode' : '☾ Dark mode'}
          </button>
          {!isGodown && <NavLink to="/security">2-step login</NavLink>}
          <button type="button" className="link-button" onClick={signOut}>Log out</button>
        </div>
      </nav>
    </>
  )
}
