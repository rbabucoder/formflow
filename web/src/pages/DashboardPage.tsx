import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import { BarList, LineChart, SERIES, StackBar, StatTile } from '../components/Charts';
import { bucketLabel, defaultRange, INTERVALS, LEAD_STATUSES, RangePicker, type RangeState } from '../components/crmUi';
import type { AnalyticsOverview, Form, Interval } from '../types';

/** Analytics dashboard: submissions, conversion and lead pipeline for a date range, with comparison to the previous period. */
export function DashboardPage() {
  const { can } = useAuth();
  const [range, setRange] = useState<RangeState>(defaultRange('30d'));
  const [interval, setInterval] = useState<Interval | ''>('');
  const [formId, setFormId] = useState('');
  const [forms, setForms] = useState<Form[]>([]);
  const [data, setData] = useState<AnalyticsOverview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api.listForms().then((r) => setForms(r.forms)).catch(() => undefined);
  }, []);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    api
      .analyticsOverview({ from: range.from, to: range.to, formId: formId || undefined, interval: interval || undefined })
      .then((d) => live && setData(d))
      .catch((e) => live && setError(errorMessage(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [range.from, range.to, formId, interval]);

  const t = data?.totals;
  const p = data?.previous;

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">
            Submissions, lead pipeline and conversion{data ? ` · ${data.range.from} to ${data.range.to}, compared with ${data.compare.from} to ${data.compare.to}` : ''}.
          </p>
        </div>
        <div className="head-actions">
          {can('analytics.view') && (
            <Link className="btn btn-secondary btn-sm" to="/reports">
              Reports
            </Link>
          )}
        </div>
      </header>

      <div className="filter-bar">
        <RangePicker value={range} onChange={setRange} />
        <select className="input input-sm" value={interval} onChange={(e) => setInterval(e.target.value as Interval | '')} aria-label="Group by">
          {INTERVALS.map((i) => (
            <option key={i.key} value={i.key}>
              {i.label}
            </option>
          ))}
        </select>
        <select className="input input-sm" value={formId} onChange={(e) => setFormId(e.target.value)} aria-label="Form">
          <option value="">All forms</option>
          {forms.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        {loading && <span className="muted small">Updating…</span>}
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {!data && !error && <div className="muted">Loading…</div>}

      {data && t && p && (
        <>
          <div className="stats stats-6">
            <StatTile label="Submissions" value={t.submissions} previous={p.submissions} hint="Entries received in this period" />
            <StatTile label="Form views" value={t.views} previous={p.views} hint="Times a form was loaded on a website" />
            <StatTile label="Incomplete" value={t.incomplete} previous={p.incomplete} hint="Visitors who started filling a form but did not submit" />
            <StatTile label="View → submit" value={t.formConversionRate} previous={p.formConversionRate} suffix="%" hint="Submissions ÷ form views" />
            <StatTile label="Converted leads" value={t.converted} previous={p.converted} hint="Leads from this period now marked Converted" />
            <StatTile label="Lead conversion" value={t.leadConversionRate} previous={p.leadConversionRate} suffix="%" hint="Converted ÷ leads, for leads received in this period" />
          </div>
          <p className="muted small stat-foot">
            All time: <strong>{data.allTime.submissions.toLocaleString()}</strong> entries · <strong>{data.allTime.converted.toLocaleString()}</strong> converted (
            {data.allTime.leadConversionRate}%) · Completion rate this period <strong>{t.completionRate}%</strong> of visitors who started.
          </p>

          <div className="card">
            <div className="card-head">
              <h3>Submissions and conversions</h3>
              <span className="muted small">{INTERVALS.find((i) => i.key === data.range.interval)?.label}</span>
            </div>
            <LineChart
              labels={data.series.map((s) => s.bucket)}
              formatLabel={(b) => bucketLabel(b, data.range.interval)}
              series={[
                { key: 'submissions', label: 'Submissions', values: data.series.map((s) => s.submissions) },
                { key: 'converted', label: 'Converted', values: data.series.map((s) => s.converted) },
              ]}
            />
          </div>

          <div className="grid-2">
            <div className="card">
              <div className="card-head">
                <h3>Lead pipeline</h3>
                <Link to="/leads" className="small">
                  Open leads →
                </Link>
              </div>
              <StackBar parts={LEAD_STATUSES.map((s) => ({ key: s.key, label: s.label, value: t.statusCounts[s.key] }))} />
            </div>
            <div className="card">
              <div className="card-head">
                <h3>Lead sources</h3>
                <span className="muted small">by leads · conversion</span>
              </div>
              <BarList
                valueLabel="leads"
                color={SERIES[0]}
                items={data.sources.map((s) => ({ label: s.source, value: s.leads, note: `${s.conversionRate}% converted` }))}
              />
            </div>
          </div>

          <div className="grid-2">
            <div className="card">
              <div className="card-head">
                <h3>Top forms</h3>
                <Link to="/analytics/forms" className="small">
                  Form analytics →
                </Link>
              </div>
              <BarList
                valueLabel="submissions"
                color={SERIES[0]}
                items={data.topForms.map((f) => ({ label: f.name, value: f.submissions, note: `${f.conversionRate}% of views` }))}
              />
            </div>
            <div className="card no-pad">
              <div className="card-head card-pad-h">
                <h3>Team performance</h3>
                <span className="muted small">leads received this period</span>
              </div>
              {data.team.length === 0 ? (
                <div className="muted small card-pad">No team members yet.</div>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Member</th>
                      <th className="num">Assigned</th>
                      <th className="num">Converted</th>
                      <th className="num">Rate</th>
                      <th className="num">Overdue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.team.map((m) => (
                      <tr key={m.id ?? 'none'}>
                        <td>
                          {m.id ? (
                            <span className="person">
                              <span className="person-name">{m.name}</span>
                              {m.role && <span className="role-tag">{m.role}</span>}
                            </span>
                          ) : (
                            <span className="muted">Unassigned</span>
                          )}
                        </td>
                        <td className="num">{m.assigned}</td>
                        <td className="num">{m.converted}</td>
                        <td className="num">{m.conversionRate}%</td>
                        <td className={`num${m.overdueFollowUps ? ' text-danger strong' : ''}`}>{m.overdueFollowUps}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          <p className="muted small">Times are in {data.timezone}. Form views and starts are counted from the embedded widget.</p>
        </>
      )}
    </div>
  );
}
