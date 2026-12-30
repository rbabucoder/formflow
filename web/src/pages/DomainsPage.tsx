import { useEffect, useState, type FormEvent } from 'react';
import { adminDomainApi, errorMessage, verificationChecks } from '../api';
import { CopyButton } from '../components/CopyButton';
import { METHOD_LABELS, type CheckResult, type Domain, type DomainStatus, type VerifyMethod } from '../types';

const STATUS: Record<DomainStatus, { label: string; cls: string }> = {
  verified: { label: 'Verified', cls: 'badge-green' },
  at_risk: { label: 'At risk', cls: 'badge-amber' },
  revoked: { label: 'Revoked', cls: 'badge-red' },
  pending: { label: 'Pending', cls: 'badge-gray' },
};

// Same rules as the server, for instant feedback while typing.
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
function previewHostname(input: string): { host: string | null; error?: string } {
  const raw = input.trim().toLowerCase();
  if (!raw) return { host: null };
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(raw) ? raw : `http://${raw}`).hostname.replace(/\.$/, '');
    if (host === 'localhost' || /^[\d.]+$/.test(host) || host.includes(':')) return { host: null, error: 'Use a public domain name, not localhost or an IP address' };
    if (!HOST_RE.test(host)) return { host: null, error: 'That does not look like a valid domain' };
    return { host };
  } catch {
    return { host: null, error: 'That does not look like a valid domain' };
  }
}

function timeAgo(iso: string | null): string {
  if (!iso) return 'never';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `${hours} h ago` : new Date(iso).toLocaleDateString();
}

function Instructions({ domain }: { domain: Domain }) {
  const [tab, setTab] = useState<VerifyMethod>('dns');
  const ins = domain.instructions;
  return (
    <div className="verify-box">
      <div className="tabs" role="tablist">
        {(Object.keys(METHOD_LABELS) as VerifyMethod[]).map((m) => (
          <button key={m} type="button" role="tab" aria-selected={tab === m} className={`tab ${tab === m ? 'active' : ''}`} onClick={() => setTab(m)}>
            {METHOD_LABELS[m]}
          </button>
        ))}
      </div>

      {tab === 'dns' && (
        <>
          <p className="small">Add this TXT record at your DNS provider (GoDaddy, Cloudflare, Hostinger…). Best option: no website changes needed.</p>
          <div className="dns-table">
            <div className="dns-row">
              <span className="lbl">Type</span>
              <code>TXT</code>
              <span />
            </div>
            <div className="dns-row">
              <span className="lbl">Name / Host</span>
              <code className="break">{ins.dns.name}</code>
              <CopyButton text={ins.dns.name} />
            </div>
            <div className="dns-row">
              <span className="lbl">Value</span>
              <code className="break">{ins.dns.value}</code>
              <CopyButton text={ins.dns.value} />
            </div>
          </div>
          <p className="muted small">
            If your provider adds the domain automatically, enter only <code>{ins.dns.name.replace(`.${domain.hostname}`, '')}</code> as the name. DNS changes can take
            a few minutes to appear.
          </p>
        </>
      )}

      {tab === 'meta' && (
        <>
          <p className="small">
            Paste this tag inside the <code>&lt;head&gt;</code> of your homepage (<code>{ins.meta.url}</code>):
          </p>
          <div className="secret-row">
            <pre className="code grow">{ins.meta.tag}</pre>
            <CopyButton text={ins.meta.tag} />
          </div>
        </>
      )}

      {tab === 'file' && (
        <>
          <p className="small">
            Create a file reachable at <code className="break">{ins.file.url}</code> containing exactly:
          </p>
          <div className="secret-row">
            <pre className="code grow">{ins.file.content}</pre>
            <CopyButton text={ins.file.content} />
          </div>
        </>
      )}
      <p className="muted small">Keep the record, tag or file in place: it is re-checked automatically.</p>
    </div>
  );
}

function CheckList({ checks }: { checks: CheckResult[] }) {
  return (
    <ul className="check-list">
      {checks.map((c) => (
        <li key={c.method} className={c.ok ? 'ok' : 'fail'}>
          <span className="check-icon">{c.ok ? '✓' : '✕'}</span>
          <strong>{METHOD_LABELS[c.method]}:</strong> {c.detail}
        </li>
      ))}
    </ul>
  );
}

