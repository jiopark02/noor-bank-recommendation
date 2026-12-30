---
paths:
  - "src/app/api/account/**"
  - "src/app/settings/page.tsx"
  - "src/lib/account*.ts"
  - "supabase/migrations/*account_reauth*.sql"
  - "src/lib/__tests__/{account,signOutOthers,householdInvitesExport}*"
---
# Account deletion, export and reauthentication
### Account safeguards
**Reauthentication before account deletion and export** (`src/lib/accountReauth.ts`, wiring in `accountReauthRoute.ts`).
- What it stops: a stolen session or token deleting the account or downloading its data. It does not stop someone who also holds the user's mailbox. What the browser was told about a code decides nothing. Only a keyed hash of a code is stored: an HMAC under a key derived (HKDF) from `SUPABASE_SERVICE_ROLE_KEY` with the label `noor/account-reauth-code/hmac-sha256/v1`, so a copy of the table alone does not give the codes back. Under enforcement every check fails closed, so the migration `20261121130000_account_reauth_codes.sql` must be applied before this code is deployed.
- Whether the auth server keeps the requesting session itself when other devices are signed out (`POST /api/account/sessions/sign-out-others`, `accountSessions.ts`) is checked on a preview deployment, not in tests.
- **Account export** (`src/lib/accountExport.ts`) reads every section in keyset pages of `EXPORT_PAGE_SIZE`; that must not exceed the project's PostgREST Max rows (live state), or sections truncate silently. A table can be read by more than one section (personal goals and `joint_goals_created`; invites sent and invites received), so count reads per table and filter column.
