# Council Invoice Verification Desk: Mayur Dammannanavar

## The problem, in my words
A city council accounts payable team processes hundreds of supplier PDFs and scans every week by manually retyping numbers into their payment system. Manual entry slows down payouts, lets arithmetic errors slip through, and already caused one invoice to be paid twice last month. The team needs a focused web tool where AI extracts structured fields from messy invoices, while deterministic code checks the math, flags policy exceptions, and blocks duplicate bills before a clerk approves payment.

## Questions I asked (and the answers), and questions I'd still ask
Because a live council stakeholder was not available during the build, I defined the operational questions up front and surfaced my working answers directly inside the app's **Audit Policy** drawer:

1. **What counts as a duplicate invoice?**
   - *Working answer:* Identical file re-uploads, the same vendor and invoice number formatted differently (such as `INV-2026-084` vs. `084`), or the same vendor billing the exact same total within 7 days.
   - *Question I'd still ask:* Should fixed-fee recurring maintenance contracts billed weekly or monthly be exempted from the 7-day same-amount check?
2. **When can a clerk approve a bill directly vs. flagging it for review?**
   - *Working answer:* Invoices up to `INR 50,000` with a Purchase Order (`PO #`), a registered supplier record, and exact arithmetic are marked **Safe to Approve**; bills above `INR 50,000`, missing a PO, or from an unregistered vendor are marked **Needs Human Look**.
   - *Question I'd still ask:* Does the council enforce department-specific approval caps or require 3-way matching against Goods Received Notes (GRNs)?
3. **What output format does the payment system expect?**
   - *Working answer:* A UTF-8 CSV batch export (`Export Approved CSV`) containing vendor details, tax ID, PO number, itemized amounts, clerk notes, and file `SHA-256`.
   - *Question I'd still ask:* Does the council's treasury/ERP platform support direct webhook ingestion or ISO 20022 XML payout files?
4. **Are there privacy or retention constraints on supplier documents?**
   - *Working answer:* Uploaded files are processed in RAM only (not written to disk) and fingerprinted via `SHA-256`.
   - *Question I'd still ask:* Do municipal audit rules require encrypted object storage retention of source PDFs for 7+ years?

## Assumptions I made
- **AI extracts; deterministic rules verify:** LLMs can miscalculate totals or follow prompt-injection instructions hidden inside untrusted documents. Gemini is restricted to structured extraction (`temperature: 0` with a strict JSON schema) and instructed to copy printed figures without fixing math errors, while plain JavaScript (`verifier.js`) independently audits every line item, tax amount, and duplicate rule.
- **Pre-seeded payment ledger continuity:** The app initializes with historical `PAID` and `APPROVED` council records in memory and appends newly approved session bills so duplicate detection works immediately on first load.
- **Human-in-the-loop correction with hard duplicate blocks:** Clerks can edit misread OCR fields, attach audit notes, and click **Save & Re-verify** to re-run all checks, while duplicate-blocked invoices have the **Approve** action disabled on both the frontend and backend API.
- **Currency and rounding tolerance:** Defaulted to `INR` with a `0.02` rounding tolerance when reconciling `subtotal + tax = total_amount`.

## What I built and how to run it
- **Live App:** https://invoice.nismaystudios.in/
- **Frontend (`client/`):** React, TypeScript, and Vite single-page clerk desk featuring a sticky side-by-side document preview, live payment ledger view, compact verification checklist, editable line-item table, immutable audit trail, and CSV export.
- **Backend (`server/`):** Node.js and Express API with `multer` memory-only uploads (8 MB max), magic-byte MIME validation (`PDF`, `PNG`, `JPG`, `WEBP`), `SHA-256` file hashing, rate limiting, Helmet CSP headers, and `@google/genai` (`gemini-2.5-flash` with automatic retry/fallback to `gemini-2.5-flash-lite`).
- **Sample Test Suite (`test/`):** Contains 4 ready-to-upload supplier invoice PDFs (clean registered supplier bill, prefix-stripped duplicate bill, GST/total math mismatch bill, and missing-PO high-value bill) that reviewers can upload directly to the live app.

### Run Locally
```bash
# 1. Start the backend API
cd server
cp .env.example .env   # Add your GEMINI_API_KEY
npm install
npm run dev

# 2. Start the frontend (in a second terminal)
cd client
npm install
npm run dev
