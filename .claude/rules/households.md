---
paths:
  - "src/app/api/household/**"
  - "src/app/api/cron/prune-household-invites/**"
  - "src/app/settings/household/**"
  - "src/app/dashboard/HouseholdCard.tsx"
  - "src/lib/household*.ts"
  - "supabase/migrations/*household*.sql"
  - "src/lib/__tests__/{household,sharePrompt,dashboardHousehold,pruneCron}*"
---
# Households and invites
- **Owner succession.** Account deletion does not promote: deleting the owner's account leaves the other person a `member` of a household with no owner until `household_repair_owner` runs, which `GET /api/household` and invite creation call; the dashboard's household card calls that GET on every dashboard visit, so opening the dashboard runs `household_ensure_for_user` and can promote the remaining member. A household emptied by two simultaneous deletions can be left with no active member; that is accepted.
- **Expired invites.** No answer depends on whether an expired invite has been deleted: the view's read, preview and `household_invite_accept` each compare `expires_at` themselves. A cron run that fails or does not happen only keeps expired rows, and so exports them, longer. **Running `20261108120000_…` again after the invites file silently removes the column UPDATE** (its DO block still passes); the invites file's DO block detects it, and applying that file again restores it.
- The invite link carries the token in the URL **fragment** under `household_invite` (not a key auth-js or `/auth/callback` reads). The accept page (`/settings/household/accept`) moves it to memory, removes the fragment, and accepts only on a button press; nothing is written to browser storage. The middleware sends a signed-out visitor to a bare `/login`, so they must open the link again after signing in.
- **`SharePrompt`'s `framed`**: only the dashboard household card sets it to false, because that card already draws a frame, so the prompt draws no border or padding of its own there.
