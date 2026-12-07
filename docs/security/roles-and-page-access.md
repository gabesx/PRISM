# Roles and page access

Administrators manage roles and which pages each can open in **Settings > Security & Access > Roles & Access** (`/settings/roles`, `manage_users`).

## Model
- **Built-in roles** `admin`, `manager`, `supervisor`, `user` behave exactly as before. Their page access starts fully open (no stored rows) and is still limited by their capabilities. Admin cannot be restricted, renamed or deleted.
- **Custom roles** (seeded: **Leads**, **Guest**) are based on `manager`, `supervisor` or `user` (never `admin`). They inherit that base role's **capabilities and data visibility unchanged**: the session carries a custom role as its base role (`lib/roles/session.ts`), so every existing check treats them like it.
- **Page access** is explicit per role (`role_page_access`). No row means *allowed* for a built-in role and *denied* for a custom role, so pages added later start closed for custom roles. Team Performance is open by default for every role (custom included) but can be unticked like any page; an Admin is never restricted. General, Branding and Authentication are administrator pages and not grantable.
- **Effective access = the base role's own capabilities AND the role's page access.** A role can never open a page its base role cannot; the matrix greys such boxes.
- Seeds: **Leads** = every page a manager can open (a Leads user sees exactly a manager's menu); **Guest** = based on `user`, Team Performance (open by default) and the Activity log. A Guest-style account (base `user`) still needs the existing "performance dashboard access" grant on the account to open anything.

## What it does and does not protect
- It decides which **pages** open: the menu entry, and the page itself (the proxy forwards the real path, the authenticated layout refuses to render a denied page on a direct load or refresh, and a client gate covers in-app navigation).
- It is **not a data boundary**. What a person may see or change is decided, as before, by capability checks and the visibility scope on every page and API route. A role denied a page can still call that page's API if their capabilities allow it.
- If the roles cannot be read, a built-in role is left unrestricted (as before) and a custom role is denied every page.

## CRUD
Create (name, base, optionally copy another role's pages), rename and re-base a custom role, edit page access of any non-admin role, delete a custom role with no accounts. A role held by any account (including deactivated ones) cannot be deleted (also enforced by a foreign key). Every change is audited (`role.created|updated|deleted`, category `auth`, before and after).

## Rollback
The change is additive: `roles` and `role_page_access` tables, a foreign key `users.role -> roles.key`, and no change to existing role values. Reverting the application leaves built-in roles working; accounts on a custom role would need moving to a built-in role first.

## Delegated administration (ticking the Settings pages)

Every box is tickable for every role except Admin. Five Settings pages are **capability pages**: ticking one does not just show a menu item, it grants the matching permission, and only an explicit tick does (a built-in role with no row stays closed, unlike ordinary pages).

| Page | Grants | Reaches |
| --- | --- | --- |
| User Management | `manage_users` | accounts, role assignment, visibility scope, Google disconnect, roster, person leave, Jira teams |
| Roles & Access | `manage_roles` | create, edit, delete custom roles; tick pages for built-in and custom roles |
| General, Branding & Appearance, Authentication & SSO | `manage_settings` (shared) | all of the three, plus the other `manage_settings` routes (integration tests, workload configuration, digests, risk and alert configuration, SCM sync) |

Grants are computed per request from the role's rows and merged into the session user; nothing is written to the account.

### Guardrails (src/lib/roles/delegation.ts, store.ts)

A non-admin cannot: change, deactivate, reset, disconnect or re-scope an account that is Admin or holds any of the three capabilities; assign Admin or a role that confers one; assign a role with a higher base level than their own (user < supervisor < manager); change their own role, delete their own role, or edit their own visibility scope; tick a page for a role unless they hold that page themselves (closing a page is always allowed); copy a role with pages they could not tick.

### Residual risks (accepted)

- `manage_settings` is broad and shared: delegating General also delegates Authentication & SSO (sign-in methods, Google client secret) and Branding.
- A user manager can widen the visibility scope of ordinary accounts, which widens what those accounts see.
- Delegates can create ordinary custom roles and give them any page the delegate holds.
- Anything selecting people by the literal role `manager` (digests) does not include custom roles based on manager.
