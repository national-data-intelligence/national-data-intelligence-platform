/**
 * Alert routing page — REAL admin-managed routing CRUD over
 * ops_governance.alert_routing (gateway /api/alerts/routing), plus the live
 * firing/pending alerts from Prometheus (/api/alerts/active). Replaced the old
 * hard-coded mockup table (fake on-call names) — nothing here is fabricated.
 *
 * A routing rule maps an alert SELECTOR (severity + a match_label like
 * `service=gateway` or `kind=dq.test`, matched against an alert's labels) to a
 * delivery CHANNEL + recipient. Edits stamp managed_by='runtime' so the six
 * seeded platform defaults an operator changes survive a cold-boot re-seed.
 */
import React, { useEffect, useMemo, useState } from 'react';
import * as alerts from '../../api/alerts';
import type { RoutingRule, RoutingRuleIn, Severity, ActiveAlert, Metric, Subscription } from '../../api/alerts';

const SEV_PILL: Record<Severity, string> = { critical: 'alert', warning: 'watch', info: 'info' };
const SEVERITIES: Severity[] = ['critical', 'warning', 'info'];
const OP_LABEL: Record<string, string> = { '>=': '≥', '>': '>', '<=': '≤', '<': '<' };

const EMPTY_FORM: RoutingRuleIn = {
  severity: 'warning', match_label: '', channel: '', recipient: '', note: '', enabled: true,
};

/* ── Alert subscriptions — author a metric-driven alert for YOURSELF ─────────
   Parallel to the internal-BI alert modal, over the SAME metric registry
   (GET /gw/alerts/metrics) + subscriptions API. Owner-scoped: it subscribes the
   signed-in admin and emails their own account when the metric crosses. */
