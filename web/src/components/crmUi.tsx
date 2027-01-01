import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Form, Interval, LeadStatus, PersonRef } from '../types';

export const LEAD_STATUSES: { key: LeadStatus; label: string; badge: string }[] = [
  { key: 'new', label: 'New', badge: 'badge-blue' },
  { key: 'contacted', label: 'Contacted', badge: 'badge-amber' },
  { key: 'interested', label: 'Interested', badge: 'badge-purple' },
  { key: 'converted', label: 'Converted', badge: 'badge-green' },
  { key: 'lost', label: 'Lost', badge: 'badge-gray' },
];
export const statusLabel = (s: string) => LEAD_STATUSES.find((x) => x.key === s)?.label ?? s;

export function StatusBadge({ status }: { status: string }) {
  const s = LEAD_STATUSES.find((x) => x.key === status);
  return <span className={`badge ${s?.badge ?? 'badge-gray'}`}>{s?.label ?? status}</span>;
}

export const ACTIVITY_TYPES: { key: string; label: string; icon: string }[] = [
  { key: 'note', label: 'Note', icon: '📝' },
  { key: 'call', label: 'Call', icon: '📞' },
  { key: 'email', label: 'Email', icon: '✉️' },
  { key: 'meeting', label: 'Meeting', icon: '🤝' },
  { key: 'whatsapp', label: 'WhatsApp', icon: '💬' },
];
const SYSTEM_ICONS: Record<string, string> = { created: '✨', status: '🔁', assigned: '👤', followup_added: '⏰', followup_done: '✅' };
export const activityIcon = (type: string) => ACTIVITY_TYPES.find((a) => a.key === type)?.icon ?? SYSTEM_ICONS[type] ?? '•';

export const fmtDateTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');

/** Due-date wording with urgency: overdue (red), today (amber), later (plain). */
export function DueLabel({ iso, done }: { iso: string | null; done?: boolean }) {
  if (!iso) return <span className="muted">—</span>;
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const cls = done ? 'muted' : d < now ? 'text-danger strong' : sameDay ? 'text-warn strong' : '';
  const prefix = done ? '' : d < now ? 'Overdue · ' : sameDay ? 'Today · ' : '';
  return (
    <span className={cls} title={fmtDateTime(iso)}>
      {prefix}
      {sameDay ? d.toLocaleTimeString(undefined, { timeStyle: 'short' }) : fmtDateTime(iso)}
    </span>
  );
}

export const leadTitle = (l: { name: string | null; email: string | null; phone: string | null }) => l.name || l.email || l.phone || 'Unnamed lead';

// ---------- Date ranges ----------

/** Local calendar day as YYYY-MM-DD. */
export function dayOf(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function shiftDay(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + n);
  return dayOf(d);
}

export type Preset = 'today' | '7d' | '30d' | '90d' | 'month' | 'year' | '12m' | 'custom';
export const PRESETS: { key: Preset; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: '90d', label: '90 days' },
  { key: 'month', label: 'This month' },
  { key: 'year', label: 'This year' },
  { key: '12m', label: '12 months' },
  { key: 'custom', label: 'Custom' },
];

export function presetRange(p: Preset): { from: string; to: string } | null {
  const today = dayOf(new Date());
  switch (p) {
    case 'today':
      return { from: today, to: today };
    case '7d':
      return { from: shiftDay(today, -6), to: today };
    case '30d':
      return { from: shiftDay(today, -29), to: today };
    case '90d':
      return { from: shiftDay(today, -89), to: today };
    case 'month':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case '12m':
      return { from: shiftDay(today, -364), to: today };
    default:
      return null;
  }
}

export interface RangeState {
  preset: Preset;
  from: string;
  to: string;
}
export const defaultRange = (p: Preset = '30d'): RangeState => ({ preset: p, ...presetRange(p)! });

/** Preset buttons plus custom from/to date inputs. */
export function RangePicker({ value, onChange }: { value: RangeState; onChange: (v: RangeState) => void }) {
  return (
    <div className="range-picker">
      <select
        className="input input-sm"
        value={value.preset}
        aria-label="Date range"
        onChange={(e) => {
          const p = e.target.value as Preset;
          onChange(p === 'custom' ? { ...value, preset: p } : { preset: p, ...presetRange(p)! });
        }}
      >
        {PRESETS.map((p) => (
          <option key={p.key} value={p.key}>
            {p.label}
          </option>
        ))}
      </select>
      {value.preset === 'custom' && (
        <span className="date-pair">
          <input className="input input-sm" type="date" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} aria-label="From" />
          <span className="muted">to</span>
          <input className="input input-sm" type="date" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} aria-label="To" />
        </span>
      )}
    </div>
  );
}

export const INTERVALS: { key: Interval | ''; label: string }[] = [
  { key: '', label: 'Auto' },
  { key: 'day', label: 'Daily' },
  { key: 'week', label: 'Weekly' },
  { key: 'month', label: 'Monthly' },
  { key: 'year', label: 'Yearly' },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Readable label for a time bucket: "30 Dec", "Wk of 28 Dec", "Dec 2026", "2026". */
export function bucketLabel(b: string, interval: Interval): string {
  if (interval === 'year') return b;
  if (interval === 'month') return `${MONTHS[Number(b.slice(5, 7)) - 1]} ${b.slice(0, 4)}`;
  const label = `${Number(b.slice(8, 10))} ${MONTHS[Number(b.slice(5, 7)) - 1]}`;
  return interval === 'week' ? `Wk ${label}` : label;
}

/** Forms and assignable team members, for filter dropdowns. */
export function useCrmLookups() {
  const [forms, setForms] = useState<Form[]>([]);
  const [people, setPeople] = useState<PersonRef[]>([]);
  useEffect(() => {
    api.listForms().then((r) => setForms(r.forms)).catch(() => undefined);
    api.leadAssignees().then(setPeople).catch(() => undefined);
  }, []);
  return { forms, people };
}

/** Turns a local date + time input pair into an ISO timestamp. */
export function localToIso(date: string, time: string): string {
  return new Date(`${date}T${time || '10:00'}`).toISOString();
}

/** A team member's name with their role underneath (role looked up from the team list when not on the object). */
export function Person({ p, people, empty = 'Unassigned', inline }: { p: { id: string; name: string; email: string; role?: string } | null | undefined; people?: PersonRef[]; empty?: string; inline?: boolean }) {
  if (!p) return <span className="muted">{empty}</span>;
  const role = p.role ?? people?.find((x) => x.id === p.id)?.role;
  return (
    <span className={inline ? 'person person-inline' : 'person'}>
      <span className="person-name">{p.name || p.email}</span>
      {role && <span className="role-tag">{role}</span>}
    </span>
  );
}

/** "Pooja Nair · Editor" for dropdown options. */
export const personOption = (p: PersonRef, meId?: string) => `${p.id === meId ? 'Me: ' : ''}${p.name || p.email}${p.role ? ` · ${p.role}` : ''}`;

/** Role of whoever wrote a timeline entry. */
export const roleOfUser = (people: PersonRef[], userId: string | null) => (userId ? people.find((x) => x.id === userId)?.role : undefined);
