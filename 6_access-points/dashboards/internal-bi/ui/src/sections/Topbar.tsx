/**
 * Internal-BI topbar. Source: _mockups/02-internal-bi.html L1221-1244.
 *
 * P5: avatar + name driven by /auth/me. Hardcoded "Dr Abebe Bekele"
 * preserved as fallback so pixel-diff against the mockup still passes
 * when /auth/me returns an unseeded mock identity.
 */
import { useBiApp } from '../useBiApp';
import { useAuth } from '../api/useAuth';

const PAGE_TITLES: Record<string, string> = {
  overview: 'Overview Dashboard',
  disease:  'Disease Surveillance',
  resource: 'Resource Management',
  'control-tower': 'Supply Control Tower',
  service:  'Service Performance',
  export:   'Data Export & Query',
  settings: 'Profile & Settings',
};

// Per-page masthead subtitle (from the redesign mockups).
const PAGE_SUBTITLES: Record<string, string> = {
};

function initials(name: string): string {
  return name.trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'DA';
}

/* Friendly names for the role codes that are not country-specific. The scoped
 * ones (a regional-health-bureau director, a programme director) are named by
 * the deployment's own roles, which travel with the appsec layer of a profile —
 * so they are NOT listed here. An unlisted code is humanised from the code
 * itself rather than shown raw, which reads acceptably in any country and
 * invents nothing. */
const ROLE_TITLES: Record<string, string> = {
  'R-DEC':         'Decision Maker',
  'R-CONS-ANA':    'M&E Analyst',
  'R-OPS-ADM':     'System Admin',
  'R-SUPER':       'Super User',
  'R-STEW':        'Data Steward',
};

/** 'R-RHB-LUSAKA' → 'RHB Lusaka'. Good enough to read, and true anywhere. */
function humaniseRole(code: string): string {
  return code.replace(/^R-/, '').split('-')
    .map(part => (part.length <= 4 ? part : part[0] + part.slice(1).toLowerCase()))
    .join(' ');
}

/* ---- Superset "further exploration" deep-link (role-gated external tool) ----
 * Visible ONLY to data analysts (R-CONS-ANA) and super users (R-SUPER). Opens the
 * already-deployed Superset behind the shared moh-staff Keycloak session, so the
 * click auto-logs-in with no second prompt. SUPERSET_PAGE_SLUG maps each BI page to
 * a matching Superset dashboard slug so the link lands on content for the page the
 * user is on; an unmapped page opens Superset home (still logged in). The slug map is
 * populated as the per-page Superset dashboards are published. */
const SUPERSET_ROLES = ['R-SUPER', 'R-CONS-ANA'];
const SUPERSET_PAGE_SLUG: Record<string, string> = {
  // overview / disease / resource / control-tower / service / export
  // filled in as per-page Superset dashboards are published.
};
function supersetHref(pageId: string): string {
  const host = (typeof window !== 'undefined' && window.location.host) || '';
  const base = `https://superset.${host.replace(/^internal-bi\./, '')}`;
  const login = `${base}/login/keycloak`;
  const slug = SUPERSET_PAGE_SLUG[pageId];
  return slug ? `${login}?next=${encodeURIComponent(`/superset/dashboard/${slug}/`)}` : login;
}

export default function Topbar() {
  const { app, state, setNotifPanel, setActive } = useBiApp();
  const { user, logout } = useAuth();
  const title = PAGE_TITLES[state.active] || '';
  const subtitle = PAGE_SUBTITLES[state.active] || '';
  // Neutral fallbacks. These used to be an invented Ethiopian name and an
  // Ethiopian job title, shown to anybody whose account lacked those fields —
  // a demo placeholder that would be plainly wrong in another country, and a
  // fabricated identity in any of them.
  const displayName = user?.full_name || user?.username || 'Signed in';
  const displayRole = (user?.primary_role && ROLE_TITLES[user.primary_role]) ||
                      (user?.primary_role ? humaniseRole(user.primary_role) : '');
  // Role-gated "explore in Superset" affordance (analysts + super users only).
  const supersetRoles = user?.roles ?? (user?.primary_role ? [user.primary_role] : []);
  const showSuperset = supersetRoles.some(r => SUPERSET_ROLES.includes(r));
  return (
    <header className="bi-topbar">
      <div className="tb-title">
        <h2 style={{ fontFamily: 'var(--font-sans)', fontSize: '2rem', fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1.1 }}>{title}</h2>
        {subtitle && (
          <p style={{ margin: '0.2rem 0 0', fontSize: '0.92rem', fontWeight: 500, color: 'var(--ink-3)' }}>{subtitle}</p>
        )}
      </div>
      <div className="tb-actions">
        {showSuperset && (
          <a className="btn btn-sm btn-ghost tb-superset"
             href={supersetHref(state.active)} target="_blank" rel="noreferrer"
             title="Explore this data further in Superset (analyst tooling)"
             style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                 strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 3v18h18" />
              <rect x="7" y="11" width="3" height="6" />
              <rect x="12" y="7" width="3" height="10" />
              <rect x="17" y="13" width="3" height="4" />
            </svg>
            <span>Explore in Superset</span>
          </a>
        )}
        <button className="tb-iconbtn" onClick={() => setNotifPanel(!state.notifPanel)} title="Alert notifications" style={{ position: 'relative' }}>
          <svg className="ico"><use href="#i-bell" /></svg>
          {state.alertNotifUnread > 0 && (
            <span className="tb-badge">{state.alertNotifUnread}</span>
          )}
        </button>
        {/* Settings is a spec-governed page — don't navigate to it when the
            role isn't granted it (the chip still shows who is signed in). */}
        <button className="tb-user" onClick={() => { if (app.pageGranted('settings')) setActive('settings'); }} title={user?.kc_sub ? `kc_sub: ${user.kc_sub} · auth: ${user.auth_mode}` : 'Profile & settings'}>
          <div className="avatar">{initials(displayName)}</div>
          <div className="meta">
            <div className="nm">{displayName}</div>
            <div className="rl">{displayRole}</div>
          </div>
        </button>
        <a href="#" onClick={(e) => { e.preventDefault(); logout(); }}
           className="btn btn-sm btn-ghost" title="Sign out">
          <svg className="ico"><use href="#i-power" /></svg>
        </a>
      </div>
    </header>
  );
}
