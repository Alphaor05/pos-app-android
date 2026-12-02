/**
 * receiptBuilder.ts
 *
 * Builds a fully-formatted ESC/POS text receipt from:
 *  - A ReceiptData payload (sale details)
 *  - A ReceiptDesign record loaded from the offline SQLite database
 *
 * The ESC/POS markup used here is compatible with the dantsu/ESCPOS-ThermalPrinter-Android library:
 *  [C] = center, [L] = left, [R] = right
 *  <b>text</b> = bold, <font size='big'>text</font> = large font
 *  [C]-------------------------------- = dashed divider line
 */

import { Platform } from 'react-native';
import { getReceiptDesign, ReceiptDesignRecord } from '@/lib/offlineDb';
import { formatRow4 } from '@/lib/escPosUtils';

export interface ReceiptItem {
  name: string;
  quantity: number;
  price: number;
}

export interface ReceiptPayload {
  orderId: string;
  items: ReceiptItem[];
  subtotal: number;
  discount: number;
  total: number;
  paymentMethod?: string;
  employeeName?: string;
  createdAt?: string;
  shopId?: string | null;
}

// ─── Formatting helpers ────────────────────────────────────────────────────────

function pad(text: string, width: number, align: 'left' | 'right' = 'left'): string {
  const t = text.slice(0, width);
  return align === 'left' ? t.padEnd(width) : t.padStart(width);
}

function twoCol(left: string, right: string, width = 32): string {
  const gap = width - left.length - right.length;
  if (gap <= 0) return `${left.slice(0, width - right.length - 1)} ${right}`;
  return `${left}${' '.repeat(gap)}${right}`;
}

function fmtPrice(val: number): string {
  return `$${val.toFixed(2)}`;
}

function fmtDate(iso?: string): string {
  if (!iso) return new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  try {
    return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

// ─── Default design (fallback if no offline design row exists) ─────────────────

const DEFAULT_DESIGN: Omit<ReceiptDesignRecord, 'id' | 'shop_id'> = {
  header: 'Shaloam Distributors\nMasvingo',
  footer: 'Thank You!\nPowered by CrunchNum',
  receipt_size: '58mm',
};

/**
 * Paper fed after the last printed line, before the cutter fires. This is the
 * visible gap between one receipt and the next, so it should only be as large
 * as the cutter needs.
 *
 * The printer library defaults to 20mm; trailing blank text lines are dropped
 * by its parser, so that 20mm was the entire gap. 10mm clears the cutter on
 * common 58mm/80mm printers while halving the blank paper per receipt.
 */
const MIN_FEED_MM = 10;
const MAX_FEED_MM = 20;

function resolveFeedPaperMM(extraSpace?: string | null): number {
  const parsed = extraSpace ? Number.parseFloat(extraSpace) : NaN;
  if (!Number.isFinite(parsed)) return MIN_FEED_MM;
  return Math.min(Math.max(parsed, MIN_FEED_MM), MAX_FEED_MM);
}

// ─── Core Builder ──────────────────────────────────────────────────────────────

export async function buildReceipt(payload: ReceiptPayload): Promise<{
  formattedText: string;
  widthMM: number;
  charsPerLine: number;
  openCashDrawer?: boolean;
  drawerCmds?: string;
  printMode?: string;
  feedPaperMM: number;
}> {
  // 1. Load design from offline DB (falls back to default if not found)
  let design: Omit<ReceiptDesignRecord, 'id' | 'shop_id'> = DEFAULT_DESIGN;

  if (Platform.OS !== 'web') {
    try {
      const saved = await getReceiptDesign(payload.shopId);
      if (saved) {
        design = saved;
      }
    } catch (err) {
      console.warn('[ReceiptBuilder] Could not load offline design, using default:', err);
    }
  }

  const is80mm = design.receipt_size === '80mm';
  const lineWidth = is80mm ? 48 : 32;
  const divider = '-'.repeat(lineWidth);

  const lines: string[] = [];

  // ── HEADER ──
  if (payload.orderId.startsWith('TEST-')) {
    lines.push("[C]<font size='big'><b>Test Print Successful</b></font>");
    lines.push(`[C]${divider}`);
  }

  const header = design.header || DEFAULT_DESIGN.header;
  if (header) {
    header.split('\n').forEach(line => {
      const trimmed = line.trim();
      // Skip lines that look like phone numbers (e.g. "Cell: 0772816016")
      const isPhone = /(?:Cell|Tel|Phone|Mobile|WhatsApp)[:\s]*[\d\s+\-()]{7,}/i.test(trimmed);
      if (trimmed && !isPhone) {
        lines.push(`[C]<b>${trimmed}</b>`);
      }
    });
  }

  lines.push(`[C]${fmtDate(payload.createdAt)}`);
  lines.push(`[C]${divider}`);

  // ── SALE INFO ──
  lines.push(`[L]Invoice: [R]#${payload.orderId.slice(-8).toUpperCase()}`);
  if (payload.employeeName) {
    lines.push(`[L]Cashier: [R]${payload.employeeName}`);
  }
  lines.push(`[C]${divider}`);

  // ── ITEMS HEADER ──
  formatRow4('Qty', 'Item', 'Price', 'SubT', lineWidth).forEach(ln => {
    lines.push(`[L]<b>${ln}</b>`);
  });
  lines.push(`[C]${divider}`);

  // ── ITEMS ──
  let totalQty = 0;
  for (const item of payload.items) {
    totalQty += item.quantity;
    const lineTotal = item.quantity * item.price;
    
    // Use formatRow4 for the aligned 4-column layout
    formatRow4(
      item.quantity.toString(),
      item.name,
      item.price.toFixed(2),
      lineTotal.toFixed(2),
      lineWidth
    ).forEach(ln => lines.push(`[L]${ln}`));
  }

  lines.push(`[C]${divider}`);

  // ── TOTALS ──
  if (payload.discount && payload.discount > 0) {
    lines.push(`[L]Subtotal:[R]${fmtPrice(payload.subtotal)}`);
    lines.push(`[L]Discount:[R]-${fmtPrice(payload.discount)}`);
  }

  // Grand Total — big and bold
  lines.push(`[L]<b>TOTAL:</b>[R]<b>${fmtPrice(payload.total)}</b>`);

  if (payload.paymentMethod) {
    lines.push(`[L]Payment:[R]${payload.paymentMethod}`);
  }

  lines.push(`[C]${divider}`);

  // ── FOOTER ──
  const footer = design.footer || DEFAULT_DESIGN.footer;
  if (footer) {
    footer.split('\n').forEach(line => {
      lines.push(`[C]${line.trim()}`);
    });
  }

  // Paper feed before the cut. The parser drops trailing blank text lines, so
  // the distance has to be handed to the native printer call explicitly.
  const feedPaperMM = resolveFeedPaperMM(design.extra_space);

  return {
    formattedText: lines.join('\n'),
    widthMM: is80mm ? 72 : 48, // 72mm is standard printable width for 80mm paper
    charsPerLine: lineWidth,
    openCashDrawer: !!design.cash_drawer,
    drawerCmds: design.drawer_cmds || '1B,70,00,3C,FF',
    printMode: design.print_mode || 'Text',
    feedPaperMM
  };
}
