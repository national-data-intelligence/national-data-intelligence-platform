/**
 * Alert-subscription modal — REAL backend (/gw/alerts/subscriptions), now
 * METRIC-DRIVEN. The alertable metrics come from GET /gw/alerts/metrics (the
 * server-side registry: disease outbreak probability, commodity stockout rate,
 * months of supply, …), so this one form authors an alert over ANY metric, not
 * just disease. The scope fields + threshold unit are rendered dynamically from
 * the chosen metric's catalogue entry.
 *
 * Self-subscription: "notify ME when <metric> on <scope> crosses <threshold>".
 * The recipient is the signed-in user's own email (the evaluator resolves it) —
 * NOT arbitrary addresses (free-form recipients are an abuse vector that needs
 * verification; team notification belongs to a Keycloak-group feature). Opened
 * from the topbar bell or a disease widget's Subscribe button (host.openSubscribe
 * pre-fills disease+region on the disease metric). CRUD via authFetch;
 * biApp.loadAlertSubs() refreshes the cache that drives the list + topbar badge.
 *
 * "Let the assistant set this up" hands authoring to the chip (ChatbotPanel),
 * which translates plain language into a rule against the same registry.
 */
import { useEffect, useMemo, useState } from 'react';
import { useBiApp } from '../useBiApp';
import { authFetch } from '../api/useAuth';

type ScopeDim = { key: string; label: string; free_text: boolean; options: { value: string; label: string }[] };
type ThresholdSpec = { kind: string; min: number; max: number | null; step: number; default: number; display: string };
type Metric = {
  key: string; label: string; unit: string; description: string;
  default_op: string; ops: string[]; threshold: ThresholdSpec; scope_dims: ScopeDim[];
};

const OP_LABEL: Record<string, string> = { '>=': '≥', '>': '>', '<=': '≤', '<': '<' };

