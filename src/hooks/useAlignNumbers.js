import { useEffect } from 'react'

// Display only: right-aligns table columns that are mostly numbers by setting a
// data-num attribute that the stylesheet reads. It never touches table content
// or app data, and a data attribute is not something React overwrites.
const NUMERIC = /^[-+]?[\d,]+(\.\d+)?\s*(%|kg)?$/

function setNum(cell, on) {
  if (on) {
    if (cell.dataset.num !== '1') cell.dataset.num = '1'
  } else if (cell.dataset.num) {
    delete cell.dataset.num
  }
}

// free-text columns: let them wrap (instead of stretching the table) and keep them left-aligned
const TEXT_HEADER = /^(remarks?|notes?|edited by)/i

function setWrap(cell, on) {
  if (on) {
    if (cell.dataset.wrap !== '1') cell.dataset.wrap = '1'
  } else if (cell.dataset.wrap) {
    delete cell.dataset.wrap
  }
}

function alignTable(table) {
  const body = table.tBodies[0]
  if (!body) return
  const rows = [...body.rows].filter((r) => ![...r.cells].some((c) => c.colSpan > 1))
  if (rows.length === 0) return
  const cols = rows[0].cells.length
  const headRow = table.tHead?.rows[0]
  for (let i = 0; i < cols; i++) {
    if (headRow?.cells[i] && TEXT_HEADER.test(headRow.cells[i].textContent.trim())) {
      for (const r of rows) {
        if (r.cells[i]) { setWrap(r.cells[i], true); setNum(r.cells[i], false) }
      }
      setWrap(headRow.cells[i], true)
      setNum(headRow.cells[i], false)
      continue
    }
    let filled = 0
    let numeric = 0
    for (const r of rows) {
      const text = r.cells[i]?.textContent.trim()
      if (!text) continue
      filled += 1
      if (NUMERIC.test(text)) numeric += 1
    }
    const isNum = filled > 0 && numeric / filled >= 0.8
    for (const r of rows) {
      if (r.cells[i]) setNum(r.cells[i], isNum)
    }
    if (headRow?.cells[i]) setNum(headRow.cells[i], isNum)
  }
}

export function useAlignNumbers(ref) {
  useEffect(() => {
    const root = ref.current
    if (!root) return undefined
    let timer = null
    const run = () => {
      timer = null
      root.querySelectorAll('table').forEach(alignTable)
    }
    const schedule = () => {
      if (timer === null) timer = setTimeout(run, 80)
    }
    run()
    // content only (not attributes), so our own data-num changes cannot loop
    const observer = new MutationObserver(schedule)
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      if (timer !== null) clearTimeout(timer)
    }
  }, [ref])
}
