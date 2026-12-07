// The shape of the TCMS settings page data. Types only, so the (client) settings form can import it without touching the integration.

export type TcmsSettingsView = {
  baseUrl: string;
  timeoutMs: number;
  tokenSaved: boolean;
  /** Last four characters of the saved token, so an admin can tell which one is in use. Empty when none is saved. */
  tokenHint: string;
  encryptionConfigured: boolean;
  /** Whether the saved values (with the environment as fallback) make a usable connection. Values are never named here. */
  state: "disabled" | "invalid" | "ready";
  problems: string[];
  range: { minMs: number; maxMs: number; defaultMs: number };
};
