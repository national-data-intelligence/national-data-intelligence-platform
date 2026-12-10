/**
 * Alert surface client → /gw/alerts/* (gateway /api/alerts/*).
 *
 * `active`  — live firing/pending alerts from Prometheus (read-only).
 * `routing` — admin-managed routing rules (full CRUD) backed by
 *             ops_governance.alert_routing. A rule maps an alert selector
 *             (severity + match_label) to a delivery channel + recipient.
 *
 * The admin /gw/{path} proxy auto-prepends /api/, so paths here omit it.
 */
import { authFetch } from './useAuth';

const GW = '/gw/alerts';

async function _json<T>(input: RequestInfo, init?: RequestInit): Promise<T> {
  const r = await authFetch(input, init);
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    throw new Error(`${r.status} ${r.statusText}: ${body}`);
  }
  return r.json();
}

export type Severity = 'critical' | 'warning' | 'info';

export type RoutingRule = {
  id: string;
  severity: Severity;
  match_label: string;
  channel: string;
  recipient: string;
  note: string;
  enabled: boolean;
  managed_by: 'seed' | 'runtime';
  updated_at: string | null;
};

export type RoutingRuleIn = {
  severity: Severity;
  match_label: string;
  channel: string;
  recipient: string;
  note?: string;
  enabled?: boolean;
};

export type ActiveAlert = {
  name: string;
  severity: string;
  service: string;
  state: string | null;
  active_since: string | null;
  summary: string;
};

export function listActive(): Promise<{ alerts: ActiveAlert[]; raw_count: number; source: string; error: string | null }> {
  return _json(`${GW}/active`);
}

export function listRouting(): Promise<RoutingRule[]> {
  return _json(`${GW}/routing`);
}

export function createRouting(body: RoutingRuleIn): Promise<RoutingRule> {
  return _json(`${GW}/routing`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function updateRouting(id: string, body: Partial<RoutingRuleIn>): Promise<RoutingRule> {
  return _json(`${GW}/routing/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function deleteRouting(id: string): Promise<{ id: string; deleted: boolean }> {
  return _json(`${GW}/routing/${id}`, { method: 'DELETE' });
}

// ── Alert subscriptions + the metric registry ──────────────────────────────
// A subscription is the admin's own self-subscription ("notify ME when <metric>
// on <scope> crosses <threshold>"), authored over any metric in the server-side
// registry. Same /api/alerts/* surface the internal-BI dashboard uses; the
// client is COPIED here (not shared) per the dashboards repetition rule.

export type ScopeDim = { key: string; label: string; free_text: boolean; options: { value: string; label: string }[] };
export type ThresholdSpec = { kind: string; min: number; max: number | null; step: number; default: number; display: string };
export type Metric = {
  key: string; label: string; unit: string; description: string; mart: string;
  value_column: string; default_op: string; ops: string[];
  threshold: ThresholdSpec; scope_dims: ScopeDim[];
};

export type Subscription = {
  id: string; metric: string; metric_label: string; unit: string;
  scope: Record<string, string>; op: string; threshold: number | null;
  cadence: string; channels: string[]; status: string;
  created_at: string | null; last_fired_at: string | null; fire_count: number;
  disease: string; geography: string;
};

export type SubscriptionIn = {
  metric: string; scope: Record<string, string>; op?: string;
  threshold: number; cadence?: string;
};

export function listMetrics(): Promise<{ metrics: Metric[] }> {
  return _json(`${GW}/metrics`);
}

export function listSubscriptions(): Promise<Subscription[]> {
  return _json(`${GW}/subscriptions`);
}

export function createSubscription(body: SubscriptionIn): Promise<Subscription> {
  return _json(`${GW}/subscriptions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function setSubscriptionStatus(id: string, status: 'active' | 'paused'): Promise<{ id: string; status: string }> {
  return _json(`${GW}/subscriptions/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });
}

export function deleteSubscription(id: string): Promise<{ id: string; deleted: boolean }> {
  return _json(`${GW}/subscriptions/${id}`, { method: 'DELETE' });
}