/** A company's domains, managed by the platform admin from the company's page in the admin area. */
export function CompanyDomains({ companyId, companyName }: { companyId: string; companyName: string }) {
  const client = adminDomainApi(companyId);
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [hostname, setHostname] = useState('');
  const [includeSubs, setIncludeSubs] = useState(true);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, { checks: CheckResult[] | null; message?: string; ok: boolean }>>({});

  useEffect(() => {
    client
      .list()
      .then((r) => setDomains(r.domains))
      .catch((e) => setError(errorMessage(e)));
  }, [companyId]);

  const preview = previewHostname(hostname);
  const replace = (d: Domain) => setDomains((list) => list?.map((x) => (x.id === d.id ? d : x)) ?? null);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!preview.host) {
      setError(preview.error ?? 'Enter a domain');
      return;
    }
    setAdding(true);
    setError('');
    try {
      const { domain } = await client.add(preview.host, includeSubs);
      setDomains((d) => [...(d ?? []), domain]);
      setHostname('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setAdding(false);
    }
  }

  async function verify(d: Domain) {
    setBusyId(d.id);
    try {
      const { domain, checks } = await client.verify(d.id);
      replace(domain);
      setResults((r) => ({ ...r, [d.id]: { ok: domain.status === 'verified', checks } }));
    } catch (err) {
      setResults((r) => ({ ...r, [d.id]: { ok: false, checks: verificationChecks(err), message: errorMessage(err) } }));
      client.list().then((r) => setDomains(r.domains)).catch(() => undefined);
    } finally {
      setBusyId(null);
    }
  }

  async function toggleSubs(d: Domain, value: boolean) {
    try {
      replace((await client.update(d.id, { includeSubdomains: value })).domain);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function remove(d: Domain) {
    if (!window.confirm(`Remove ${d.hostname} from ${companyName}? Its forms will stop working on this site.`)) return;
    try {
      await client.remove(d.id);
      setDomains((list) => list?.filter((x) => x.id !== d.id) ?? null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div>
      <p className="muted">
        {companyName}'s forms load only on these domains, once ownership is proven with DNS, a meta tag or a file. Only platform admins can add,
        verify or remove them.
      </p>

      <form className="card" onSubmit={add} noValidate>
        <div className="inline-form">
          <input
            className={`input grow ${hostname && preview.error ? 'invalid' : ''}`}
            placeholder="yourcollege.edu"
            value={hostname}
            onChange={(e) => setHostname(e.target.value)}
            aria-label="Domain"
          />
          <button className="btn btn-primary" disabled={adding || !preview.host}>
            {adding ? 'Adding…' : 'Add domain'}
          </button>
        </div>
        {hostname && (preview.error ? <p className="field-error-text">{preview.error}</p> : <p className="hint">Will add: <code>{preview.host}</code></p>)}
        {preview.host?.startsWith('www.') && (
          <p className="hint">
            Tip: add <code>{preview.host.slice(4)}</code> instead. With subdomains on, it covers www and every other subdomain too.
          </p>
        )}
        <label className="checkbox-row">
          <input type="checkbox" checked={includeSubs} onChange={(e) => setIncludeSubs(e.target.checked)} />
          Also allow subdomains (www, apply, admissions…)
        </label>
      </form>

      {error && <div className="alert alert-error">{error}</div>}
      {domains === null && !error && <div className="muted">Loading…</div>}
      {domains?.length === 0 && (
        <div className="empty">
          <h3>No domains yet</h3>
          <p className="muted">Add the website where this company will embed its forms. During development, localhost works without verification.</p>
        </div>
      )}

      {domains?.map((d) => {
        const st = STATUS[d.status];
        const res = results[d.id];
        return (
          <div className="card" key={d.id}>
            <div className="card-head">
              <h3 className="mono">{d.hostname}</h3>
              <div className="head-actions">
                <span className={`badge ${st.cls}`}>{st.label}</span>
                <button className="btn btn-ghost btn-sm" onClick={() => remove(d)}>
                  Remove
                </button>
              </div>
            </div>

            <div className="domain-meta">
              <label className="checkbox-row">
                <input type="checkbox" checked={d.includeSubdomains} onChange={(e) => toggleSubs(d, e.target.checked)} />
                Include subdomains {d.includeSubdomains && <span className="muted small">(*.{d.hostname})</span>}
              </label>
              {d.verified && d.method && <span className="muted small">Method: {METHOD_LABELS[d.method]}</span>}
              <span className="muted small">Last checked: {timeAgo(d.lastCheckedAt)}</span>
            </div>

            {d.status === 'at_risk' && (
              <div className="alert alert-warn">
                The last {d.failedChecks} check{d.failedChecks === 1 ? '' : 's'} failed. Verification is revoked after {d.maxFailedChecks} failures in a row. Make sure your
                record, tag or file is still in place.
              </div>
            )}
            {d.status === 'revoked' && (
              <div className="alert alert-error">Verification was revoked because the proof disappeared. Forms no longer load here. Put it back and verify again.</div>
            )}
            {d.lastError && !res && d.status !== 'verified' && <p className="muted small break">Last result: {d.lastError}</p>}

            {!d.verified && <Instructions domain={d} />}

            <div className="row-gap">
              <button className="btn btn-primary btn-sm" onClick={() => verify(d)} disabled={busyId === d.id}>
                {busyId === d.id ? 'Checking…' : d.verified ? 'Re-check now' : 'Verify'}
              </button>
              {d.verified && d.reverifyEveryMinutes > 0 && (
                <span className="hint">Re-checked automatically every {Math.round(d.reverifyEveryMinutes / 60)} hours.</span>
              )}
            </div>

            {res && (
              <div className={`alert ${res.ok ? 'alert-success' : 'alert-error'}`}>
                {res.ok ? "Verified. This company's forms now work on this site." : (res.message ?? 'Checks did not pass.')}
                {res.checks && <CheckList checks={res.checks} />}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
