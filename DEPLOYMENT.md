# RetailPulse AI — Production Deployment & Operations Guide

## 1. Provisioned Firebase Configuration

- **Firebase Project ID**: `dawrfaege`
- **Cloud Firestore Database ID**: `ai-studio-c6deeda0-a786-4da7-82b8-2453878a21a2`
- **Storage Bucket**: `dawrfaege.firebasestorage.app`
- **Firestore Security Rules**: Deployed (`firestore.rules`, verified via ESLint `@firebase/eslint-plugin-security-rules`)
- **Storage Security Rules**: `storage.rules` (blocks all public reads and distributor deletes)
- **Bootstrap Admin Email**: `houseofnari797@gmail.com`

## 2. Independent Portal URLs

- **Admin Portal**: `/admin/login`
- **Distributor Portal**: `/distributor/login`
- **Retailer Portal**: `/retailer/login`
- **Secure Invoice Link**: `/invoice/:invoiceId` (requires verified login matching Admin, owning Distributor, or assigned Retailer)

## 3. Required Environment Secrets (Server-Side Only)

Configure these secrets in **Settings -> Secrets** (or Google Cloud Secret Manager for Cloud Functions):

```bash
GEMINI_API_KEY="<your-gemini-api-key>"
ZOHO_API_KEY="<your-zoho-cpaas-enczapikey>"
ZOHO_AGENT_ALIAS="52ca8721cdd52c64"
WHATSAPP_FROM_NUMBER="<your-approved-zoho-whatsapp-sender-number>"
WHATSAPP_TEMPLATE_KEY="<your-approved-zoho-whatsapp-template-key>"
INVOICE_SIGNING_SECRET="<random-32-byte-hex-secret>"
```

## 4. Firebase Hosting, Storage & Cloud Functions Deployment Commands

When deploying the Firebase Functions and Hosting bundle to a Blaze-enabled Firebase project:

```bash
# 1. Authenticate & select project
firebase login
firebase use dawrfaege

# 2. Configure Google Cloud Secret Manager parameters for Cloud Functions
firebase functions:secrets:set GEMINI_API_KEY
firebase functions:secrets:set ZOHO_API_KEY

# 3. Install & build frontend + Cloud Functions
npm install
npm run build
npm --prefix functions install
npm --prefix functions run build

# 4. Deploy Firestore rules, indexes, Storage rules, Cloud Functions, and Hosting
firebase deploy --only firestore:rules,firestore:indexes,storage,functions,hosting
```

## 5. Admin & Multi-Role Account Creation Procedure

1. **Bootstrap Admin**: Sign in at `/admin/login` using Google Sign-In with `houseofnari797@gmail.com`. Your Admin profile (`users/{uid}`) is automatically verified and provisioned under `firestore.rules`.
2. **Email/Password Sign-In (Optional)**: Google Sign-In is enabled out of the box. To also allow Email/Password login, open **Firebase Console -> Authentication -> Sign-in method -> Email/Password -> Enable**.
3. **Create Distributors & Retailers**: Inside the Admin Portal -> **Distributors** and **Retailers** tabs, add each distributor/retailer with their verified email address. RetailPulse AI automatically creates an `email_role_bindings/{entityId}` record. When that distributor or retailer signs in at `/distributor/login` or `/retailer/login` with that email, their role and tenant isolation are cryptographically enforced by `firestore.rules`.

## 6. Acceptance Test Verification Checklist

1. **Tests 1–3**: Log in independently at `/admin/login`, `/distributor/login`, and `/retailer/login`.
2. **Tests 4–7**: Upload a GST PDF, image, or Tally XML bill in Distributor Portal -> verify permanent vault upload, SHA-256 hash, Gemini AI extraction, GST validation, and retailer matching.
3. **Tests 8–10**: Confirm Zoho CPaaS WhatsApp dispatch logs (`QUEUED` with `message_id`/`request_id`, or `FAILED` with retry when secrets are pending) and download the original unmodified bill from Retailer Portal.
4. **Tests 11–14**: Hide an invoice in Distributor Portal -> verify it disappears from Distributor Dashboard while remaining accessible and downloadable in Admin Portal and Retailer Portal, with an immutable entry in `audit_logs`.
5. **Tests 15–18**: Re-upload an identical PDF to trigger duplicate/fraud alerts; retry failed WhatsApp logs in Admin Portal; verify cross-tenant isolation and that retailers can only submit `PENDING_VERIFICATION` payment confirmations and cannot self-mark `PAID`.
