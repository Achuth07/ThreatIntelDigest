import { ALERT_CHANGE_TYPES } from './alerts.js';

// When-if-then automations (WHA-95), shared by the engine, the API and the editor. An automation is
// one JSON document: WHEN something happens to a CVE that affects the project, IF it meets the
// conditions, THEN do the actions. Stored in `automations.definition` (migrations/031_automations.sql).

/**
 * What can start an automation. Most are kinds of CVE change from cve_change_events, which does
 * not record the old and new value: "CVSS changed" cannot say up or down, so use a CVSS condition
 * to act on high scores. news_coverage and kev_due_soon come from other tables.
 */
export const TRIGGERS = {
  new_cve: 'A new CVE is published',
  kev_added: ALERT_CHANGE_TYPES.kev_added,
  cvss: ALERT_CHANGE_TYPES.cvss,
  epss_jump: ALERT_CHANGE_TYPES.epss_jump,
  products: 'Affected products change (a new vendor or product)',
  description: ALERT_CHANGE_TYPES.description,
  weaknesses: 'The weakness (CWE) changes',
  references: 'A reference is added or changed',
  kev_updated: 'A KEV entry changes (for example, ransomware use is reported)',
  news_coverage: 'News covers a CVE',
  kev_due_soon: 'A CISA KEV due date is approaching',
} as const;
export type TriggerType = keyof typeof TRIGGERS;
export const TRIGGER_TYPES = Object.keys(TRIGGERS) as TriggerType[];

export interface Trigger {
  type: TriggerType;
  /** kev_due_soon only: act when the due date is this many days away or fewer. */
  days?: number;
}

/** What a condition can test. Tracker status, assignee and tags come with the tracker (WHA-88). */
export const CONDITION_FIELDS = {
  cvss: { label: 'CVSS score', kind: 'number', min: 0, max: 10 },
  epss: { label: 'EPSS score', kind: 'number', min: 0, max: 1 },
  age_days: { label: 'Days since publication', kind: 'number', min: 0, max: 36500 },
  kev: { label: 'In CISA KEV', kind: 'boolean' },
  ransomware: { label: 'Used in ransomware', kind: 'boolean' },
  vendor: { label: 'Vendor', kind: 'list' },
  product: { label: 'Product', kind: 'list' },
} as const;
export type ConditionField = keyof typeof CONDITION_FIELDS;

export type Condition =
  | { field: 'cvss' | 'epss' | 'age_days'; op: 'gte' | 'lte'; value: number }
  | { field: 'kev' | 'ransomware'; op: 'is'; value: boolean }
  | { field: 'vendor'; op: 'in'; value: string[] }
  | { field: 'product'; op: 'in'; value: number[] };

/** Where the notification goes: a channel of the project. */
export interface NotifyAction { type: 'notify'; channelId: string }
export type Action = NotifyAction;

export interface AutomationDefinition {
  version: 1;
  trigger: Trigger;
  /** Groups of conditions: a CVE passes when every condition of at least one group is true. No groups: always. */
  conditions: Condition[][];
  actions: Action[];
}

export const AUTOMATION_NAME_MAX = 80;
export const MAX_CONDITIONS_PER_GROUP = 8;
export const MAX_ACTIONS = 3;
export const MAX_DUE_DAYS = 30;
/** Executions kept, in days. */
export const EXECUTION_RETENTION_DAYS = 90;
/** The dry-run looks back this far. */
export const PREVIEW_DAYS = 7;

export interface Automation {
  id: string;
  name: string;
  enabled: boolean;
  definition: AutomationDefinition;
  createdAt: string;
  updatedAt: string;
  lastTriggeredAt: string | null;
  /** Times it has acted in the retained history. */
  executions: number;
}

export interface ExecutionResult { action: string; status: 'queued' | 'skipped' | 'failed'; detail: string }
export interface Execution {
  id: string;
  automationId: string;
  automationName: string;
  trigger: TriggerType;
  cveId: string | null;
  title: string;
  at: string;
  results: ExecutionResult[];
}

/** One CVE the dry-run says would have matched. */
export interface PreviewMatch { cveId: string; title: string; trigger: TriggerType; at: string; cvss: number | null; kev: boolean }
export interface Preview { total: number; matches: PreviewMatch[]; since: string }

export type DefinitionCheck =
  | { ok: true; name?: string; enabled?: boolean; definition?: AutomationDefinition }
  | { ok: false; field: string; message: string };

