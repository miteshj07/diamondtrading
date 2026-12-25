// Display helpers. Values arrive as exact decimal strings ("292091.00");
// these only decide how they look.

const inrFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2, trailingZeroDisplay: 'stripIfInteger' });
const usdFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const signed = (symbol: string, format: Intl.NumberFormat, value: string | number): string =>
  (Number(value) < 0 ? '−' : '') + symbol + format.format(Math.abs(Number(value)));

/** Rupees with lakh grouping: "₹2,92,091". */
export const inr = (value: string | number): string => signed('₹', inrFormat, value);

/** Dollars: "$3,508.60". */
export const usd = (value: string | number): string => signed('$', usdFormat, value);

/** The value, or null while something typed is not a number yet. */
export const attempt = <T,>(fn: () => T): T | null => {
  try {
    return fn();
  } catch {
    return null;
  }
};

/** Whole rupees, for headline figures. */
export const rupees = (value: string | number): string => inr(Math.round(Number(value)));

export const moneyIn = (currency: string, value: string | number): string => (currency === 'INR' ? inr(value) : usd(value));

/** "-35.00" becomes "−35%", "-41.50" becomes "−41.5%". */
export function percent(value: string): string {
  const n = Number(value);
  const text = String(Math.abs(n));
  return `${n < 0 ? '−' : n > 0 ? '+' : ''}${text}%`;
}

/** "2027-01-01" becomes "1 Jan 2027". */
export const dateLabel = (iso: string): string => dateFormat.format(new Date(`${iso}T00:00:00Z`));

export const todayIso = (): string => {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
};

const DAY_MS = 86_400_000;
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' });

/** A due date the way a person says it: "4 days late", "Today", "Tuesday". */
export function whenDue(iso: string, today = todayIso()): string {
  const days = Math.round((Date.parse(iso) - Date.parse(today)) / DAY_MS);
  if (days < 0) return days === -1 ? '1 day late' : `${-days} days late`;
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return days < 7 ? weekday.format(new Date(iso)) : dateLabel(iso);
}

/** "Round F VS1, EX EX EX, GIA 2141438169" */
export function describe(l: { shape: string | null; color: string | null; clarity: string | null; cut?: string | null; polish?: string | null; symmetry?: string | null; lab?: string | null; reportNo?: string | null }): string {
  return [[l.shape, l.color, l.clarity], [l.cut, l.polish, l.symmetry], [l.lab, l.reportNo]]
    .map((group) => group.filter(Boolean).join(' '))
    .filter(Boolean)
    .join(', ');
}

/** Hand a file to the browser to save. */
export function saveFile(name: string, content: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const STATUS_LABEL: Record<string, string> = {
  AVAILABLE: 'Available',
  ON_MEMO: 'On memo',
  PARTIAL_LEFT: 'Partial left',
  SOLD: 'Sold',
  RETURNED: 'Returned',
};
export const statusLabel = (status: string): string => STATUS_LABEL[status] ?? status;

const KIND_LABEL: Record<string, string> = {
  CERTIFIED: 'Certified',
  NON_CERT_SINGLE: 'Single, no certificate',
  PARCEL: 'Loose parcel',
};
export const kindLabel = (kind: string): string => KIND_LABEL[kind] ?? kind;

/** Turn "lines.0.carats: ..." from the rules engine into words a trader reads. */
export function friendlyProblem(detail: string): string {
  const names: Record<string, string> = {
    carats: 'carats',
    'pricing.rap': 'Rap',
    'pricing.discountPct': 'discount %',
    'pricing.termsPct': 'terms %',
    'pricing.ratePerCarat': 'rate per carat',
    'pricing.mode': 'pricing',
    tablePct: 'table %',
    depthPct: 'depth %',
    stockId: 'Stock ID',
    pcs: 'pieces',
  };
  const top: Record<string, string> = {
    bankRate: 'Bank rate',
    defaultTermsPct: 'Default terms %',
    dueDays: 'Due days',
    purchaseDate: 'Purchase date',
    supplierId: 'Supplier',
    buyerId: 'Buyer',
    partyId: 'Party',
    accountId: 'Book',
    saleDate: 'Sale date',
    paymentDate: 'Payment date',
    name: 'Name',
    mode: 'Paid by',
    amount: 'Amount',
    openingBalance: 'Opening balance',
    brokerId: 'Broker',
    lines: 'Stones',
  };
  const expense = /^expenses\.\d+: (.*)$/.exec(detail);
  if (expense) return expense[1]!;
  const line = /^lines\.(\d+)(?:\.([\w.]+))?: (.*)$/.exec(detail);
  if (line) {
    const stone = `Stone ${Number(line[1]) + 1}`;
    const field = line[2] ? names[line[2]] ?? line[2] : null;
    return field ? `${stone}, ${field}: ${line[3]}` : `${stone}: ${line[3]}`;
  }
  const field = /^(\w+): (.*)$/.exec(detail);
  if (field && top[field[1]!]) return `${top[field[1]!]}: ${field[2]}`;
  return detail;
}
