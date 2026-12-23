# RetailPulse AI Security Specification (Phase 0 TDD)

## 1. Core Data Invariants

1. **Zero Self-Assigned Privilege Escalation**: A user cannot create or modify their own `users/{uid}` document to gain `role: 'admin'`, `role: 'distributor'`, or `role: 'retailer'` unless verified against the bootstrap admin email (`houseofnari797@gmail.com` with `email_verified == true`) or an Admin-created `email_role_bindings/{bindingId}` matching `request.auth.token.email`.
2. **Permanent Invoice Retention (Anti-Deletion Rule)**: Distributors and Retailers can NEVER execute `delete` on `/invoices/{invoiceId}`, `/invoice_items/{itemId}`, `/invoice_events/{eventId}`, `/whatsapp_logs/{logId}`, `/payments/{paymentId}`, or `/audit_logs/{logId}`. Only active Admins can delete invoices under retention policy.
3. **Distributor Hide-Only Visibility**: A Distributor hiding an invoice may ONLY mutate `['distributor_visibility', 'hidden_at', 'hidden_by', 'updated_at']` where `distributor_visibility == false`, `hidden_by == request.auth.uid`, and `updated_at == request.time`. They cannot alter `invoice_amount`, `file_hash`, `original_file_path`, `payment_status`, or `distributor_id`.
4. **Strict Tenant Isolation**:
   - Distributors can only read/list invoices where `resource.data.distributor_id == userEntityId()`.
   - Retailers can only read/list invoices where `resource.data.retailer_id == userEntityId()`.
   - Neither Distributors nor Retailers can read `audit_logs` or another tenant's records.
5. **Payment Verification Integrity (Test 18)**: Retailers can submit a payment confirmation record in `/payments/{paymentId}` with `status == 'SUBMITTED'` and `submitted_by == request.auth.uid`, and can transition an UNPAID invoice only to `PENDING_VERIFICATION`. Ordinary Retailers can NEVER set `invoices/{id}.payment_status = 'PAID'` or `payments/{id}.status = 'VERIFIED'`.
6. **Append-Only Audit & Event Logs**: `audit_logs` and `invoice_events` forbid `update` and `delete` for non-admins (and forbid `update`/`delete` entirely for audit logs to preserve forensic integrity).
7. **No Secrets in Firestore**: `system_settings` stores only non-secret configuration (Zoho agent alias, template key, template text, payment instructions, rules) and is readable only by authenticated users (payment instructions) or Admins; API keys live exclusively in server environment secrets.
8. **Manufacturer Zero-PII & Cross-Brand Isolation**: `manufacturer` users can NEVER read or write `invoices`, `invoice_items`, `retailers`, `distributors`, `distributor_retailer_mapping`, `payments`, `credit_adjustments`, `whatsapp_logs`, or `product_aliases`. Manufacturers can only read/query sanitized `analytics_*` aggregates, `manufacturer_reports`, `manufacturer_chat_history`, and `manufacturer_report_jobs` where `manufacturer_id == userEntityId()`.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Vector | Target Path | Malicious Payload / Operation | Expected Result |
|---|---------------|-------------|-------------------------------|-----------------|
| 1 | Self-Promote to Admin | `/users/{uid}` (create) | `{ role: "admin", status: "active", email: "attacker@example.com" }` | `PERMISSION_DENIED` |
| 2 | Role Escalation via Profile Update | `/users/{uid}` (update) | `{ role: "admin" }` | `PERMISSION_DENIED` |
| 3 | Distributor Permanent Invoice Delete | `/invoices/{id}` (delete) | Distributor calls `deleteDoc(doc(db, 'invoices', id))` | `PERMISSION_DENIED` |
| 4 | Distributor Tampering During Hide | `/invoices/{id}` (update) | `{ distributor_visibility: false, invoice_amount: 1 }` | `PERMISSION_DENIED` |
| 5 | Cross-Distributor Invoice Read | `/invoices/{otherId}` (get/list) | Distributor A queries invoices with `distributor_id == "dist-B"` | `PERMISSION_DENIED` |
| 6 | Cross-Retailer Invoice Read | `/invoices/{otherId}` (get/list) | Retailer A reads invoice assigned to `retailer_id == "ret-B"` | `PERMISSION_DENIED` |
| 7 | Retailer Self-Marking Invoice PAID | `/invoices/{id}` (update) | `{ payment_status: "PAID" }` by Retailer | `PERMISSION_DENIED` |
| 8 | Retailer Creating Pre-Verified Payment | `/payments/{id}` (create) | `{ status: "VERIFIED", amount: 15000 }` by Retailer | `PERMISSION_DENIED` |
| 9 | Shadow Field Injection | `/invoices/{id}` (create) | Valid invoice + `{ is_super_verified: true }` | `PERMISSION_DENIED` |
| 10 | Unverified Email Admin Spoof | `/invoices` (list) | `email == "houseofnari797@gmail.com"` with `email_verified: false` | `PERMISSION_DENIED` |
| 11 | Audit Log Tampering / Deletion | `/audit_logs/{id}` (update/delete) | Any user modifies or deletes an audit log entry | `PERMISSION_DENIED` |
| 12 | Oversized ID / Resource Poisoning | `/invoices/<200-char-junk>` (create) | 200-character document ID or 20KB string in `invoice_number` | `PERMISSION_DENIED` |
