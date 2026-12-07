# PRISM architecture (diagram and image test)

This document exists to test that GitHub Docs can show **pictures and diagrams** that live in the repository. Every image below is a file in
`docs/prism/img/`, loaded through PRISM's authenticated image endpoint.

## Overview (PNG)

A raster picture, to test the `.png` path:

![PRISM architecture overview](img/architecture-overview.png)

## The same overview (SVG)

A vector picture, to test the `.svg` path (served sandboxed, so it cannot run scripts):

![PRISM architecture overview, SVG](img/architecture-overview.svg)

## Sequence: reading a document on a branch

![Sequence diagram: GitHub Docs reading a document](img/docs-read-sequence.svg)

1. The browser asks for a document, optionally on a branch (`?ref=dev`).
2. The page checks the session and the `prism_access` permission.
3. The service reads the repository, the tree and the file with **your own GitHub token**.
4. Images are served only when the document actually embeds them.

## Sequence: pull request sync

![Sequence diagram: pull request sync](img/pr-sync-sequence.svg)

GitHub webhooks mark a pull request dirty, a minute worker re-reads it, and an hourly pass backfills and sweeps. **Sync now** in Settings runs
the hourly pass on demand.

## What should NOT render as a picture

A Mermaid block is only text for now (no Mermaid renderer is installed), so it should appear as a highlighted code block:

```mermaid
sequenceDiagram
  participant B as Browser
  participant P as PRISM
  participant G as GitHub
  B->>P: open /prism/docs/{repo}?ref=dev
  P->>G: GET git/trees/dev (user token)
  G-->>P: tree
  P-->>B: file browser + document
```

An image on another website must also stay unloaded (it would reveal the reader to a third party):

![external image](https://example.com/picture.png)

A picture that does not exist in the repository:

![missing](img/does-not-exist.png)

## Plain text diagram

```text
Browser -> PRISM page -> Docs service -> GitHub API
                  \-> Database <- Sync engine <- Webhook inbox <- GitHub App
```

## SQL tables as cards

A `sql` block with `CREATE TABLE` is shown as a table card (type, column, PK / FK / UK). The SQL is behind "Show SQL".

```sql
CREATE TABLE events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id),
  code VARCHAR(6) UNIQUE NOT NULL,
  slug VARCHAR(120) UNIQUE NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT,
  max_plus_ones INT,
  status VARCHAR(20),
  created_at TIMESTAMPTZ
);
```
