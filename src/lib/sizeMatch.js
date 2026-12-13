// Inch sizes are searched with a tolerance, because the real size is often a little off the
// standard one: 26.1*38 should be found by a search for 26*38. A search for 28*40 matches any
// size whose sides are within +-0.5 inch, i.e. 27.5-28.5 by 39.5-40.5, in either orientation.
// Display/search only: nothing here reads or writes data.
export const SIZE_TOLERANCE_IN = 0.5

// "26.1*38" -> [26.1, 38]; anything that isn't two numbers -> null
export function parseSizePair(str) {
  if (str === null || str === undefined) return null
  const m = String(str).replace(/\s+/g, '').match(/^(\d+(?:\.\d+)?)[*xX](\d+(?:\.\d+)?)$/)
  return m ? [Number(m[1]), Number(m[2])] : null
}

export function sizeMatchesInches(query, sizeIn, tolerance = SIZE_TOLERANCE_IN) {
  const q = parseSizePair(query)
  const s = parseSizePair(sizeIn)
  if (!q || !s) return false
  const near = (a, b) => Math.abs(a - b) <= tolerance + 1e-9
  return (near(q[0], s[0]) && near(q[1], s[1])) || (near(q[0], s[1]) && near(q[1], s[0]))
}
