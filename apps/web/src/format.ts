// Display helpers. Values arrive as exact decimal strings ("292091.00");
// these only decide how they look.

const inrFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const usdFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Rupees with lakh grouping: "₹2,92,091". */
export const inr = (value: string | number): string => `₹${inrFormat.format(Number(value))}`;

/** Dollars: "$3,508.60". */
export const usd = (value: string | number): string => `$${usdFormat.format(Number(value))}`;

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
    brokerId: 'Broker',
    lines: 'Stones',
  };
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