const bad = (field: string, message: string): DefinitionCheck => ({ ok: false, field, message });
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Checks the whole definition and returns a clean copy. Channel ids are checked against the project by the caller. */
export function checkDefinition(input: any, maxGroups: number): { ok: true; definition: AutomationDefinition } | { ok: false; field: string; message: string } {
  const fail = (field: string, message: string) => ({ ok: false as const, field, message });
  if (!input || typeof input !== 'object') return fail('definition', 'Send the automation as JSON.');
  if (input.version !== 1) return fail('version', 'This version of the automation format is not supported.');

  const type = input.trigger?.type;
  if (typeof type !== 'string' || !Object.hasOwn(TRIGGERS, type)) return fail('trigger', 'Choose what starts the automation.');
  const trigger: Trigger = { type: type as TriggerType };
  if (type === 'kev_due_soon') {
    const days = input.trigger.days;
    if (!Number.isInteger(days) || days < 0 || days > MAX_DUE_DAYS) return fail('trigger', `Choose how many days before the due date, from 0 to ${MAX_DUE_DAYS}.`);
    trigger.days = days;
  }

  const groups = input.conditions ?? [];
  if (!Array.isArray(groups) || !groups.every(Array.isArray)) return fail('conditions', 'Conditions are groups of conditions.');
  if (groups.length > maxGroups) return fail('conditions', `You can have up to ${maxGroups} groups of conditions.`);
  const conditions: Condition[][] = [];
  for (const group of groups as any[][]) {
    if (!group.length) return fail('conditions', 'A group of conditions cannot be empty. Remove it, or add a condition.');
    if (group.length > MAX_CONDITIONS_PER_GROUP) return fail('conditions', `A group can have up to ${MAX_CONDITIONS_PER_GROUP} conditions.`);
    const clean: Condition[] = [];
    for (const c of group) {
      const field = c?.field as ConditionField;
      const spec = typeof field === 'string' && Object.hasOwn(CONDITION_FIELDS, field) ? CONDITION_FIELDS[field] : null;
      if (!spec) return fail('conditions', 'One condition tests something unknown.');
      if (spec.kind === 'number') {
        if (c.op !== 'gte' && c.op !== 'lte') return fail('conditions', `${spec.label} is tested with "at least" or "at most".`);
        if (!isNumber(c.value) || c.value < spec.min || c.value > spec.max) return fail('conditions', `${spec.label} must be a number from ${spec.min} to ${spec.max}.`);
        clean.push({ field: field as 'cvss', op: c.op, value: c.value });
      } else if (spec.kind === 'boolean') {
        if (c.op !== 'is' || typeof c.value !== 'boolean') return fail('conditions', `${spec.label} is either yes or no.`);
        clean.push({ field: field as 'kev', op: 'is', value: c.value });
      } else {
        const list = c.value;
        const fine = field === 'vendor' ? (v: unknown) => typeof v === 'string' && /^[a-z0-9._-]{1,100}$/.test(v) : (v: unknown) => Number.isInteger(v) && (v as number) > 0;
        if (c.op !== 'in' || !Array.isArray(list) || !list.length || list.length > 50 || !list.every(fine)) return fail('conditions', `Choose at least one ${spec.label.toLowerCase()}.`);
        clean.push({ field, op: 'in', value: [...new Set(list)] } as Condition);
      }
    }
    conditions.push(clean);
  }

  const list = input.actions;
  if (!Array.isArray(list) || !list.length) return fail('actions', 'Choose at least one action.');
  if (list.length > MAX_ACTIONS) return fail('actions', `An automation can have up to ${MAX_ACTIONS} actions.`);
  const actions: Action[] = [];
  for (const a of list) {
    if (a?.type !== 'notify' || typeof a.channelId !== 'string' || !/^[0-9a-f-]{36}$/i.test(a.channelId)) return fail('actions', 'Choose a channel to notify.');
    if (!actions.some(x => x.channelId === a.channelId)) actions.push({ type: 'notify', channelId: a.channelId.toLowerCase() });
  }
  return { ok: true, definition: { version: 1, trigger, conditions, actions } };
}

export function checkAutomationInput(input: any, create: boolean, maxGroups: number): DefinitionCheck {
  if (!input || typeof input !== 'object') return bad('body', 'Send the automation as JSON.');
  const out: { name?: string; enabled?: boolean; definition?: AutomationDefinition } = {};
  if (input.name !== undefined || create) {
    if (typeof input.name !== 'string' || !input.name.trim()) return bad('name', 'Give the automation a name.');
    const name = input.name.trim().replace(/\s+/g, ' ');
    if (name.length > AUTOMATION_NAME_MAX) return bad('name', `Names can be up to ${AUTOMATION_NAME_MAX} characters.`);
    out.name = name;
  }
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') return bad('enabled', 'enabled must be true or false.');
    out.enabled = input.enabled;
  }
  if (input.definition !== undefined || create) {
    const checked = checkDefinition(input.definition, maxGroups);
    if (!checked.ok) return checked;
    out.definition = checked.definition;
  }
  return { ok: true, ...out };
}

/** A sentence for the list: "When a CVE is added to CISA KEV, if CVSS is at least 7, notify Slack". */
export function describeCondition(c: Condition, names: { vendor?: (slug: string) => string; product?: (id: number) => string } = {}): string {
  if (c.field === 'kev' || c.field === 'ransomware') return `${CONDITION_FIELDS[c.field].label}: ${c.value ? 'yes' : 'no'}`;
  if (c.field === 'vendor') return `Vendor is ${c.value.map(v => names.vendor?.(v) ?? v).join(' or ')}`;
  if (c.field === 'product') return `Product is ${c.value.map(v => names.product?.(v) ?? String(v)).join(' or ')}`;
  return `${CONDITION_FIELDS[c.field].label} is at ${c.op === 'gte' ? 'least' : 'most'} ${c.value}`;
}
