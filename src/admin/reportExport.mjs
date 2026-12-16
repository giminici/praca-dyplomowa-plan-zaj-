const csvCell = (value) => {
  let text = value == null ? '' : String(value)
  if (/^[\s]*[=+\-@]/.test(text)) {
    text = `'${text}`
  }
  return `"${text.replace(/"/g, '""')}"`
}

export const createCsvContent = (headers, rows) => (
  [headers, ...rows]
    .map((row) => row.map(csvCell).join(';'))
    .join('\r\n')
)

export const downloadCsvReport = (filename, headers, rows) => {
  const blob = new Blob([`\uFEFF${createCsvContent(headers, rows)}`], {
    type: 'text/csv;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
