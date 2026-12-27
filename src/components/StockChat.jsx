import { useEffect, useRef, useState } from 'react'
import { answer, helpReply } from '../lib/stockChat'

const fmt = (n) => Math.round(Number(n ?? 0)).toLocaleString('en-IN')

function StockCard({ row }) {
  const out = Number(row.quantity_after_hold_kg) <= 0
  return (
    <div className={`chat-card${out ? ' out' : ''}`}>
      <div className="chat-card-title">
        <strong>{row.variety}{row.gsm ? ` ${row.gsm} gsm` : ''} · {row.size_in}</strong>
        <small>{row.product_id} · {row.size_cm} cm · {row.packet_weight} kg/pkt</small>
      </div>
      <div className="chat-card-main">
        <span className="chat-card-label">Available after hold &amp; pending dispatch</span>
        <span className={`chat-card-value${out ? ' low-stock' : ''}`}>
          {fmt(row.quantity_after_hold_kg)} kg
          <small>{fmt(row.packets_available)} pkts</small>
        </span>
      </div>
      <div className="chat-card-grid">
        <span>In stock <strong>{fmt(row.quantity_kg)} kg</strong> <small>({fmt(row.packets_in_stock)} pkts)</small></span>
        <span>On hold <strong>{fmt(Number(row.packets_on_hold) * Number(row.packet_weight))} kg</strong> <small>({fmt(row.packets_on_hold)} pkts)</small></span>
        <span>Incoming <strong>{fmt(row.quantity_incoming_kg)} kg</strong> <small>({fmt(row.packets_incoming)} pkts)</small></span>
      </div>
    </div>
  )
}

// Stock Check chat: no AI, no data writes. It only reads the stock rows it is given.
export default function StockChat({ stock }) {
  const [messages, setMessages] = useState(() => [{ from: 'bot', ...helpReply(stock) }])
  const [input, setInput] = useState('')
  const logRef = useRef(null)

  useEffect(() => {
    const el = logRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages])

  function send(text) {
    const t = text.trim()
    if (!t) return
    setMessages((m) => [...m, { from: 'user', text: t }, { from: 'bot', ...answer(t, stock) }])
    setInput('')
  }

  return (
    <div className="chat-box">
      <div className="chat-log" ref={logRef} aria-live="polite">
        {messages.map((m, i) => (
          <div key={i} className={`chat-msg ${m.from}`}>
            <div className="chat-bubble">{m.text}</div>
            {m.notes?.length > 0 && <div className="chat-notes">{m.notes.join(' ')}</div>}
            {m.cards?.length > 0 && (
              <div className="chat-cards">
                {m.cards.map((r) => <StockCard key={r.product_id} row={r} />)}
              </div>
            )}
            {m.chips?.length > 0 && (
              <div className="chat-chips">
                {m.chips.map((c) => (
                  <button type="button" key={c.query} className="chat-chip" onClick={() => send(c.query)}>{c.label}</button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <form
        className="chat-input-row"
        onSubmit={(e) => {
          e.preventDefault()
          send(input)
        }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="e.g. Endura 290 28*40"
          aria-label="Ask about stock"
        />
        <button type="submit">Check</button>
      </form>
    </div>
  )
}