function AlertSubscriptions() {
  const [metrics, setMetrics] = useState<Metric[] | null>(null);
  const [subs, setSubs] = useState<Subscription[] | null>(null);
  const [metricKey, setMetricKey] = useState('alarm_probability');
  const [scope, setScope] = useState<Record<string, string>>({});
  const [op, setOp] = useState('>=');
  const [threshold, setThreshold] = useState(0.6);
  const [cadence, setCadence] = useState('realtime');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const metric = useMemo(() => metrics?.find(m => m.key === metricKey) || null, [metrics, metricKey]);

  function applyMetric(m: Metric) {
    setMetricKey(m.key); setOp(m.default_op); setThreshold(m.threshold.default);
    const s: Record<string, string> = {};
    for (const d of m.scope_dims) s[d.key] = 'all';
    setScope(s);
  }
  async function reloadSubs() { try { setSubs(await alerts.listSubscriptions()); } catch (e: any) { setErr(String(e.message || e)); } }
  useEffect(() => {
    alerts.listMetrics().then(j => {
      setMetrics(j.metrics);
      const m = j.metrics.find(x => x.key === 'alarm_probability') || j.metrics[0];
      if (m) applyMetric(m);
    }).catch(e => setErr(String(e.message || e)));
    reloadSubs();
  }, []);

  const isPercent = metric?.threshold.display === 'percent';
  const unit = metric ? (metric.unit === '%' ? '%' : ` ${metric.unit}`) : '';
  const thrDisplay = isPercent ? `${(threshold * 100).toFixed(0)}%` : `${threshold}${unit}`;

  async function create() {
    if (!metric) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await alerts.createSubscription({ metric: metric.key, scope, op, threshold, cadence });
      setMsg('Subscribed — you’ll be emailed when this fires.'); await reloadSubs();
    } catch (e: any) { setErr(String(e.message || e)); }
    finally { setBusy(false); }
  }
  async function toggle(s: Subscription) {
    try { await alerts.setSubscriptionStatus(s.id, s.status === 'active' ? 'paused' : 'active'); await reloadSubs(); }
    catch (e: any) { setErr(String(e.message || e)); }
  }
  async function remove(s: Subscription) {
    if (!confirm(`Remove the "${s.metric_label}" alert?`)) return;
    try { await alerts.deleteSubscription(s.id); await reloadSubs(); }
    catch (e: any) { setErr(String(e.message || e)); }
  }

  const scopeSummary = (s: Subscription) => {
    const vals = Object.values(s.scope || {}).filter(v => v && v !== 'all').map(String);
    return vals.length ? vals.join(' · ') : 'All in scope';
  };
  const condSummary = (s: Subscription) => {
    const o = OP_LABEL[s.op] || s.op || '≥'; const t = Number(s.threshold ?? 0);
    const thr = s.unit === '%' ? `${(t * 100).toFixed(0)}%` : `${t}${s.unit ? ' ' + s.unit : ''}`;
    return `${o} ${thr}`;
  };

  return (
    <div className="card card-elev" style={{ marginBottom: '1.25rem' }}>
      <div className="card-hdr"><h4>Alert subscriptions</h4>
        <span className="meta">author an alert over any metric · emailed to your account</span></div>
      {msg && <p className="muted" style={{ color: 'var(--good, #1a7f37)' }}>{msg}</p>}

      {/* Authoring form */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem', alignItems: 'end', marginBottom: '0.9rem' }}>
        <div className="field-group">
          <label>Metric</label>
          <select className="search-input" value={metricKey} disabled={!metrics}
                  onChange={e => { const m = metrics?.find(x => x.key === e.target.value); if (m) applyMetric(m); }}>
            {(metrics || []).map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        </div>
        {metric?.scope_dims.map(d => (
          <div className="field-group" key={d.key}>
            <label>{d.label}</label>
            {d.free_text ? (
              <input className="search-input" placeholder={`Any ${d.label.toLowerCase()}`}
                     value={scope[d.key] === 'all' ? '' : (scope[d.key] || '')}
                     onChange={e => setScope({ ...scope, [d.key]: e.target.value.trim() || 'all' })} />
            ) : (
              <select className="search-input" value={scope[d.key] || 'all'}
                      onChange={e => setScope({ ...scope, [d.key]: e.target.value })}>
                <option value="all">All {d.label.toLowerCase()}</option>
                {d.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            )}
          </div>
        ))}
        <div className="field-group">
          <label>Condition · {OP_LABEL[op] || op} {thrDisplay}</label>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            <select className="search-input" style={{ width: '4.5rem' }} value={op} onChange={e => setOp(e.target.value)}>
              {(metric?.ops || ['>=', '>', '<=', '<']).map(o => <option key={o} value={o}>{OP_LABEL[o] || o}</option>)}
            </select>
            <input className="search-input" type="number" min={metric?.threshold.min ?? 0}
                   max={metric?.threshold.max ?? undefined}
                   step={isPercent ? (metric?.threshold.step ?? 0.05) : (metric?.threshold.step ?? 1)}
                   value={String(threshold)} onChange={e => setThreshold(Number(e.target.value))} />
          </div>
          {isPercent && <span className="meta">value is a 0–1 fraction (0.2 = 20%)</span>}
        </div>
        <div className="field-group">
          <label>Frequency</label>
          <select className="search-input" value={cadence} onChange={e => setCadence(e.target.value)}>
            <option value="realtime">Real-time</option>
            <option value="daily">Daily digest</option>
            <option value="weekly">Weekly</option>
          </select>
        </div>
        <div className="field-group">
          <label>&nbsp;</label>
          <button className="btn btn-sm btn-primary" onClick={create} disabled={busy || !metric}>
            {busy ? 'Subscribing…' : '+ Subscribe'}
          </button>
        </div>
      </div>
      {metric && <p className="meta" style={{ marginTop: '-0.4rem' }}>{metric.description}</p>}

      {/* My subscriptions */}
      {subs && subs.length > 0 ? (
        <table className="dash">
          <thead><tr><th>Metric</th><th>Scope</th><th>Condition</th><th>Frequency</th><th>Activity</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {subs.map(s => (
              <tr key={s.id} style={s.status === 'active' ? undefined : { opacity: 0.5 }}>
                <td>{s.metric_label || s.metric}</td>
                <td>{scopeSummary(s)}</td>
                <td>{condSummary(s)}</td>
                <td>{s.cadence}</td>
                <td>{s.fire_count ? <span className="pill info">fired {s.fire_count}×</span> : <span className="pill">—</span>}</td>
                <td><span className={`pill ${s.status === 'active' ? 'good' : 'neutral'}`}>{s.status}</span></td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn btn-sm btn-ghost" onClick={() => toggle(s)}>{s.status === 'active' ? 'Pause' : 'Resume'}</button>
                  <button className="btn btn-sm btn-danger" onClick={() => remove(s)}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">{subs ? 'No alert subscriptions yet. Author one above.' : 'Loading…'}</p>
      )}
      {err && <p className="muted" style={{ color: 'var(--alert, #c0392b)' }}>{err}</p>}
    </div>
  );
}

function Alerts() {
  const [rules, setRules] = useState<RoutingRule[] | null>(null);
  const [active, setActive] = useState<ActiveAlert[] | null>(null);
  const [activeErr, setActiveErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<RoutingRule | 'new' | null>(null);
  const [form, setForm] = useState<RoutingRuleIn>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);

  async function reload() {
    try { setRules(await alerts.listRouting()); setErr(null); }
    catch (e: any) { setErr(String(e.message || e)); }
  }
  useEffect(() => { reload(); }, []);
  useEffect(() => {
    alerts.listActive()
      .then(r => { setActive(r.alerts); setActiveErr(r.error); })
      .catch(e => setActiveErr(String(e.message || e)));
  }, []);

  function openNew() { setForm(EMPTY_FORM); setEditing('new'); }
  function openEdit(r: RoutingRule) {
    setForm({ severity: r.severity, match_label: r.match_label, channel: r.channel,
              recipient: r.recipient, note: r.note, enabled: r.enabled });
    setEditing(r);
  }
  function close() { setEditing(null); }

  async function save() {
    if (!form.match_label.trim() || !form.channel.trim() || !form.recipient.trim()) {
      setErr('Selector, channel and recipient are required.'); return;
    }
    setBusy(true);
    try {
      if (editing === 'new') await alerts.createRouting(form);
      else if (editing) await alerts.updateRouting(editing.id, form);
      close(); await reload();
    } catch (e: any) { setErr(String(e.message || e)); }
    finally { setBusy(false); }
  }

  async function toggle(r: RoutingRule) {
    try { await alerts.updateRouting(r.id, { enabled: !r.enabled }); await reload(); }
    catch (e: any) { setErr(String(e.message || e)); }
  }
  async function remove(r: RoutingRule) {
    if (!confirm(`Delete routing rule for ${r.severity} · ${r.match_label}?`)) return;
    try { await alerts.deleteRouting(r.id); await reload(); }
    catch (e: any) { setErr(String(e.message || e)); }
  }

  return (
    <section>
      <p className="page-lede">Author metric alerts · live alerts and where they route · which severity → which channel · on-call recipients</p>
      {err && <div className="card card-elev" style={{ borderColor: 'var(--alert, #c0392b)', marginBottom: '1rem' }}>
        <span className="pill alert">error</span> {err}</div>}

      {/* ── Alert subscriptions (author over any metric) ── */}
      <AlertSubscriptions />

      {/* ── Active alerts (Prometheus) ── */}
      <div className="card card-elev" style={{ marginBottom: '1.25rem' }}>
        <div className="card-hdr"><h4>Active alerts</h4>
          <span className="meta">firing &amp; pending · from Prometheus</span></div>
        {activeErr && <p className="muted">Alert source unavailable: {activeErr}</p>}
        {active && active.length === 0 && !activeErr &&
          <p className="muted">No alerts firing or pending. All clear.</p>}
        {active && active.length > 0 && (
          <table className="dash">
            <thead><tr><th>Alert</th><th>Severity</th><th>Service</th><th>State</th><th>Since</th><th>Summary</th></tr></thead>
            <tbody>
              {active.map((a, i) => (
                <tr key={i}>
                  <td>{a.name}</td>
                  <td><span className={`pill ${SEV_PILL[(a.severity as Severity)] || 'neutral'}`}>{a.severity}</span></td>
                  <td>{a.service || '—'}</td>
                  <td>{a.state || '—'}</td>
                  <td>{a.active_since ? new Date(a.active_since).toLocaleString() : '—'}</td>
                  <td>{a.summary || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!active && !activeErr && <p className="muted">Loading…</p>}
      </div>

      {/* ── Routing rules (CRUD) ── */}
      <div className="card card-elev">
        <div className="card-hdr">
          <h4>Routing rules</h4>
          <button className="btn btn-sm btn-primary" onClick={openNew}>+ Add rule</button>
        </div>
        {!rules && <p className="muted">Loading…</p>}
        {rules && rules.length === 0 && <p className="muted">No routing rules configured.</p>}
        {rules && rules.length > 0 && (
          <table className="dash">
            <thead><tr>
              <th>Severity</th><th>Selector</th><th>Channel</th><th>Recipient</th>
              <th>Note</th><th>Source</th><th>Enabled</th><th></th>
            </tr></thead>
            <tbody>
              {rules.map(r => (
                <tr key={r.id} style={r.enabled ? undefined : { opacity: 0.5 }}>
                  <td><span className={`pill ${SEV_PILL[r.severity]}`}>{r.severity}</span></td>
                  <td><code>{r.match_label}</code></td>
                  <td>{r.channel}</td>
                  <td>{r.recipient}</td>
                  <td>{r.note || '—'}</td>
                  <td><span className={`pill ${r.managed_by === 'seed' ? 'neutral' : 'good'}`}>{r.managed_by}</span></td>
                  <td>
                    <button className="btn btn-sm btn-ghost" onClick={() => toggle(r)}>
                      {r.enabled ? 'on' : 'off'}
                    </button>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="btn btn-sm btn-ghost" onClick={() => openEdit(r)}>Edit</button>
                    <button className="btn btn-sm btn-danger" onClick={() => remove(r)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* ── Editor modal ── */}
      {editing && (
        <div className="modal-bg" onClick={close}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-hdr"><h4>{editing === 'new' ? 'New routing rule' : 'Edit routing rule'}</h4></div>
            <div className="modal-body">
              <div className="field-group">
                <label>Severity</label>
                <select className="search-input" value={form.severity}
                        onChange={e => setForm({ ...form, severity: e.target.value as Severity })}>
                  {SEVERITIES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div className="field-group">
                <label>Selector (match_label)</label>
                <input className="search-input" placeholder="service=gateway · kind=dq.test"
                       value={form.match_label} onChange={e => setForm({ ...form, match_label: e.target.value })} />
              </div>
              <div className="field-group">
                <label>Channel</label>
                <input className="search-input" placeholder="pagerduty:nhdw-oncall · slack:#nhdw-platform · email:…"
                       value={form.channel} onChange={e => setForm({ ...form, channel: e.target.value })} />
              </div>
              <div className="field-group">
                <label>Recipient</label>
                <input className="search-input" placeholder="ops-oncall@moh.gov.et · @platform"
                       value={form.recipient} onChange={e => setForm({ ...form, recipient: e.target.value })} />
              </div>
              <div className="field-group">
                <label>Note</label>
                <input className="search-input" placeholder="What condition this covers"
                       value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} />
              </div>
              <div className="field-group">
                <label><input type="checkbox" checked={form.enabled}
                       onChange={e => setForm({ ...form, enabled: e.target.checked })} /> Enabled</label>
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn btn-ghost" onClick={close} disabled={busy}>Cancel</button>
              <button className="btn btn-primary" onClick={save} disabled={busy}>
                {busy ? 'Saving…' : editing === 'new' ? 'Create rule' : 'Save changes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/* ── widget-module registration (admin catalog runtime) ─────────────────
   1:1 — page admin/alerts has exactly this widget. */
import type { AdminWidget } from '../../runtime/types';
const widget: AdminWidget = {
  id: 'adm-alerts-routing',
  Component: Alerts,
};
export default widget;
