import { useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { extractPdfLines, parseCreditNote } from '../lib/creditNotePdf'

const norm = (s) => String(s ?? '').trim().toLowerCase()
const round2 = (n) => Math.round(n * 100) / 100
const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Reads a mill credit-note PDF in the browser and pre-fills the credit note fields of the
// matching bills. Nothing is saved until the user ticks rows and presses Save.
// If a bill already has a credit note, this one is ADDED to it (amount added, number appended).
export default function CreditNoteUpload({ bills, onSaved }) {
  const fileRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [done, setDone] = useState(null)
  const [parsed, setParsed] = useState(null)
  const [rows, setRows] = useState([])

  function reset() {
    setParsed(null)
    setRows([])
    setError(null)
    setDone(null)
    if (fileRef.current) fileRef.current.value = ''
  }

  async function onFile(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setBusy(true)
    setError(null)
    setDone(null)
    setParsed(null)
    setRows([])
    try {
      const result = parseCreditNote(await extractPdfLines(file))
      const byNumber = new Map(bills.map((b) => [norm(b.bill_number), b]))
      const docKey = norm(result.docNo)
      setRows(result.invoices.map((inv) => {
        const bill = byNumber.get(norm(inv.invoiceNo)) || null
        const existing = bill ? String(bill.credit_note_number ?? '') : ''
        const alreadyApplied = !!bill && !!docKey && norm(existing).includes(docKey)
        const hasExisting = !!bill && (Number(bill.credit_note_amount) > 0 || existing.trim() !== '')
        return {
          ...inv,
          amount: String(inv.amount),
          bill,
          status: !bill ? 'notfound' : alreadyApplied ? 'applied' : hasExisting ? 'adds' : 'new',
          tick: !!bill && !alreadyApplied,
        }
      }))
      setParsed(result)
      if (result.invoices.length === 0) setError('No credit note lines could be read from this PDF. Is it a scanned copy? Enter it manually instead.')
    } catch (err) {
      setError(`Could not read this PDF: ${err.message || err}`)
    }
    setBusy(false)
  }

  function patchRow(i, patch) {
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)))
  }

  const ticked = rows.filter((r) => r.tick && r.bill)
  const tickedTotal = round2(ticked.reduce((s, r) => s + (Number(r.amount) || 0), 0))
  const counts = {
    found: rows.filter((r) => r.bill).length,
    notfound: rows.filter((r) => !r.bill).length,
    applied: rows.filter((r) => r.status === 'applied').length,
  }

  async function save() {
    if (ticked.length === 0) return
    if (ticked.some((r) => !(Number(r.amount) > 0))) { setError('Every ticked row needs an amount above 0.'); return }
    setBusy(true)
    setError(null)
    // re-read the current credit fields so a second upload of the same PDF cannot add twice
    const ids = ticked.map((r) => r.bill.bill_id)
    const { data: fresh, error: readErr } = await supabase.from('bills').select('bill_id, credit_note_number, credit_note_amount').in('bill_id', ids)
    if (readErr) { setError(readErr.message); setBusy(false); return }
    const current = new Map(fresh.map((b) => [b.bill_id, b]))
    const docKey = norm(parsed.docNo)
    let saved = 0
    let skipped = 0
    const failures = []
    for (const r of ticked) {
      const cur = current.get(r.bill.bill_id) || {}
      const curNumber = String(cur.credit_note_number ?? '').trim()
      if (norm(curNumber).includes(docKey)) { skipped += 1; continue }
      const { error: upErr } = await supabase.from('bills').update({
        credit_note_number: curNumber ? `${curNumber}, ${parsed.docNo}` : parsed.docNo,
        credit_note_amount: round2((Number(cur.credit_note_amount) || 0) + Number(r.amount)),
        credit_note_date: parsed.docDate,
      }).eq('bill_id', r.bill.bill_id)
      if (upErr) failures.push(`${r.invoiceNo}: ${upErr.message}`)
      else saved += 1
    }
    setBusy(false)
    if (onSaved) onSaved()
    setDone(`Saved ${saved} bill${saved === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} already added` : ''}${failures.length ? `, ${failures.length} failed` : ''}.`)
    if (failures.length) setError(failures.join(' · '))
    else { setParsed(null); setRows([]); if (fileRef.current) fileRef.current.value = '' }
  }

  return (
    <div className="panel" style={{ margin: '0.75rem 0' }}>
      <div className="panel-head">
        <h3 style={{ margin: 0 }}>Upload credit note PDF</h3>
        {(parsed || done || error) && <button type="button" onClick={reset}>Clear</button>}
      </div>
      <p className="hint">
        Reads a JK Paper credit note PDF on this device (nothing is uploaded) and fills in the credit note
        for each matching bill. You review everything first; nothing is saved until you press Save.
        If a bill already has a credit note, this one is added to it.
      </p>
      <input ref={fileRef} type="file" accept="application/pdf,.pdf" onChange={onFile} disabled={busy} />
      {busy && <p>Working…</p>}
      {error && <p className="error">{error}</p>}
      {done && <p className="hint">{done}</p>}

      {parsed && (
        <>
          <p>
            <strong>Credit note {parsed.docNo}</strong> dated {parsed.docDate} — {rows.length} invoices
            ({counts.found} found in the app{counts.notfound ? `, ${counts.notfound} not found` : ''}{counts.applied ? `, ${counts.applied} already added` : ''}).
          </p>
          <ul className="hint" style={{ listStyle: 'none', paddingLeft: 0, margin: '0.25rem 0' }}>
            {parsed.checks.map((c, i) => (
              <li key={i} className={c.ok ? '' : 'error'}>{c.ok ? '✓' : '⚠'} {c.text}</li>
            ))}
          </ul>
          <div className="table-scroll">
            <table className="card-table">
              <thead>
                <tr>
                  <th></th><th>Invoice No.</th><th>Invoice Date</th><th>Total Variance</th>
                  <th>Credit already</th><th>This note (before GST)</th><th>Total after</th><th>Note</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const before = Number(r.bill?.credit_note_amount) || 0
                  const after = round2(before + (r.tick ? Number(r.amount) || 0 : 0))
                  const over = r.bill && r.tick && after > (Number(r.bill.total_variance) || 0) + 1
                  return (
                    <tr key={r.invoiceNo} style={!r.bill ? { opacity: 0.6 } : undefined}>
                      <td data-label="Add"><input type="checkbox" disabled={!r.bill} checked={r.tick} onChange={(e) => patchRow(i, { tick: e.target.checked })} /></td>
                      <td data-label="Invoice No.">{r.invoiceNo}</td>
                      <td data-label="Invoice Date">{r.invoiceDate}</td>
                      <td data-label="Total Variance">{r.bill ? money(r.bill.total_variance) : '—'}</td>
                      <td data-label="Credit already">{r.bill ? money(before) : '—'}</td>
                      <td data-label="This note">
                        <input type="number" step="any" style={{ width: '8rem' }} value={r.amount} disabled={!r.bill} onChange={(e) => patchRow(i, { amount: e.target.value })} />
                      </td>
                      <td data-label="Total after">{r.bill ? money(after) : '—'}</td>
                      <td data-label="Note">
                        {r.status === 'notfound' && 'Bill not in the app — skipped'}
                        {r.status === 'applied' && 'Already added from this credit note'}
                        {r.status === 'adds' && 'Adds to the existing credit note'}
                        {r.status === 'new' && 'New'}
                        {r.lineCount > 1 && ` · ${r.lineCount} lines added together`}
                        {over && <span className="error"> · more than the variance</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', marginTop: '0.5rem', flexWrap: 'wrap' }}>
            <button type="button" onClick={save} disabled={busy || ticked.length === 0}>
              Save {ticked.length} bill{ticked.length === 1 ? '' : 's'} ({money(tickedTotal)})
            </button>
            <span className="hint">Saves the credit note number, amount and date on the ticked bills only.</span>
          </div>
        </>
      )}
    </div>
  )
}