export default function AlertModal() {
  const { state, app, setAlertModal } = useBiApp();
  const [metrics, setMetrics] = useState<Metric[] | null>(null);
  const [metricKey, setMetricKey] = useState<string>('alarm_probability');
  const [scope, setScope] = useState<Record<string, string>>({});
  const [op, setOp] = useState<string>('>=');
  const [threshold, setThreshold] = useState<number>(0.6);
  const [cadence, setCadence] = useState<string>(app.alertNotify || 'realtime');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>('');

  const metric = useMemo(() => metrics?.find(m => m.key === metricKey) || null, [metrics, metricKey]);

  // Load the registry once; seed the form from the click context (disease
  // widgets pre-fill disease+region on the disease metric).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await authFetch('/gw/alerts/metrics');
        const j = r.ok ? await r.json() : { metrics: [] };
        if (cancelled) return;
        const ms: Metric[] = j.metrics || [];
        setMetrics(ms);
        const m = ms.find(x => x.key === 'alarm_probability') || ms[0];
        if (m) applyMetric(m, { disease: app.alertDisease || 'all', geography: app.alertGeo || 'all' });
      } catch { if (!cancelled) setMetrics([]); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyMetric(m: Metric, seed?: Record<string, string>) {
    setMetricKey(m.key);
    setOp(m.default_op);
    setThreshold(m.threshold.default);
    const s: Record<string, string> = {};
    for (const d of m.scope_dims) s[d.key] = (seed && seed[d.key]) || 'all';
    setScope(s);
  }
  function onMetricChange(key: string) {
    const m = metrics?.find(x => x.key === key); if (m) applyMetric(m);
  }

  const isPercent = metric?.threshold.display === 'percent';
  const unitSuffix = metric ? (metric.unit === '%' ? '%' : ` ${metric.unit}`) : '';
  const thrDisplay = isPercent ? `${(threshold * 100).toFixed(0)}%` : `${threshold}${unitSuffix}`;

  async function subscribe() {
    if (!metric) return;
    setBusy(true); setMsg('');
    try {
      const r = await authFetch('/gw/alerts/subscriptions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ metric: metric.key, scope, op, threshold, cadence }),
      });
      if (!r.ok) { const j = await r.json().catch(() => ({})); setMsg(j.detail || `Could not subscribe (${r.status}).`); }
      else { setMsg('✓ Subscribed. You’ll be emailed when this alert fires.'); await app.loadAlertSubs(); }
    } catch { setMsg('Network error creating the subscription.'); }
    finally { setBusy(false); }
  }
  async function remove(id: string) {
    await authFetch(`/gw/alerts/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    await app.loadAlertSubs();
  }
  async function toggle(id: string, status: string) {
    await authFetch(`/gw/alerts/subscriptions/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: status === 'active' ? 'paused' : 'active' }),
    }).catch(() => {});
    await app.loadAlertSubs();
  }

  // Hand off to the assistant chip: open it with a plain-language starter built
  // from the current form so the user can tweak + send for guided authoring.
  function askAssistant() {
    const parts: string[] = [];
    for (const d of metric?.scope_dims || []) {
      const v = scope[d.key];
      if (v && v !== 'all') {
        const opt = d.options.find(o => o.value === v);
        parts.push(`${d.label.toLowerCase()} ${opt?.label || v}`);
      }
    }
    const where = parts.length ? ` for ${parts.join(' and ')}` : '';
    const prompt = `Set up an alert: notify me when ${metric?.label || 'this metric'}${where} is ${OP_LABEL[op] || op} ${thrDisplay}.`;
    setAlertModal(false);
    window.dispatchEvent(new CustomEvent('nhdw-assistant-open', { detail: { prompt } }));
  }

  const subs: any[] = state.alertSubs || [];
  const scopeSummary = (s: any): string => {
    const sc = s.scope || {};
    const vals = Object.entries(sc)
      .filter(([, v]) => v && v !== 'all')
      .map(([, v]) => String(v));
    return vals.length ? vals.join(' · ') : 'All in scope';
  };
  const thrSummary = (s: any): string => {
    const t = Number(s.threshold ?? 0);
    return (s.unit === '%') ? `${(t * 100).toFixed(0)}%` : `${t}${s.unit ? ' ' + s.unit : ''}`;
  };

  return (
    <div className="modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setAlertModal(false); }}>
      <div className="modal" style={{ maxWidth: '660px' }}>
        <div className="modal-hdr">
          <h2><svg className="ico"><use href="#i-bell" /></svg> Alert subscriptions</h2>
          <p>Get an email when a metric you care about crosses your threshold, sent to your own account.</p>
        </div>
        <div className="modal-body">

          <div className="field-group">
            <label>1 · Metric</label>
            <select value={metricKey} onChange={(e) => onMetricChange(e.target.value)} disabled={!metrics}>
              {(metrics || []).map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
            </select>
            {metric && <div className="text-xs muted" style={{ marginTop: '0.25rem' }}>{metric.description}</div>}
          </div>

          {/* Dynamic scope fields for the selected metric */}
          {metric && metric.scope_dims.length > 0 && (
            <div className={`grid gap-lg ${metric.scope_dims.length > 1 ? 'grid-2' : ''}`}>
              {metric.scope_dims.map((d, i) => (
                <div className="field-group" key={d.key}>
                  <label>{i + 2} · {d.label}</label>
                  {d.free_text ? (
                    <input value={scope[d.key] === 'all' ? '' : (scope[d.key] || '')} placeholder={`Any ${d.label.toLowerCase()}`}
                           onChange={(e) => setScope({ ...scope, [d.key]: e.target.value.trim() || 'all' })} />
                  ) : (
                    <select value={scope[d.key] || 'all'} onChange={(e) => setScope({ ...scope, [d.key]: e.target.value })}>
                      <option value="all">All {d.label.toLowerCase()}</option>
                      {d.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-2 gap-lg">
            <div className="field-group">
              <label>Condition · <strong>{OP_LABEL[op] || op} {thrDisplay}</strong></label>
              <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                <select value={op} onChange={(e) => setOp(e.target.value)} style={{ width: '5.5rem' }}>
                  {(metric?.ops || ['>=', '>', '<=', '<']).map(o => <option key={o} value={o}>{OP_LABEL[o] || o}</option>)}
                </select>
                {isPercent ? (
                  <input type="range" min={metric?.threshold.min ?? 0} max={metric?.threshold.max ?? 1}
                         step={metric?.threshold.step ?? 0.05} value={String(threshold)}
                         onChange={(e) => setThreshold(Number(e.target.value))} style={{ flex: 1 }} />
                ) : (
                  <input type="number" min={metric?.threshold.min ?? 0}
                         max={metric?.threshold.max ?? undefined} step={metric?.threshold.step ?? 1}
                         value={String(threshold)} onChange={(e) => setThreshold(Number(e.target.value))}
                         style={{ flex: 1 }} />
                )}
              </div>
              {isPercent && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: 'var(--ink-4)', marginTop: '0.2rem' }}>
                  <span>{((metric?.threshold.min ?? 0) * 100).toFixed(0)}%</span>
                  <span>{((metric?.threshold.max ?? 1) * 100).toFixed(0)}%</span>
                </div>
              )}
            </div>
            <div className="field-group">
              <label>Frequency</label>
              <div className="seg" style={{ width: '100%' }}>
                {['realtime', 'daily', 'weekly'].map(c => (
                  <button key={c} className={cadence === c ? 'active' : ''} onClick={() => setCadence(c)} style={{ flex: 1 }}>
                    {c === 'realtime' ? 'Real-time' : c === 'daily' ? 'Daily digest' : 'Weekly'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <button className="btn btn-primary" onClick={subscribe} disabled={busy || !metric}>
              <svg className="ico"><use href="#i-plus" /></svg> {busy ? 'Subscribing…' : 'Subscribe'}
            </button>
            <button className="btn btn-ghost" onClick={askAssistant} disabled={!metric} title="Describe the alert in plain language and let the assistant set it up">
              ✨ Let the assistant set this up
            </button>
            <span className="text-xs muted">Notifications go to your account email.</span>
          </div>
          {msg && <p className="text-sm" style={{ marginTop: '0.5rem', color: msg.startsWith('✓') ? 'var(--good)' : 'var(--alert)' }}>{msg}</p>}

          <div style={{ marginTop: '1.4rem' }}>
            <h4 style={{ fontFamily: 'var(--font-serif)', fontSize: '1rem', marginBottom: '0.6rem' }}>
              Active subscriptions
              <span className="text-xs muted" style={{ fontWeight: 'normal' }}>· <span>{subs.length}</span></span>
            </h4>
            {subs.length > 0 ? (
              <div className="sub-list">
                {subs.map((s: any) => (
                  <div key={s.id} className="sub-row" style={{ opacity: s.status === 'paused' ? 0.55 : 1 }}>
                    <span className="sub-meta">
                      <span>{s.metric_label || s.metric}</span>
                      <span className="sep">·</span>
                      <span>{scopeSummary(s)}</span>
                      <span className="sep">·</span>
                      <span>{OP_LABEL[s.op] || s.op || '≥'} <strong>{thrSummary(s)}</strong></span>
                      <span className="sep">·</span>
                      <span>{app.notifyLabelForSub?.(s.cadence)}</span>
                      {s.status === 'paused' && <><span className="sep">·</span><span className="text-xs muted">paused</span></>}
                    </span>
                    <span style={{ display: 'flex', gap: '0.3rem' }}>
                      <button className="btn btn-sm btn-ghost" onClick={() => toggle(s.id, s.status)} title={s.status === 'active' ? 'Pause' : 'Resume'}>
                        {s.status === 'active' ? 'Pause' : 'Resume'}
                      </button>
                      <button className="sub-remove" onClick={() => remove(s.id)} title="Unsubscribe">
                        <svg className="ico ico-sm"><use href="#i-x" /></svg>
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted text-sm">No subscriptions yet. Pick a metric and condition above and click Subscribe.</p>
            )}
          </div>

        </div>
        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={() => setAlertModal(false)}>Close</button>
        </div>
      </div>
    </div>
  );
}
