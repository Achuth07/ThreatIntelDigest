// Alert settings (WHA-82), shared by the engine, the settings API and the client.

/**
 * Whether the "Watchlist Alerts" switch works for everyone. False while alerts are tested by the
 * admin: other people see it marked as coming soon, and nothing is sent to them, including to
 * those who turned the switch on before it did anything. Changing this to true starts sending.
 */
export const ALERTS_OPEN: boolean = false;

/** Kinds of CVE change a user can be alerted to, from cve_change_events.change_types. */
export const ALERT_CHANGE_TYPES = {
  new_cve: 'New CVE',
  products: 'Affected products changed',
  cvss: 'CVSS score changed',
  kev_added: 'Added to CISA KEV',
  epss_jump: 'EPSS score jumped',
  ssvc: 'CISA assessment (SSVC) changed',
  description: 'Description changed',
  weaknesses: 'Weakness (CWE) changed',
  references: 'References changed',
  kev_updated: 'KEV entry changed',
  rejected: 'CVE rejected',
} as const;
export type AlertChangeType = keyof typeof ALERT_CHANGE_TYPES;

export interface AlertSettings {
  minCvss: number | null;
  /** 0 to 1, as EPSS publishes it. */
  minEpss: number | null;
  kevOnly: boolean;
  changeTypes: AlertChangeType[];
}

/**
 * Descriptions and references change constantly, so they are off. "products" is on because NVD adds
 * affected products days after publishing, and that is when a product follow first matches.
 */
export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  minCvss: null, minEpss: null, kevOnly: false, changeTypes: ['new_cve', 'products', 'cvss', 'kev_added', 'epss_jump'],
};

export type AlertSettingsCheck = { ok: true; settings: AlertSettings } | { ok: false; field: string; message: string };

export function checkAlertSettings(input: any): AlertSettingsCheck {
  const bad = (field: string, message: string): AlertSettingsCheck => ({ ok: false, field, message });
  if (!input || typeof input !== 'object') return bad('body', 'Send the alert settings as JSON.');
  const { minCvss = null, minEpss = null, kevOnly = false, changeTypes } = input;
  const within = (value: unknown, max: number) => value === null || (typeof value === 'number' && value >= 0 && value <= max);
  if (!within(minCvss, 10)) return bad('minCvss', 'minCvss must be a number from 0 to 10, or null.');
  if (!within(minEpss, 1)) return bad('minEpss', 'minEpss must be a number from 0 to 1, or null.');
  if (typeof kevOnly !== 'boolean') return bad('kevOnly', 'kevOnly must be true or false.');
  if (!Array.isArray(changeTypes) || !changeTypes.length || !changeTypes.every(t => typeof t === 'string' && Object.hasOwn(ALERT_CHANGE_TYPES, t))) {
    return bad('changeTypes', 'Choose at least one kind of change.');
  }
  return { ok: true, settings: { minCvss, minEpss, kevOnly, changeTypes: [...new Set(changeTypes)] as AlertChangeType[] } };
}
