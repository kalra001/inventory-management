import { useRef } from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { useAlignNumbers } from './hooks/useAlignNumbers'
import UpdateBanner from './components/UpdateBanner'
import ProtectedRoute from './components/ProtectedRoute'
import NavBar from './components/NavBar'
import Login from './pages/Login'
import Home from './pages/Home'
import Dashboard from './pages/Dashboard'
import Receipts from './pages/Receipts'
import IncomingStock from './pages/IncomingStock'
import Dispatches from './pages/Dispatches'
import QuickEntry from './pages/QuickEntry'
import Challans from './pages/Challans'
import PendingDispatches from './pages/PendingDispatches'
import Security from './pages/Security'
import Holds from './pages/Holds'
import PurchaseOrders from './pages/PurchaseOrders'
import PendingByProduct from './pages/PendingByProduct'
import Bills from './pages/Bills'
import KpiPurchases from './pages/KpiPurchases'
import Traders from './pages/Traders'
import Products from './pages/Products'
import ProductLedger from './pages/ProductLedger'
import SoLedger from './pages/SoLedger'
import ProductMovement from './pages/ProductMovement'
import OrderPlanner from './pages/OrderPlanner'
import ReelStock from './pages/ReelStock'
import ReelReceipts from './pages/ReelReceipts'
import ReelDispatches from './pages/ReelDispatches'

function Layout({ children }) {
  const mainRef = useRef(null)
  useAlignNumbers(mainRef)
  return (
    <div className="app-shell">
      <NavBar />
      <main ref={mainRef}>{children}</main>
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <UpdateBanner />
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/" element={<ProtectedRoute><Layout><Home /></Layout></ProtectedRoute>} />
        <Route path="/stock" element={<ProtectedRoute><Layout><Dashboard /></Layout></ProtectedRoute>} />
        <Route path="/receipts" element={<ProtectedRoute><Layout><Receipts /></Layout></ProtectedRoute>} />
        <Route path="/incoming-stock" element={<ProtectedRoute><Layout><IncomingStock /></Layout></ProtectedRoute>} />
        <Route path="/quick-entry" element={<ProtectedRoute><Layout><QuickEntry /></Layout></ProtectedRoute>} />
        <Route path="/challans" element={<ProtectedRoute><Layout><Challans /></Layout></ProtectedRoute>} />
        <Route path="/security" element={<ProtectedRoute><Layout><Security /></Layout></ProtectedRoute>} />
        <Route path="/pending-dispatches" element={<ProtectedRoute><Layout><PendingDispatches /></Layout></ProtectedRoute>} />
        <Route path="/dispatches" element={<ProtectedRoute><Layout><Dispatches /></Layout></ProtectedRoute>} />
        <Route path="/holds" element={<ProtectedRoute><Layout><Holds /></Layout></ProtectedRoute>} />
        <Route path="/purchase-orders" element={<ProtectedRoute><Layout><PurchaseOrders /></Layout></ProtectedRoute>} />
        <Route path="/pending-by-product" element={<ProtectedRoute><Layout><PendingByProduct /></Layout></ProtectedRoute>} />
        <Route path="/bills" element={<ProtectedRoute><Layout><Bills /></Layout></ProtectedRoute>} />
        <Route path="/kpi-purchases" element={<ProtectedRoute><Layout><KpiPurchases /></Layout></ProtectedRoute>} />
        <Route path="/traders" element={<ProtectedRoute><Layout><Traders /></Layout></ProtectedRoute>} />
        <Route path="/products" element={<ProtectedRoute><Layout><Products /></Layout></ProtectedRoute>} />
        <Route path="/product-ledger" element={<ProtectedRoute><Layout><ProductLedger /></Layout></ProtectedRoute>} />
        <Route path="/product-movement" element={<ProtectedRoute><Layout><ProductMovement /></Layout></ProtectedRoute>} />
        <Route path="/order-planner" element={<ProtectedRoute><Layout><OrderPlanner /></Layout></ProtectedRoute>} />
        <Route path="/so-ledger" element={<ProtectedRoute><Layout><SoLedger /></Layout></ProtectedRoute>} />
        <Route path="/reel-stock" element={<ProtectedRoute><Layout><ReelStock /></Layout></ProtectedRoute>} />
        <Route path="/reel-receipts" element={<ProtectedRoute><Layout><ReelReceipts /></Layout></ProtectedRoute>} />
        <Route path="/reel-dispatches" element={<ProtectedRoute><Layout><ReelDispatches /></Layout></ProtectedRoute>} />
      </Routes>
    </BrowserRouter>
  )
}
