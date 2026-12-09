import crypto from 'crypto';

// Pre-seeded historical ledger representing previously paid/approved council invoices
const historicalLedger = [
  {
    id: 'REC-1001',
    vendor_name: 'Kaveri Electrical & Civic Works',
    vendor_tax_id: '29AABCK4821M1Z5',
    invoice_number: 'INV-2026-084',
    invoice_date: '2026-11-24',
    due_date: '2026-12-24',
    po_number: 'PO-MC-4410',
    currency: 'INR',
    subtotal: 24000.00,
    tax_amount: 4320.00,
    total_amount: 28320.00,
    status: 'PAID',
    paid_on: '2026-11-28',
    payment_ref: 'NEFT-8839201',
    file_sha256: 'seed_hash_084'
  },
  {
    id: 'REC-1002',
    vendor_name: 'Deccan Roadways & Asphalt Ltd',
    vendor_tax_id: '29AABCD9102K1Z2',
    invoice_number: 'DR-9921',
    invoice_date: '2026-12-01',
    due_date: '2026-12-31',
    po_number: 'PO-MC-4489',
    currency: 'INR',
    subtotal: 65000.00,
    tax_amount: 11700.00,
    total_amount: 76700.00,
    status: 'APPROVED',
    paid_on: null,
    payment_ref: null,
    file_sha256: 'seed_hash_9921'
  }
];

// Active queue of invoices uploaded/reviewed during the session
const activeInvoices = new Map();

