# Reading samples

Open the files in `samples/` from **All files**: `config.json` (folded tree), `people.csv` (table), `config.yaml`, `schema.sql` (table cards), `sync.svg` (click to enlarge).

> [!NOTE]
> Callouts show with a coloured bar and a label.

> [!TIP]
> Use **All files** to open JSON, YAML, CSV, SQL, pictures and PDFs.

> [!IMPORTANT]
> Everything is read-only.

> [!WARNING]
> Large files are cut off at a safe size.

> [!CAUTION]
> Private repositories are only readable with your own GitHub account.

<details>
<summary>Collapsible section</summary>

Hidden until opened, with **Markdown** inside:

```sql
CREATE TABLE demo (id INT PRIMARY KEY, name TEXT);
```

</details>

Click the picture to enlarge it:

![Sync sequence](samples/sync.svg)

## Math, footnotes and links

Inline math uses double dollars: $$E = mc^2$$. Display math:

$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$

```math
a^2 + b^2 = c^2
```

A single dollar is left alone, so prices like $5 and $10 stay text.

Footnotes work too.[^1]

[^1]: Like this one, with a link back to the sentence.

Autolinks: see #8 and #9, thanks @octocat, fixed in 21794f2 (not a link: 1234567, deadbeef, `#8` in code).

## Table relationships

The `.sql` sample draws a diagram of how its tables reference each other:

```sql
CREATE TABLE users (id UUID PRIMARY KEY, email VARCHAR(255) UNIQUE NOT NULL);
CREATE TABLE events (id UUID PRIMARY KEY, owner_user_id UUID NOT NULL REFERENCES users(id), title TEXT);
CREATE TABLE rsvps (id UUID PRIMARY KEY, event_id UUID REFERENCES events(id), user_id UUID REFERENCES users(id));
```
