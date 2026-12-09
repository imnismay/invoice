import React, { useEffect, useState } from 'react';
import './App.css';

const API_BASE = import.meta.env.VITE_API_URL ?? (import.meta.env.DEV ? 'http://localhost:4000' : '');

interface LineItem {
  description: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

interface VerificationCheck {
  code: string;
  label: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
}

interface HistoricalRecord {
  id: string;
  vendor_name: string;
  vendor_tax_id?: string;
  invoice_number: string;
  invoice_date: string;
  po_number?: string;
  currency: string;
  total_amount: number;
  status: string;
  paid_on: string | null;
  payment_ref: string | null;
}

interface InvoiceRecord {
  id: string;
  file_name: string;
  file_sha256: string;
  vendor_name: string;
  vendor_tax_id: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  po_number: string;
  currency: string;
  line_items: LineItem[];
  subtotal: number;
  tax_amount: number;
  total_amount: number;
  clerk_status: 'PENDING_ACTION' | 'APPROVED' | 'REJECTED';
  clerk_note?: string;
  document_preview?: {
    kind: 'uploaded' | 'voucher';
    header?: string;
    gstin?: string;
    address?: string;
    bill_to?: string;
  };
  verification: {
    decision: 'SAFE_TO_APPROVE' | 'NEEDS_REVIEW' | 'BLOCKED_DUPLICATE';
    decisionLabel: string;
    duplicateMatch?: {
      reason: string;
      existing: {
        id: string;
        invoice_number: string;
        invoice_date: string;
        total_amount: number;
        status?: string;
        clerk_status?: string;
        paid_on?: string | null;
        payment_ref?: string | null;
      };
    } | null;
    checks: VerificationCheck[];
  };
  audit_log: Array<{ at: string; actor: string; action: string }>;
}

function formatExistingRecordStatus(existing: {
  status?: string;
  clerk_status?: string;
  paid_on?: string | null;
  payment_ref?: string | null;
}) {
  if (existing.status === 'PAID') {
    return existing.paid_on
      ? `Paid on ${existing.paid_on}${existing.payment_ref ? `, Ref ${existing.payment_ref}` : ''}`
      : 'Paid';
  }
  if (existing.status === 'APPROVED' || existing.clerk_status === 'APPROVED') {
    return 'Approved for Payout';
  }
  if (existing.clerk_status === 'REJECTED') {
    return 'Rejected in Session Queue';
  }
  return 'Already in Active Review Queue';
}

export default function App() {
  const [active, setActive] = useState<InvoiceRecord | null>(null);
  const [draft, setDraft] = useState<InvoiceRecord | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewMime, setPreviewMime] = useState<string>('');
  const [historical, setHistorical] = useState<HistoricalRecord[]>([]);
  const [uploadedQueue, setUploadedQueue] = useState<InvoiceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [barFeedback, setBarFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [showAssumptions, setShowAssumptions] = useState(false);

  const [leftTab, setLeftTab] = useState<'document' | 'ledger'>('document');
  const [rightTab, setRightTab] = useState<'review' | 'audit'>('review');

  async function refreshLedger() {
    try {
      const res = await fetch(`${API_BASE}/api/ledger`);
      if (res.ok) {
        const data = await res.json();
        setHistorical(data.historical || []);
        setUploadedQueue(data.queue || []);
      }
    } catch {
      // Backend still starting
    }
  }

  useEffect(() => {
    refreshLedger();
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  function closeEditor(bannerMessage?: string) {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      setPreviewMime('');
    }
    setActive(null);
    setDraft(null);
    setBarFeedback(null);
    setErrorMsg('');
    if (bannerMessage) {
      setInfoMsg(bannerMessage);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openInvoiceForEdit(record: InvoiceRecord) {
    setErrorMsg('');
    setInfoMsg('');
    setBarFeedback(null);
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      setPreviewMime('');
    }
    setActive(record);
    setDraft(structuredClone(record));
    setDecisionNote(record.clerk_note || '');
    setLeftTab('document');
    setRightTab('review');
  }

  async function handleDeleteRecord(id: string) {
    setErrorMsg('');
    setInfoMsg('');
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/invoices/${id}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete record');

      if (active?.id === id) {
        closeEditor();
      }
      setInfoMsg(`Deleted ${id} from session uploads. You can now re-upload that file for testing.`);
      await refreshLedger();
    } catch (err: any) {
      setErrorMsg(err.message || 'Delete failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setErrorMsg('');
    setInfoMsg('');
    setBarFeedback(null);
    setLoading(true);
    setLeftTab('document');
    setRightTab('review');

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
    setPreviewMime(file.type);

    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch(`${API_BASE}/api/invoices/extract`, {
        method: 'POST',
        body: formData
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Extraction failed');

      setActive(data);
      setDraft(structuredClone(data));
      setDecisionNote(data.clerk_note || '');
      await refreshLedger();
    } catch (err: any) {
      setErrorMsg(err.message || 'Unable to process file.');
    } finally {
      setLoading(false);
      e.target.value = '';
    }
  }

  async function loadSample(sampleKey: string) {
    setErrorMsg('');
    setInfoMsg('');
    setBarFeedback(null);
    setLoading(true);
    setLeftTab('document');
    setRightTab('review');

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setPreviewMime('');

    try {
      const res = await fetch(`${API_BASE}/api/invoices/sample/${sampleKey}`, {
        method: 'POST'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load sample');

      setActive(data);
      setDraft(structuredClone(data));
      setDecisionNote(data.clerk_note || '');
      await refreshLedger();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to load sample');
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveChanges() {
    if (!draft) return;
    setErrorMsg('');
    setInfoMsg('');
    setBarFeedback(null);
    setLoading(true);

    try {
      const res = await fetch(`${API_BASE}/api/invoices/${draft.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, note: decisionNote })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save changes');

      setActive(data);
      setDraft(structuredClone(data));
      setDecisionNote(data.clerk_note || '');
      setBarFeedback({
        type: 'success',
        text: `Saved & re-verified (${data.verification.decisionLabel}). Click Approve now or Close to finish later.`
      });
      await refreshLedger();
    } catch (err: any) {
      setBarFeedback({
        type: 'error',
        text: err.message || 'Save failed'
      });
    } finally {
      setLoading(false);
    }
  }

  async function handleDecision(action: 'APPROVED' | 'REJECTED') {
    if (!active || !draft) return;
    setErrorMsg('');
    setInfoMsg('');
    setBarFeedback(null);
    setLoading(true);

    try {
      // 1. Persist any edits in the form first so Approve/Reject always uses latest fields
      const saveRes = await fetch(`${API_BASE}/api/invoices/${draft.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, note: decisionNote })
      });
      const savedData = await saveRes.json();
      if (!saveRes.ok) throw new Error(savedData.error || 'Failed to save edits before decision');

      if (action === 'APPROVED' && savedData.verification.decision === 'BLOCKED_DUPLICATE') {
        setActive(savedData);
        setDraft(structuredClone(savedData));
        throw new Error('Cannot approve: invoice is blocked as a duplicate.');
      }

      // 2. Record final clerk decision
      const res = await fetch(`${API_BASE}/api/invoices/${active.id}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note: decisionNote })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Decision failed');

      await refreshLedger();
      closeEditor(
        `Invoice ${data.invoice_number} (${data.vendor_name}) marked as ${action}${
          data.clerk_note ? ` — "${data.clerk_note}"` : ''
        }.`
      );
    } catch (err: any) {
      setBarFeedback({
        type: 'error',
        text: err.message || 'Could not record decision'
      });
    } finally {
      setLoading(false);
    }
  }

  function updateLineItem(idx: number, field: keyof LineItem, rawVal: string) {
    if (!draft) return;
    const nextItems = draft.line_items.map((item, i) => {
      if (i !== idx) return item;
      const updated = {
        ...item,
        [field]: field === 'description' ? rawVal : Number(rawVal)
      };
      if (field === 'quantity' || field === 'unit_price') {
        updated.line_total = Math.round(updated.quantity * updated.unit_price * 100) / 100;
      }
      return updated;
    });
    setDraft({ ...draft, line_items: nextItems });
  }

  function addLineItem() {
    if (!draft) return;
    setDraft({
      ...draft,
      line_items: [
        ...draft.line_items,
        { description: '', quantity: 1, unit_price: 0, line_total: 0 }
      ]
    });
  }

  function removeLineItem(idx: number) {
    if (!draft) return;
    setDraft({
      ...draft,
      line_items: draft.line_items.filter((_, i) => i !== idx)
    });
  }

  return (
    <div>
      <header className="topbar">
        <div className="topbar-brand">
          <span className="topbar-title">City Council Accounts Payable</span>
          <span className="topbar-sub">Invoice Extraction & Duplicate Audit Desk</span>
        </div>
        <div className="topbar-actions">
          <button
            className="btn btn-nav btn-sm"
            onClick={() => setShowAssumptions((v) => !v)}
          >
            {showAssumptions ? 'Hide Policy' : 'Audit Policy'}
          </button>
          <a
            className="btn btn-nav btn-sm"
            href={`${API_BASE}/api/export/approved.csv`}
          >
            Export Approved CSV
          </a>
        </div>
      </header>

      <main className="page">
        {showAssumptions && (
          <section className="drawer">
            <strong>Council Operating Assumptions & Verification Rules</strong>
            <ul>
              <li>
                <strong>Ledger Continuity:</strong> Every invoice is checked against historical paid/approved records plus bills uploaded in this session.
              </li>
              <li>
                <strong>3-Layer Duplicate Block:</strong> Blocks identical SHA-256 files, normalized vendor + invoice number matches (e.g. <code>INV-2026-084</code> vs <code>084</code>), and identical vendor + amount within 7 days.
              </li>
              <li>
                <strong>Deterministic Math:</strong> AI extracts printed numbers; server code independently audits <code>qty × rate</code>, subtotal, tax, and total.
              </li>
              <li>
                <strong>Clerk Threshold:</strong> Invoices above <code>INR 50,000</code>, missing a PO number, or from an unregistered vendor require secondary human review.
              </li>
            </ul>
          </section>
        )}

        <section className="toolbar">
          <div className="upload-zone">
            <label className="file-btn">
              Upload Invoice (PDF / Image)
              <input
                type="file"
                accept=".pdf,image/png,image/jpeg,image/webp"
                onChange={handleFileUpload}
                disabled={loading}
              />
            </label>
            <span className="muted-hint">
              {active ? `Active: ${active.file_name} (${active.id})` : 'PDF, PNG, JPG, WEBP · Max 8 MB'}
            </span>
            {active && (
              <button
                className="btn btn-sm"
                onClick={() => closeEditor()}
              >
                ← Back to All Uploads
              </button>
            )}
          </div>

          <div className="sample-strip">
            <span className="muted-hint" style={{ marginRight: '4px' }}>Quick Scenarios:</span>
            <button
              className="btn btn-sm"
              onClick={() => loadSample('sample-clean')}
              disabled={loading}
            >
              1. Clean Bill
            </button>
            <button
              className="btn btn-sm"
              onClick={() => loadSample('sample-duplicate')}
              disabled={loading}
            >
              2. Duplicate Trap
            </button>
            <button
              className="btn btn-sm"
              onClick={() => loadSample('sample-math-error')}
              disabled={loading}
            >
              3. Tax Mismatch
            </button>
          </div>
        </section>

        {errorMsg && (
          <div className="verdict verdict-BLOCKED_DUPLICATE">
            <div>
              <div className="verdict-title">Action Blocked</div>
              <div className="verdict-sub">{errorMsg}</div>
            </div>
          </div>
        )}

        {infoMsg && (
          <div className="verdict verdict-SAFE_TO_APPROVE">
            <div>
              <div className="verdict-title">{infoMsg}</div>
            </div>
          </div>
        )}

        {loading && (
          <div className="card" style={{ padding: '14px 16px', marginBottom: '14px' }}>
            Processing request and running deterministic ledger audit…
          </div>
        )}

        {active && draft ? (
          <div className="workspace">
            {/* LEFT COLUMN: Sticky Document Viewer / Ledger & Uploads Tabs */}
            <section className="card sticky-col">
              <div className="card-tabs">
                <div className="tab-list">
                  <button
                    className={`tab-btn ${leftTab === 'document' ? 'active' : ''}`}
                    onClick={() => setLeftTab('document')}
                  >
                    Source Document
                  </button>
                  <button
                    className={`tab-btn ${leftTab === 'ledger' ? 'active' : ''}`}
                    onClick={() => setLeftTab('ledger')}
                  >
                    Uploads & Ledger ({uploadedQueue.length + historical.length})
                  </button>
                </div>
                <span className="mono muted-hint" style={{ fontSize: '11px' }}>
                  SHA-256: {active.file_sha256.slice(0, 12)}…
                </span>
              </div>

              <div className="card-body">
                {leftTab === 'document' ? (
                  previewUrl ? (
                    previewMime === 'application/pdf' ? (
                      <iframe
                        src={previewUrl}
                        title="Uploaded Invoice PDF"
                        style={{
                          width: '100%',
                          height: '620px',
                          border: '1px solid var(--border)'
                        }}
                      />
                    ) : (
                      <img
                        src={previewUrl}
                        alt="Uploaded Invoice Scan"
                        style={{ maxWidth: '100%', border: '1px solid var(--border)' }}
                      />
                    )
                  ) : active.document_preview?.kind === 'voucher' ? (
                    <div className="voucher-paper">
                      <div style={{ borderBottom: '1px solid #cbd5e1', paddingBottom: '8px', marginBottom: '10px' }}>
                        <div style={{ fontWeight: 700, fontSize: '13.5px' }}>
                          {active.document_preview?.header}
                        </div>
                        <div>GSTIN: {active.document_preview?.gstin}</div>
                        <div>{active.document_preview?.address}</div>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px' }}>
                        <div>
                          <strong>BILL TO:</strong>
                          <div>{active.document_preview?.bill_to}</div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div><strong>INVOICE #:</strong> {active.invoice_number}</div>
                          <div><strong>DATE:</strong> {active.invoice_date}</div>
                          <div><strong>DUE:</strong> {active.due_date || 'N/A'}</div>
                          <div><strong>PO #:</strong> {active.po_number || 'NONE'}</div>
                        </div>
                      </div>
                      <table className="data-table" style={{ background: '#ffffff' }}>
                        <thead>
                          <tr>
                            <th>Description</th>
                            <th style={{ textAlign: 'right' }}>Qty</th>
                            <th style={{ textAlign: 'right' }}>Rate</th>
                            <th style={{ textAlign: 'right' }}>Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {active.line_items.map((item, idx) => (
                            <tr key={idx}>
                              <td>{item.description}</td>
                              <td className="mono" style={{ textAlign: 'right' }}>{item.quantity}</td>
                              <td className="mono" style={{ textAlign: 'right' }}>{item.unit_price.toFixed(2)}</td>
                              <td className="mono" style={{ textAlign: 'right' }}>{item.line_total.toFixed(2)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <div style={{ textAlign: 'right', marginTop: '8px' }}>
                        <div>SUBTOTAL: {active.currency} {active.subtotal.toFixed(2)}</div>
                        <div>TAX: {active.currency} {active.tax_amount.toFixed(2)}</div>
                        <div style={{ fontWeight: 700, marginTop: '4px' }}>
                          PRINTED TOTAL: {active.currency} {active.total_amount.toFixed(2)}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div style={{ padding: '20px', border: '1px solid var(--border)', background: 'var(--bg-muted)', borderRadius: '4px' }}>
                      <strong>Re-opened Session Record: {active.file_name}</strong>
                      <p className="muted-hint" style={{ margin: '6px 0 0' }}>
                        Browser binary blob preview is cleared on page reload, while all extracted fields, SHA-256 fingerprint (<code>{active.file_sha256.slice(0, 16)}…</code>), and audit history remain stored on the server.
                      </p>
                    </div>
                  )
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <div>
                      <div className="section-label">Uploaded Session Files ({uploadedQueue.length})</div>
                      <table className="data-table" style={{ marginBottom: 0 }}>
                        <thead>
                          <tr>
                            <th>File / Invoice #</th>
                            <th>Vendor</th>
                            <th>Status</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {uploadedQueue.map((item) => (
                            <tr key={item.id}>
                              <td>
                                <div className="mono" style={{ fontWeight: 600 }}>{item.invoice_number}</div>
                                <div className="muted-hint" style={{ fontSize: '11px' }}>{item.file_name}</div>
                              </td>
                              <td>{item.vendor_name}</td>
                              <td className="mono">{item.clerk_status}</td>
                              <td>
                                <div style={{ display: 'flex', gap: '4px' }}>
                                  <button
                                    className="btn btn-sm"
                                    onClick={() => openInvoiceForEdit(item)}
                                  >
                                    Edit
                                  </button>
                                  <button
                                    className="btn btn-reject btn-sm"
                                    onClick={() => handleDeleteRecord(item.id)}
                                  >
                                    Delete
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div>
                      <div className="section-label">Historical Payment Ledger ({historical.length})</div>
                      <table className="data-table" style={{ marginBottom: 0 }}>
                        <thead>
                          <tr>
                            <th>Vendor</th>
                            <th>Invoice #</th>
                            <th style={{ textAlign: 'right' }}>Total</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {historical.map((h) => (
                            <tr key={h.id}>
                              <td>{h.vendor_name}</td>
                              <td className="mono">{h.invoice_number}</td>
                              <td className="mono" style={{ textAlign: 'right' }}>
                                {h.currency} {Number(h.total_amount).toFixed(2)}
                              </td>
                              <td className="mono">{h.status}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* RIGHT COLUMN: Review & Editable Fields + Pinned Action Footer */}
            <section className="card">
              <div className="card-tabs">
                <div className="tab-list">
                  <button
                    className={`tab-btn ${rightTab === 'review' ? 'active' : ''}`}
                    onClick={() => setRightTab('review')}
                  >
                    Verification & Fields
                  </button>
                  <button
                    className={`tab-btn ${rightTab === 'audit' ? 'active' : ''}`}
                    onClick={() => setRightTab('audit')}
                  >
                    Audit Trail ({active.audit_log.length})
                  </button>
                </div>
                <span className="mono muted-hint" style={{ fontSize: '11.5px' }}>
                  {active.id} · <strong>{active.clerk_status}</strong>
                </span>
              </div>

              <div className="card-body">
                {rightTab === 'review' ? (
                  <>
                    <div className={`verdict verdict-${active.verification.decision}`}>
                      <div>
                        <div className="verdict-title">{active.verification.decisionLabel}</div>
                        {active.verification.duplicateMatch && (
                          <div className="verdict-sub">
                            Matches prior invoice{' '}
                            <span className="mono">
                              {active.verification.duplicateMatch.existing.invoice_number}
                            </span>{' '}
                            ({formatExistingRecordStatus(active.verification.duplicateMatch.existing)})
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="checks">
                      {active.verification.checks.map((chk) => (
                        <div className="check-row" key={chk.code}>
                          <span className={`badge badge-${chk.status}`}>{chk.status}</span>
                          <div>
                            <strong>{chk.label}:</strong> {chk.detail}
                          </div>
                        </div>
                      ))}
                    </div>

                    {active.clerk_note && (
                      <div
                        style={{
                          padding: '8px 11px',
                          marginBottom: '12px',
                          background: '#f8fafc',
                          border: '1px solid var(--border)',
                          borderRadius: '4px',
                          fontSize: '12.5px'
                        }}
                      >
                        <strong>Saved Clerk Note:</strong> {active.clerk_note}
                      </div>
                    )}

                    <div className="section-label">Invoice Header</div>
                    <div className="fields-grid">
                      <div className="field">
                        <label>Vendor Name</label>
                        <input
                          value={draft.vendor_name}
                          onChange={(e) => setDraft({ ...draft, vendor_name: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label>Vendor Tax ID / GSTIN</label>
                        <input
                          className="mono"
                          value={draft.vendor_tax_id}
                          onChange={(e) => setDraft({ ...draft, vendor_tax_id: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label>Invoice Number</label>
                        <input
                          className="mono"
                          value={draft.invoice_number}
                          onChange={(e) => setDraft({ ...draft, invoice_number: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label>Purchase Order (PO #)</label>
                        <input
                          className="mono"
                          placeholder="e.g. PO-MC-4520"
                          value={draft.po_number}
                          onChange={(e) => setDraft({ ...draft, po_number: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label>Invoice Date</label>
                        <input
                          className="mono"
                          value={draft.invoice_date}
                          onChange={(e) => setDraft({ ...draft, invoice_date: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label>Due Date</label>
                        <input
                          className="mono"
                          value={draft.due_date}
                          onChange={(e) => setDraft({ ...draft, due_date: e.target.value })}
                        />
                      </div>
                    </div>

                    <div className="section-label">
                      <span>Line Items</span>
                      <button type="button" className="btn btn-sm" onClick={addLineItem}>
                        + Add Row
                      </button>
                    </div>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Description</th>
                          <th style={{ width: '68px', textAlign: 'right' }}>Qty</th>
                          <th style={{ width: '96px', textAlign: 'right' }}>Rate</th>
                          <th style={{ width: '104px', textAlign: 'right' }}>Total</th>
                          <th style={{ width: '32px' }}></th>
                        </tr>
                      </thead>
                      <tbody>
                        {draft.line_items.map((item, idx) => (
                          <tr key={idx}>
                            <td>
                              <input
                                value={item.description}
                                onChange={(e) => updateLineItem(idx, 'description', e.target.value)}
                              />
                            </td>
                            <td>
                              <input
                                type="number"
                                className="mono num-input"
                                value={item.quantity}
                                onChange={(e) => updateLineItem(idx, 'quantity', e.target.value)}
                              />
                            </td>
                            <td>
                              <input
                                type="number"
                                className="mono num-input"
                                value={item.unit_price}
                                onChange={(e) => updateLineItem(idx, 'unit_price', e.target.value)}
                              />
                            </td>
                            <td>
                              <input
                                type="number"
                                className="mono num-input"
                                value={item.line_total}
                                onChange={(e) => updateLineItem(idx, 'line_total', e.target.value)}
                              />
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{ padding: '2px 6px' }}
                                onClick={() => removeLineItem(idx)}
                                title="Remove line item"
                              >
                                ×
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>

                    <div className="totals-row">
                      <div className="field">
                        <label>Subtotal ({draft.currency})</label>
                        <input
                          type="number"
                          step="0.01"
                          className="mono num-input"
                          value={draft.subtotal}
                          onChange={(e) => setDraft({ ...draft, subtotal: Number(e.target.value) })}
                        />
                      </div>
                      <div className="field">
                        <label>Tax ({draft.currency})</label>
                        <input
                          type="number"
                          step="0.01"
                          className="mono num-input"
                          value={draft.tax_amount}
                          onChange={(e) => setDraft({ ...draft, tax_amount: Number(e.target.value) })}
                        />
                      </div>
                      <div className="field">
                        <label>Grand Total ({draft.currency})</label>
                        <input
                          type="number"
                          step="0.01"
                          className="mono num-input"
                          style={{ fontWeight: 700 }}
                          value={draft.total_amount}
                          onChange={(e) => setDraft({ ...draft, total_amount: Number(e.target.value) })}
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <div>
                    <div className="section-label">Immutable Record History</div>
                    <ul style={{ margin: 0, paddingLeft: '18px' }}>
                      {active.audit_log.map((entry, idx) => (
                        <li key={idx} className="mono" style={{ fontSize: '12px', marginBottom: '6px' }}>
                          [{entry.at}] <strong>{entry.actor}:</strong> {entry.action}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <div className="action-footer">
                {barFeedback && (
                  <div className={`inline-feedback inline-feedback-${barFeedback.type}`}>
                    {barFeedback.text}
                  </div>
                )}

                <div className="action-row">
                  <button
                    className="btn btn-primary"
                    onClick={handleSaveChanges}
                    disabled={loading}
                    title="Save edited fields & re-run audit rules without closing"
                  >
                    Save & Re-verify
                  </button>

                  <input
                    type="text"
                    className="note-input"
                    placeholder="Optional clerk note…"
                    value={decisionNote}
                    onChange={(e) => setDecisionNote(e.target.value)}
                  />

                  <button
                    className="btn btn-approve"
                    onClick={() => handleDecision('APPROVED')}
                    disabled={loading || active.verification.decision === 'BLOCKED_DUPLICATE'}
                    title={
                      active.verification.decision === 'BLOCKED_DUPLICATE'
                        ? 'Duplicate-blocked invoices cannot be approved'
                        : 'Save edits, approve for payout, and return to list'
                    }
                  >
                    Approve
                  </button>

                  <button
                    className="btn btn-reject"
                    onClick={() => handleDecision('REJECTED')}
                    disabled={loading}
                    title="Reject invoice and return to list"
                  >
                    Reject
                  </button>

                  <button
                    className="btn"
                    onClick={() => closeEditor()}
                    disabled={loading}
                    title="Return to Uploaded Session Invoices list"
                  >
                    Close
                  </button>
                </div>
              </div>
            </section>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* Uploaded Invoices Queue — visible immediately even after browser reload */}
            <section className="card">
              <div className="card-tabs">
                <span style={{ fontWeight: 600, fontSize: '13px', color: 'var(--text-main)' }}>
                  Uploaded Session Invoices ({uploadedQueue.length})
                </span>
                <span className="muted-hint">
                  Testing Note: Without deleting an existing copy of the same SHA-256 file below, re-uploading it will trigger a duplicate block
                </span>
              </div>
              <div className="card-body" style={{ padding: 0 }}>
                <table className="data-table" style={{ marginBottom: 0, border: 'none' }}>
                  <thead>
                    <tr>
                      <th>File & SHA-256</th>
                      <th>Supplier</th>
                      <th>Invoice #</th>
                      <th style={{ textAlign: 'right' }}>Total</th>
                      <th>Audit Verdict</th>
                      <th>Clerk Status & Note</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {uploadedQueue.length > 0 ? (
                      uploadedQueue.map((u) => (
                        <tr key={u.id}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{u.file_name}</div>
                            <div className="mono muted-hint" style={{ fontSize: '11px' }}>
                              {u.id} · SHA: {u.file_sha256.slice(0, 12)}…
                            </div>
                          </td>
                          <td>{u.vendor_name}</td>
                          <td className="mono" style={{ fontWeight: 600 }}>{u.invoice_number}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>
                            {u.currency} {Number(u.total_amount).toFixed(2)}
                          </td>
                          <td>
                            <span
                              className={`badge ${
                                u.verification.decision === 'SAFE_TO_APPROVE'
                                  ? 'badge-PASS'
                                  : u.verification.decision === 'BLOCKED_DUPLICATE'
                                  ? 'badge-FAIL'
                                  : 'badge-WARN'
                              }`}
                            >
                              {u.verification.decisionLabel}
                            </span>
                          </td>
                          <td>
                            <div className="mono" style={{ fontSize: '11.5px' }}>{u.clerk_status}</div>
                            {u.clerk_note && (
                              <div className="muted-hint" style={{ fontSize: '11.5px' }}>
                                Note: {u.clerk_note}
                              </div>
                            )}
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: '6px' }}>
                              <button
                                className="btn btn-sm"
                                onClick={() => openInvoiceForEdit(u)}
                                disabled={loading}
                              >
                                Open / Edit
                              </button>
                              <button
                                className="btn btn-reject btn-sm"
                                onClick={() => handleDeleteRecord(u.id)}
                                disabled={loading}
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={7} style={{ textAlign: 'center', padding: '18px', color: 'var(--text-muted)' }}>
                          No files uploaded in this session yet. Upload a PDF/scan above or run one of the 3 quick scenarios.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Pre-seeded Historical Payment Ledger */}
            <section className="card">
              <div className="card-tabs">
                <span style={{ fontWeight: 600, fontSize: '13px', color: 'var(--text-main)' }}>
                  Council Payment Ledger — Existing Paid & Approved Bills ({historical.length})
                </span>
                <span className="muted-hint">
                  Incoming uploads are audited against these records to catch duplicates
                </span>
              </div>
              <div className="card-body" style={{ padding: 0 }}>
                <table className="data-table" style={{ marginBottom: 0, border: 'none' }}>
                  <thead>
                    <tr>
                      <th>Record ID</th>
                      <th>Registered Supplier</th>
                      <th>Invoice #</th>
                      <th>PO #</th>
                      <th>Invoice Date</th>
                      <th style={{ textAlign: 'right' }}>Total Amount</th>
                      <th>Ledger Status</th>
                      <th>Settlement Ref</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historical.length > 0 ? (
                      historical.map((h) => (
                        <tr key={h.id}>
                          <td className="mono">{h.id}</td>
                          <td>{h.vendor_name}</td>
                          <td className="mono" style={{ fontWeight: 600 }}>{h.invoice_number}</td>
                          <td className="mono">{h.po_number || '—'}</td>
                          <td className="mono">{h.invoice_date}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>
                            {h.currency} {Number(h.total_amount).toFixed(2)}
                          </td>
                          <td>
                            <span className={`badge ${h.status === 'PAID' ? 'badge-PASS' : 'badge-WARN'}`}>
                              {h.status}
                            </span>
                          </td>
                          <td className="mono muted-hint">
                            {h.payment_ref ? `${h.payment_ref} (${h.paid_on})` : 'Pending payout batch'}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={8} style={{ textAlign: 'center', padding: '18px', color: 'var(--text-muted)' }}>
                          Connecting to Council Ledger API ({API_BASE})…
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}