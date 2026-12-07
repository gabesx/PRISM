# Sign in

Sign in lets a user reach the Performance Dashboard with email and password, keeps anonymous visitors on `/login`, and sends accounts that still must change their password to My account.

## Sub-features

- `login-form` shows Email, Password, and Sign in on `/login`.
- `login-success` accepts a valid seeded (or `VERIFY_*`) account and sets a `session` cookie.
- `login-reject` keeps the user on `/login` for a wrong password (no account enumeration).
- `anon-redirect` sends unauthenticated `/performance` to `/login`.
- `mcp-landing` sends `must_change_password` sessions to `/settings/account`.

## How to get to it (user POV)

- Open `http://127.0.0.1:$VERIFY_PORT/login`.
- Open any authenticated URL while signed out; the app redirects to `/login?next=…`.
- Submit Email and Password, then **Sign in**.

## Driving it with verify-performance

Preconditions:

- `verify-performance doctor` reports the verify URL and pid.
- No cookie jar yet, or a previous jar was removed.

- **See the form.** Open `/login`. Run `curl -sS "$BASE/login"` (doctor already saved `artifacts/.doctor-login.html`). The heading is `Performance Dashboard`. Fields `#email` (label Email) and `#password` (label Password) exist. The submit button reads `Sign in`.
- **Reject bad password.** POST wrong credentials. Run `curl -sS -o artifacts/sign-in/bad.json -w "%{http_code}" -H "Content-Type: application/json" -X POST "$BASE/api/auth/login" -d '{"email":"admin@example.id","password":"not-the-password"}'`. HTTP `401` and body message `Invalid email or password.`
- **Sign in.** Submit the real account. Run `verify-performance login`. HTTP `200`, `"success":true`, cookie jar created.
- **Anonymous gate.** Without cookies, open Team Performance. Doctor already asserted `GET /performance` redirects to login.
- **Land.** With the cookie, `verify-performance get /performance artifacts/sign-in/after-login.html`. If `must_change_password` is false, HTML contains `Engineering throughput` and `h1` Performance. If true, `verify-performance get /settings/account artifacts/sign-in/mcp.html` contains `My account` and the signed-in email.
- **Proof.** Keep `artifacts/.login.json`, the after-login HTML, and `artifacts/.doctor-login.html`. They show the form, the login result, and the landing page.

## Gotchas

- Login is rate-limited (5 failures per email / 20 per IP per 15 minutes). Do not spray wrong passwords.
- Seeded `password123` is wrong once the user changed it in Settings → My account. Use `VERIFY_PASSWORD`.
- `mustChangePassword` is set on first seed create only; existing rows keep their flag. Check the login JSON, do not assume.
- The login form POSTs `/api/auth/login` — that is the user path, not a test double.
- Do not submit **Sign out** during a run that still needs the cookie.