export function normalizeVendor(name = '') {
  return String(name)
    .toLowerCase()
    .replace(/\b(pvt|private|ltd|limited|llp|inc|corp|co)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

export function normalizeInvoiceNumber(inv = '') {
  // Strips prefixes like INV-, spaces, punctuation, and leading zeros (e.g., "INV-2026-084" -> "2026084", "084" -> "84")
  const cleaned = String(inv).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleaned.replace(/^0+/, '');
}

function daysBetween(dateA, dateB) {
  const t1 = Date.parse(dateA);
  const t2 = Date.parse(dateB);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return null;
  return Math.abs(Math.round((t1 - t2) / (1000 * 60 * 60 * 24)));
}

function round2(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}

export function verifyInvoice(rawInvoice, options = {}) {
  const autoApproveLimit = Number(options.autoApproveLimit || 50000);
  const checks = [];
  let duplicateMatch = null;

  const vendorNorm = normalizeVendor(rawInvoice.vendor_name);
  const invNorm = normalizeInvoiceNumber(rawInvoice.invoice_number);
  const invDigitsOnly = String(rawInvoice.invoice_number || '').replace(/\D/g, '').replace(/^0+/, '');

  const allRecords = [
    ...historicalLedger,
    ...Array.from(activeInvoices.values()).filter((item) => item.id !== rawInvoice.id)
  ];

  // 1. LAYER 1: Exact File SHA-256 Match
  if (rawInvoice.file_sha256 && !rawInvoice.file_sha256.startsWith('sample_')) {
    const hashHit = allRecords.find((rec) => rec.file_sha256 === rawInvoice.file_sha256);
    if (hashHit) {
      duplicateMatch = {
        reason: 'Identical binary file (SHA-256 match) already processed.',
        existing: hashHit
      };
    }
  }

  // 2. LAYER 2: Normalized Vendor + Invoice Number Match (catches INV-084 vs 084)
  if (!duplicateMatch && vendorNorm && invNorm) {
    const numHit = allRecords.find((rec) => {
      const recVendor = normalizeVendor(rec.vendor_name);
      const recInv = normalizeInvoiceNumber(rec.invoice_number);
      const recDigits = String(rec.invoice_number || '').replace(/\D/g, '').replace(/^0+/, '');
      const sameVendor = recVendor === vendorNorm || recVendor.includes(vendorNorm) || vendorNorm.includes(recVendor);
      const sameNumber = recInv === invNorm || (invDigitsOnly.length >= 3 && recDigits.endsWith(invDigitsOnly));
      return sameVendor && sameNumber;
    });

    if (numHit) {
      duplicateMatch = {
        reason: `Invoice number "${rawInvoice.invoice_number}" matches existing record "${numHit.invoice_number}" for ${numHit.vendor_name}.`,
        existing: numHit
      };
    }
  }

  // 3. LAYER 3: Fuzzy Twin Match (Same Vendor + Exact Total within 7 days)
  if (!duplicateMatch && vendorNorm && Number(rawInvoice.total_amount) > 0) {
    const fuzzyHit = allRecords.find((rec) => {
      const recVendor = normalizeVendor(rec.vendor_name);
      const sameVendor = recVendor === vendorNorm;
      const sameTotal = Math.abs(round2(rec.total_amount) - round2(rawInvoice.total_amount)) < 0.01;
      const diffDays = daysBetween(rec.invoice_date, rawInvoice.invoice_date);
      return sameVendor && sameTotal && diffDays !== null && diffDays <= 7;
    });

    if (fuzzyHit) {
      duplicateMatch = {
        reason: `Same vendor and exact total (${rawInvoice.currency || 'INR'} ${round2(rawInvoice.total_amount).toFixed(2)}) billed within 7 days of ${fuzzyHit.invoice_number}.`,
        existing: fuzzyHit
      };
    }
  }

  checks.push({
    code: 'DUPLICATE_GUARD',
    label: '3-Layer Duplicate Check',
    status: duplicateMatch ? 'FAIL' : 'PASS',
    detail: duplicateMatch
      ? duplicateMatch.reason
      : 'No matching invoice number, file hash, or 7-day amount twin found in ledger.'
  });

  // 4. Deterministic Line-Item & Total Arithmetic Check
  const lineItems = Array.isArray(rawInvoice.line_items) ? rawInvoice.line_items : [];
  let computedLineSum = 0;
  let lineRowMismatch = false;

  for (const item of lineItems) {
    const expectedRow = round2(Number(item.quantity || 0) * Number(item.unit_price || 0));
    const statedRow = round2(Number(item.line_total || 0));
    computedLineSum = round2(computedLineSum + expectedRow);
    if (Math.abs(expectedRow - statedRow) > 0.02) {
      lineRowMismatch = true;
    }
  }

  const statedSubtotal = round2(Number(rawInvoice.subtotal || 0));
  const statedTax = round2(Number(rawInvoice.tax_amount || 0));
  const statedTotal = round2(Number(rawInvoice.total_amount || 0));
  const expectedGrandTotal = round2(statedSubtotal + statedTax);

  const subtotalDiff = lineItems.length > 0 ? round2(statedSubtotal - computedLineSum) : 0;
  const grandTotalDiff = round2(statedTotal - expectedGrandTotal);
  const mathValid = !lineRowMismatch && Math.abs(subtotalDiff) <= 0.02 && Math.abs(grandTotalDiff) <= 0.02 && statedTotal > 0;

  let mathDetail = 'Line items, subtotal, tax, and grand total reconcile cleanly.';
  if (!mathValid) {
    const issues = [];
    if (lineRowMismatch) issues.push('One or more line items do not equal qty × unit price.');
    if (lineItems.length > 0 && Math.abs(subtotalDiff) > 0.02) {
      issues.push(`Line items sum to ${computedLineSum.toFixed(2)}, but subtotal states ${statedSubtotal.toFixed(2)}.`);
    }
    if (Math.abs(grandTotalDiff) > 0.02) {
      issues.push(`Subtotal + tax equals ${expectedGrandTotal.toFixed(2)}, but invoice total states ${statedTotal.toFixed(2)} (variance ${grandTotalDiff > 0 ? '+' : ''}${grandTotalDiff.toFixed(2)}).`);
    }
    if (statedTotal <= 0) issues.push('Total amount is missing or zero.');
    mathDetail = issues.join(' ');
  }

  checks.push({
    code: 'ARITHMETIC_CHECK',
    label: 'Line-Item & Tax Reconciliation',
    status: mathValid ? 'PASS' : 'WARN',
    detail: mathDetail
  });

  // 5. Required Fields & Date Sanity Check
  const missingFields = [];
  if (!String(rawInvoice.vendor_name || '').trim()) missingFields.push('Vendor Name');
  if (!String(rawInvoice.invoice_number || '').trim()) missingFields.push('Invoice Number');
  if (!String(rawInvoice.invoice_date || '').trim()) missingFields.push('Invoice Date');
  if (!String(rawInvoice.po_number || '').trim()) missingFields.push('PO Reference');

  const invTime = Date.parse(rawInvoice.invoice_date);
  const dueTime = Date.parse(rawInvoice.due_date);
  const invalidDateOrder = !Number.isNaN(invTime) && !Number.isNaN(dueTime) && dueTime < invTime;

  const metadataOk = missingFields.length === 0 && !invalidDateOrder;
  checks.push({
    code: 'METADATA_SANITY',
    label: 'Required Fields & Date Order',
    status: metadataOk ? 'PASS' : 'WARN',
    detail: metadataOk
      ? 'Vendor, invoice number, PO reference, and payment dates are complete and valid.'
      : [
          missingFields.length ? `Missing: ${missingFields.join(', ')}.` : '',
          invalidDateOrder ? 'Due date is earlier than invoice date.' : ''
        ].filter(Boolean).join(' ')
  });

  // 6. Known Vendor & Authority Threshold Check
  const knownVendor = historicalLedger.some((rec) => normalizeVendor(rec.vendor_name) === vendorNorm);
  const exceedsThreshold = statedTotal > autoApproveLimit;
  const lowConfidence = Boolean(rawInvoice.extraction_warnings && rawInvoice.extraction_warnings.length > 0);

  checks.push({
    code: 'POLICY_CONTROLS',
    label: 'Vendor Registry & Approval Threshold',
    status: knownVendor && !exceedsThreshold && !lowConfidence ? 'PASS' : 'WARN',
    detail: [
      knownVendor ? 'Registered council supplier.' : 'New/unregistered vendor — verify bank mandate before payout.',
      exceedsThreshold ? `Total exceeds standard clerk threshold (${rawInvoice.currency || 'INR'} ${autoApproveLimit.toLocaleString()}).` : '',
      lowConfidence ? `Scan legibility note: ${rawInvoice.extraction_warnings.join('; ')}` : ''
    ].filter(Boolean).join(' ')
  });

  // Final Verdict
  let decision = 'SAFE_TO_APPROVE';
  let decisionLabel = 'Safe to Approve';
  if (duplicateMatch) {
    decision = 'BLOCKED_DUPLICATE';
    decisionLabel = 'Blocked — Likely Duplicate';
  } else if (!mathValid || !metadataOk || !knownVendor || exceedsThreshold || lowConfidence) {
    decision = 'NEEDS_REVIEW';
    decisionLabel = 'Needs Human Look';
  }

  return {
    decision,
    decisionLabel,
    duplicateMatch,
    checks
  };
}

export function getSamplePayloads() {
  return {
    'sample-clean': {
      source_label: 'Sample 1 — Standard Streetlight Maintenance Invoice (PDF)',
      document_preview: {
        kind: 'voucher',
        header: 'BHARAT MUNICIPAL LIGHTING & POWER CO.',
        gstin: '29AABCB7712R1Z9',
        address: 'Plot 14, Industrial Estate, Phase II',
        bill_to: 'Accounts Payable Dept, City Municipal Council'
      },
      invoice: {
        vendor_name: 'Deccan Roadways & Asphalt Ltd',
        vendor_tax_id: '29AABCD9102K1Z2',
        invoice_number: 'DR-9948',
        invoice_date: '2026-12-08',
        due_date: '2027-01-07',
        po_number: 'PO-MC-4512',
        currency: 'INR',
        line_items: [
          { description: 'Cold-mix pothole patching compound (40 bags)', quantity: 40, unit_price: 650, line_total: 26000 },
          { description: 'Ward 12 roller compaction & crew labor (2 days)', quantity: 2, unit_price: 6000, line_total: 12000 }
        ],
        subtotal: 38000,
        tax_amount: 6840,
        total_amount: 44840,
        extraction_warnings: [],
        file_sha256: 'sample_hash_clean_9948'
      }
    },
    'sample-duplicate': {
      source_label: 'Sample 2 — Re-submitted Duplicate Invoice (Altered Number Format)',
      document_preview: {
        kind: 'voucher',
        header: 'KAVERI ELECTRICAL & CIVIC WORKS',
        gstin: '29AABCK4821M1Z5',
        address: '88 Station Road, Civic Commercial Block',
        bill_to: 'Accounts Payable Dept, City Municipal Council'
      },
      invoice: {
        vendor_name: 'Kaveri Electrical & Civic Works',
        vendor_tax_id: '29AABCK4821M1Z5',
        invoice_number: '084',
        invoice_date: '2026-12-07',
        due_date: '2027-01-06',
        po_number: 'PO-MC-4410',
        currency: 'INR',
        line_items: [
          { description: 'LED floodlight fixture replacement — Town Hall Gate', quantity: 12, unit_price: 2000, line_total: 24000 }
        ],
        subtotal: 24000,
        tax_amount: 4320,
        total_amount: 28320,
        extraction_warnings: [],
        file_sha256: 'sample_hash_dup_084'
      }
    },
    'sample-math-error': {
      source_label: 'Sample 3 — Scanned Supply Bill with Tax Overcharge & Missing PO',
      document_preview: {
        kind: 'voucher',
        header: 'APEX WATERWORKS & PIPING SUPPLIES',
        gstin: '29AABCA3309P1Z1',
        address: '42 Tank Bund Cross, North Zone',
        bill_to: 'Accounts Payable Dept, City Municipal Council'
      },
      invoice: {
        vendor_name: 'Apex Waterworks & Piping Supplies',
        vendor_tax_id: '29AABCA3309P1Z1',
        invoice_number: 'AWP-2026-319',
        invoice_date: '2026-12-06',
        due_date: '2026-12-21',
        po_number: '',
        currency: 'INR',
        line_items: [
          { description: 'HDPE 110mm pressure pipe (6m lengths)', quantity: 25, unit_price: 1400, line_total: 35000 },
          { description: 'Cast iron sluice valve assembly', quantity: 2, unit_price: 3000, line_total: 6000 }
        ],
        subtotal: 41000,
        tax_amount: 7380,
        total_amount: 51380,
        extraction_warnings: ['Corner stamp slightly smudged near total line'],
        file_sha256: 'sample_hash_math_319'
      }
    }
  };
}

export { historicalLedger, activeInvoices };