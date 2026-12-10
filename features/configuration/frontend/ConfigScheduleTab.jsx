import { useState } from 'react';
import { Card, Button, Badge, Input, Select } from '../../../src/components/Common';
import { Save, RotateCcw } from 'lucide-react';
import { formatDuration } from '../../../src/utils/formatters';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TYPES = ['Full Day', 'Half Day', 'Custom Working Hours', 'Weekly Off'];

const DEFAULT_ENTRY = { type: 'Full Day', start: '09:00', end: '19:00', lunch_start: '13:30', lunch_end: '15:00' };

const to24 = (t) => {
  const m = /^\s*(\d{1,2}):(\d{2})\s*([AaPp][Mm])?\s*$/.exec(t || '');
  if (!m) return '';
  let h = Number(m[1]);
  if (m[3]) h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  return `${String(h).padStart(2, '0')}:${m[2]}`;
};

const to12 = (t24) => {
  const [h, m] = t24.split(':').map(Number);
  return `${String(h % 12 === 0 ? 12 : h % 12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
};

/** Normalise one stored weekday entry into editable fields (explicit fields win, else parse the legacy time text). */
function toDraft(entry) {
  const e = entry && typeof entry === 'object' ? entry : {};
  const d = { ...DEFAULT_ENTRY, type: e.type || 'Full Day' };
  const hasExplicit = e.start || e.end;
  if (hasExplicit) {
    d.start = e.start || '';
    d.end = e.end || '';
    d.lunch_start = e.lunch_start || '';
    d.lunch_end = e.lunch_end || '';
    return d;
  }
  const segs = String(e.time || '').split('|').map((s) => s.split(/→|->|-/).map((x) => to24(x)).filter(Boolean)).filter((a) => a.length >= 2);
  if (segs.length) {
    d.start = segs[0][0];
    d.end = segs[segs.length - 1][1];
    d.lunch_start = segs.length > 1 ? segs[0][1] : '';
    d.lunch_end = segs.length > 1 ? segs[1][0] : '';
  }
  return d;
}

function fromDraft(d) {
  if (d.type === 'Weekly Off') return { type: d.type, time: 'Weekly Off (No Shifts)', start: '', end: '', lunch_start: '', lunch_end: '' };
  const hasLunch = d.lunch_start && d.lunch_end;
  const time = hasLunch
    ? `${to12(d.start)} → ${to12(d.lunch_start)} | ${to12(d.lunch_end)} → ${to12(d.end)}`
    : `${to12(d.start)} → ${to12(d.end)}`;
  return {
    type: d.type, time, start: d.start, end: d.end,
    lunch_start: hasLunch ? d.lunch_start : '', lunch_end: hasLunch ? d.lunch_end : ''
  };
}

function validate(draft) {
  for (const day of DAYS) {
    const d = draft[day];
    if (d.type === 'Weekly Off') continue;
    if (!d.start || !d.end) return `${day}: set shift start and end.`;
    if (d.end <= d.start) return `${day}: shift end must be after start.`;
    if (Boolean(d.lunch_start) !== Boolean(d.lunch_end)) return `${day}: set both lunch start and end, or leave both blank.`;
    if (d.lunch_start && (d.lunch_end <= d.lunch_start || d.lunch_start < d.start || d.lunch_end > d.end)) {
      return `${day}: lunch break must be inside the shift.`;
    }
  }
  return '';
}

const hoursOf = (d) => {
  if (d.type === 'Weekly Off' || !d.start || !d.end) return null;
  const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  let total = mins(d.end) - mins(d.start);
  if (d.lunch_start && d.lunch_end) total -= mins(d.lunch_end) - mins(d.lunch_start);
  return total > 0 ? Math.round((total / 60) * 100) / 100 : null;
};

export function ConfigScheduleTab({ config, setConfig, onNotify }) {
  const stored = typeof config?.workingSchedule === 'object' && config.workingSchedule !== null ? config.workingSchedule : {};
  const initial = () => Object.fromEntries(DAYS.map((day) => [day, toDraft(stored[day])]));
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const patch = (day, key, value) => {
    setDraft((d) => ({ ...d, [day]: { ...d[day], [key]: value } }));
    setDirty(true);
  };

  const save = async () => {
    const problem = validate(draft);
    if (problem) return setError(problem);
    setError('');
    setSaving(true);
    try {
      const schedule = { ...stored, ...Object.fromEntries(DAYS.map((day) => [day, fromDraft(draft[day])])) };
      await setConfig({ ...config, workingSchedule: schedule });
      setDirty(false);
      onNotify('Working schedule saved.');
    } catch (err) {
      setError(err.message || 'Failed to save schedule.');
    } finally {
      setSaving(false);
    }
  };

  const cell = 'px-3 py-2';
  return (
    <Card
      title="Weekly working schedule"
      padded={false}
      actions={
        <>
          <Badge tone="primary" size="sm">Company specific</Badge>
          <Button size="sm" variant="secondary" icon={RotateCcw} disabled={!dirty} onClick={() => { setDraft(initial()); setDirty(false); setError(''); }}>Reset</Button>
          <Button size="sm" icon={Save} loading={saving} disabled={!dirty} onClick={save}>Save schedule</Button>
        </>
      }
    >
      <p className="px-5 pt-4 text-sm text-[var(--text-3)]">
        Shift start drives late marks; start, end and lunch drive worked hours. Leave lunch blank for no break. Half Day uses its own (shorter) hours.
      </p>
      {error && <p role="alert" className="px-5 pt-2 text-sm text-[var(--danger)]">{error}</p>}
      <div className="overflow-x-auto">
        <table className="tbl-stack mt-3 w-full text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] bg-[var(--surface-2)] text-xs uppercase tracking-wide text-[var(--text-3)]">
              <th className="px-5 py-2.5 font-semibold">Day</th>
              <th className={`${cell} font-semibold`}>Type</th>
              <th className={`${cell} font-semibold`}>Start</th>
              <th className={`${cell} font-semibold`}>End</th>
              <th className={`${cell} font-semibold`}>Lunch start</th>
              <th className={`${cell} font-semibold`}>Lunch end</th>
              <th className={`${cell} text-right font-semibold`}>Hours</th>
            </tr>
          </thead>
          <tbody>
            {DAYS.map((day) => {
              const d = draft[day];
              const off = d.type === 'Weekly Off';
              const hrs = hoursOf(d);
              return (
                <tr key={day} className="border-b border-[var(--border)] last:border-0">
                  <td className="px-5 py-2 font-medium text-[var(--text)]">{day}</td>
                  <td className={cell} data-label="Type">
                    <Select value={d.type} onChange={(e) => patch(day, 'type', e.target.value)} aria-label={`${day} type`} className="w-52 max-sm:w-44">
                      {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                    </Select>
                  </td>
                  {['start', 'end', 'lunch_start', 'lunch_end'].map((k) => (
                    <td key={k} className={cell} data-label={{ start: 'Start', end: 'End', lunch_start: 'Lunch start', lunch_end: 'Lunch end' }[k]}>
                      <Input type="time" disabled={off} value={off ? '' : d[k]} onChange={(e) => patch(day, k, e.target.value)} aria-label={`${day} ${k.replace('_', ' ')}`} className="w-32 max-sm:w-40" />
                    </td>
                  ))}
                  <td className={`${cell} text-right tabular-nums text-[var(--text-2)]`} data-label="Hours">{formatDuration(hrs)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
