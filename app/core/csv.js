const RISKY = /^[=+\-@\t\r]/;

export function csvCell(value) {
  if (value == null) return '';
  let s = String(value);
  if (typeof value !== 'number' && RISKY.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const toCsv = ({ columns = [], rows = [] }) =>
  [columns, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');

export const csvName = (report, table, month) =>
  `mullo-${[report, table, month].filter(Boolean).join('-').replace(/[^\w-]+/g, '-')}.csv`;
