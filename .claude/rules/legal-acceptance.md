---
paths:
  - "src/app/{terms,privacy,survey}/**"
  - "src/app/api/consent/**"
  - "src/components/legal/**"
  - "src/middleware.ts"
  - "src/lib/{legal,consent}*.ts"
  - "src/lib/apiAuth.ts"
  - "supabase/migrations/**"
  - "src/lib/__tests__/{legal,consent,surveyConsent,userConsents,apiConsentGate,middlewareConsentGate}*"
---
# Text, versions and record of the legal documents
- **One copy of the text.** `legalDocuments.ts` is the only copy of the Terms of Service and the Privacy Policy; `/terms`, `/privacy` and the `/survey` modals render it. `legalVersions.ts` names each document's current version by a name and the sha256 of its canonical text, as constants; nothing hashes at run time (the middleware imports it on the edge).
- **Replacing a version:** change the text in `legalDocuments.ts`, then that item's `name` and `sha256` in `legalVersions.ts`, then append the new version to `RELEASED_VERSIONS` in `legalVersions.test.ts` (never edit or remove a released entry). That test fails while the hash does not match the text. Every user is then asked again on their next visit: only the current version counts (`ENTRY_ACCEPTED_VERSIONS`, `consentState.ts`).
- **The record** (migration `20261215120000_user_consents.sql`; whether it is applied is live state): one row per user, item and text (its sha256). Only the service role inserts, and only through `POST /api/consent`, which builds the rows from the verified token and the server constants and refuses any other version (409). A signed-in user reads only their own rows; anon reads nothing. Rows go with the `users` row (cascade). No row is written for an existing user: they are asked on their next visit. Order: apply the file to the development database, push, check the preview deployment, apply it to the production database, then merge.
