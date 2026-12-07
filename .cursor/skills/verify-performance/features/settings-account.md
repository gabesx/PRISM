# My account

My account shows who is signed in and offers a password change form. Verification opens the page and reads identity. It does not submit a new password.

## Sub-features

- `account-open` opens `/settings/account` for any signed-in role.
- `account-identity` shows name, email, and role.
- `account-form` shows the change-password fields (do not submit).

## How to get to it (user POV)

- Open **Settings** → **My account**.
- Forced password-change sessions are redirected here from every other app page.

## Driving it with verify-performance

Preconditions:

- Doctor and login succeeded (mcp true or false).

- **Open.** Run `verify-performance get /settings/account artifacts/settings-account/page.html`. HTTP 200.
- **Identity.** HTML contains `My account` and the login email (`admin@example.id` unless `VERIFY_EMAIL` was set).
- **Proof.** Keep the HTML. Do not POST `/api/auth/change-password`.

## Gotchas

- Submitting a password change mutates the shared database and invalidates sessions. Out of scope.
- Supervisors still have My account; they do not have General.
