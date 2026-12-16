function SortHeader({ label, sortKey, sortConfig, onSort }) {
  const isActive = sortConfig?.key === sortKey
  const direction = isActive ? sortConfig.direction : null
  const arrow = isActive ? (direction === 'asc' ? ' ↑' : ' ↓') : ''
  const ariaSort = direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'

  return (
    <th scope="col" aria-sort={ariaSort}>
      <button
        type="button"
        className="sortable-header-button"
        onClick={() => onSort(sortKey)}
      >
        {label}
        <span aria-hidden="true">{arrow}</span>
      </button>
    </th>
  )
}

export default SortHeader
