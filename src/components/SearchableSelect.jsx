import { useEffect, useRef, useState } from 'react'

export default function SearchableSelect({ options, value, onChange, placeholder, required, disabled, className, filter }) {
  const [searchText, setSearchText] = useState('')
  const [isOpen, setIsOpen] = useState(false)
  const wrapperRef = useRef(null)

  // an empty value always means "nothing chosen" — show the placeholder,
  // even if an option happens to use '' as its own value (e.g. a "None" entry)
  const selected = value ? options.find((o) => String(o.value) === String(value)) : undefined

  useEffect(() => {
    setSearchText(selected ? selected.label : '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, options])

  useEffect(() => {
    function handleClickOutside(e) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
        setIsOpen(false)
        setSearchText(selected ? selected.label : '')
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [selected])

  // `filter(option, text)` lets a picker search its own way (words in any order, sizes...).
  // While the box still shows the chosen option's own label, list everything.
  const filtered = options.filter((o) => {
    if (!filter) return o.label.toLowerCase().includes(searchText.toLowerCase())
    if (!searchText.trim() || (selected && searchText === selected.label)) return true
    return filter(o, searchText.trim().toLowerCase())
  })

  function selectOption(option) {
    onChange(option.value)
    setSearchText(option.label)
    setIsOpen(false)
  }

  return (
    <div className={`searchable-select${className ? ` ${className}` : ''}`} ref={wrapperRef}>
      <input
        type="text"
        value={searchText}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        onFocus={() => setIsOpen(true)}
        onChange={(e) => {
          setSearchText(e.target.value)
          setIsOpen(true)
        }}
      />
      {isOpen && (
        <ul className="searchable-select-list">
          {filtered.length > 0
            ? filtered.map((o) => (
                <li key={o.value} onMouseDown={() => selectOption(o)}>{o.label}</li>
              ))
            : <li className="searchable-select-empty">No matches</li>}
        </ul>
      )}
    </div>
  )
}
