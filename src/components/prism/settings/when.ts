/** A stored time in the reader's own format and time zone. */
export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");
