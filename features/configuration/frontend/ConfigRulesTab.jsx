import { useEffect, useState } from 'react';
import { Card, Button, Input, Skeleton } from '../../../src/components/Common';
import { Save } from 'lucide-react';
import { apiRequest } from '../../../src/config/api';
import { SettingRow, Switch, OffByDefault } from './ConfigShared';

const blankIfNull = (v) => (v === null || v === undefined ? '' : String(v));

const toForm = (c) => ({
  punch_debounce_minutes: String(c.punch_debounce_minutes ?? 2),
  late_rule_enabled: Boolean(c.late_rule_enabled),
  late_grace_minutes: String(c.late_grace_minutes ?? 0),
  late_count_per_half_day: String(c.late_count_per_half_day ?? 3),
  half_day_min_hours: blankIfNull(c.half_day_min_hours),
  absent_below_hours: blankIfNull(c.absent_below_hours),
  overtime_enabled: Boolean(c.overtime_enabled),
  overtime_rate_multiplier: String(c.overtime_rate_multiplier ?? 1)
});

/** Attendance rules (late marks, short hours, overtime). Everything is off by default, so payroll is unchanged until enabled. */
export function ConfigRulesTab({ onNotify }) {
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest('/configurations', 'GET').then((c) => setForm(toForm(c))).catch((err) => setError(err.message));
  }, []);

  if (!form) {
    return <Card>{error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : <Skeleton className="h-24 w-full" />}</Card>;
  }

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const num = (k) => (
    <Input type="number" min="0" step="any" className="w-24 text-center" value={form[k]} onChange={(e) => set(k, e.target.value)} />
  );

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const updated = await apiRequest('/configurations', 'PUT', {
        punch_debounce_minutes: form.punch_debounce_minutes === '' ? 2 : Number(form.punch_debounce_minutes),
        late_rule_enabled: form.late_rule_enabled ? 1 : 0,
        late_grace_minutes: form.late_grace_minutes === '' ? 0 : Number(form.late_grace_minutes),
        late_count_per_half_day: form.late_count_per_half_day === '' ? 3 : Number(form.late_count_per_half_day),
        half_day_min_hours: form.half_day_min_hours === '' ? null : Number(form.half_day_min_hours),
        absent_below_hours: form.absent_below_hours === '' ? null : Number(form.absent_below_hours),
        overtime_enabled: form.overtime_enabled ? 1 : 0,
        overtime_rate_multiplier: form.overtime_rate_multiplier === '' ? 1 : Number(form.overtime_rate_multiplier)
      });
      setForm(toForm(updated));
      onNotify('Attendance rules saved.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card title="Punch pairing">
        <SettingRow title="Ignore repeat punches within (minutes)" hint="The device's IN/OUT state is ignored. A punch within this many minutes of the previous counted punch is treated as an accidental double tap. Remaining punches alternate IN, OUT, IN, OUT. An odd count marks the day as Missing punch.">
          {num('punch_debounce_minutes')}
        </SettingRow>
      </Card>

      <Card title="Late marks" actions={<OffByDefault />}>
        <SettingRow title="Apply late-mark rule" hint="When on, repeated late arrivals convert into half-day deductions in payroll. Off: lateness is shown but never deducted.">
          <Switch checked={form.late_rule_enabled} onChange={(v) => set('late_rule_enabled', v)} label="Apply late-mark rule" />
        </SettingRow>
        <SettingRow title="Grace period (minutes)" hint="Arrivals within this many minutes after shift start are not counted late. 0 = no grace.">
          {num('late_grace_minutes')}
        </SettingRow>
        <SettingRow title="Late marks per half day" hint="Number of late marks that equal one half-day deduction.">
          {num('late_count_per_half_day')}
        </SettingRow>
      </Card>

      <Card title="Short working hours" actions={<OffByDefault />}>
        <SettingRow title="Half day if worked less than X hours" hint="X is for a normal full day (default 4); leave blank to turn off. On a shorter day (for example Custom Working Hours) X is scaled down in proportion to that day's scheduled hours compared with a full day. Days whose schedule type is Half Day (for example Tuesday) are always Present when the employee attends. Changing this re-applies to all days that are not in a finalized payroll.">
          {num('half_day_min_hours')}
        </SettingRow>
        <SettingRow title="Absent if worked less than Y hours (optional)" hint="Y is for a normal full day; leave blank (default) to turn off. Scaled for shorter days the same way, and never applied on Half Day schedule days. Changing this re-applies to all days that are not in a finalized payroll.">
          {num('absent_below_hours')}
        </SettingRow>
      </Card>

      <Card title="Overtime" actions={<OffByDefault />}>
        <SettingRow title="Pay overtime" hint="Hours worked beyond the scheduled shift are paid at the rate below.">
          <Switch checked={form.overtime_enabled} onChange={(v) => set('overtime_enabled', v)} label="Pay overtime" />
        </SettingRow>
        <SettingRow title="Overtime rate multiplier" hint="1 = normal hourly rate, 1.5 = time and a half, 2 = double.">
          {num('overtime_rate_multiplier')}
        </SettingRow>
      </Card>

      {error && <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
      <div className="flex justify-end">
        <Button icon={Save} loading={saving} onClick={save}>Save rules</Button>
      </div>
    </div>
  );
}
