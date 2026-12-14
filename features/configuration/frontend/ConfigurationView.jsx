import { useState } from 'react';
import { useApp } from '../../../src/AppContext';
import { Card, PageHeader, Tabs, Button, Badge, Input } from '../../../src/components/Common';
import { CheckCircle2, Save } from 'lucide-react';
import { apiRequest } from '../../../src/config/api';
import { ConfigScheduleTab } from './ConfigScheduleTab';
import { ConfigDevicesTab } from './ConfigDevicesTab';
import { ConfigHolidaysTab } from './ConfigHolidaysTab';
import { ConfigLeaveTypesTab } from './ConfigLeaveTypesTab';
import { ConfigRulesTab } from './ConfigRulesTab';
import { SettingRow } from './ConfigShared';
import { useLicense } from '../../../src/hooks/useLicense';

// Sanitize numeric inputs and strip leading zeros (e.g. "012" -> "12")
const sanitizeNumberInput = (val) => {
  if (val === '' || val === null || val === undefined) return '';
  const digitsOnly = String(val).replace(/\D/g, '');
  if (!digitsOnly) return '';
  return digitsOnly.replace(/^0+(?=\d)/, '');
};

const TABS = [
  { id: 'leave', label: 'Leave & deductions', feature: 'leave' },
  { id: 'schedule', label: 'Working schedule' },
  { id: 'holidays', label: 'Holidays' },
  { id: 'leavetypes', label: 'Leave types', feature: 'leave' },
  { id: 'rules', label: 'Attendance rules' },
  { id: 'devices', label: 'Devices' }
];

export function ConfigurationView() {
  const { config, setConfig } = useApp();
  const { hasFeature } = useLicense();
  const tabs = TABS.filter((t) => !t.feature || hasFeature(t.feature));
  const [pickedTab, setTab] = useState('leave');
  const tab = tabs.some((t) => t.id === pickedTab) ? pickedTab : tabs[0].id;
  const [saveStatus, setSaveStatus] = useState(null);

  const notify = (msg) => {
    setSaveStatus(msg);
    setTimeout(() => setSaveStatus(null), 3000);
  };

  const saveConfigToBackend = async (newConfig) => {
    try {
      await apiRequest('/configurations', 'PUT', {
        company_name: newConfig.companyName || 'NexStaff — Smart Payroll',
        paid_leave_per_month: newConfig.paidLeavePerMonth,
        half_day_leave_enabled: newConfig.halfDayLeaveEnabled ? 1 : 0,
        paid_leave_carry_forward: newConfig.paidLeaveCarryForward ? 1 : 0,
        half_day_uses_paid_leave: newConfig.halfDayUsesPaidLeave === false ? 0 : 1,
        daily_salary_method: newConfig.dailySalaryMethod,
        custom_denominator: newConfig.customDenominator,
        working_schedule: newConfig.workingSchedule
      });
      setSaveStatus('Configuration saved successfully!');
      setTimeout(() => setSaveStatus(null), 3000);
    } catch (err) {
      console.error('Failed to persist configuration:', err);
      setSaveStatus(`Could not save: ${err.message}`);
      setTimeout(() => setSaveStatus(null), 5000);
    }
  };

  return (
    <div className="space-y-6 pb-10">
      {saveStatus && (
        <div role="status" className="fixed right-6 top-5 z-50 flex items-center gap-2 rounded-lg border border-[var(--success)] bg-[var(--success-soft)] px-4 py-3 text-sm font-medium text-[var(--success)] shadow-[var(--shadow-pop)]">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{saveStatus}</span>
        </div>
      )}

      <PageHeader
        title="Company configuration"
        subtitle={hasFeature('leave') ? 'Leave rules, working schedule, holidays, leave types, attendance rules and biometric devices.' : 'Working schedule, holidays, attendance rules and biometric devices.'}
      />

      <Tabs tabs={tabs} value={tab} onChange={setTab} />

      {tab === 'leave' && (
        <Card
          title="Leave & salary deduction rules"
          actions={<Button size="sm" icon={Save} onClick={() => saveConfigToBackend(config)}>Save changes</Button>}
        >
          <SettingRow
            title="Deduction method"
            hint="Daily rate is calculated from the actual days in the month: Base salary ÷ total days in month (28/29/30/31)."
          >
            <Badge tone="primary">Monthly days formula</Badge>
          </SettingRow>

          <SettingRow
            title="Paid leave allowed per month"
            hint="Paid leaves allowed before salary deduction applies. Set 0 if none."
          >
            <Input
              type="text"
              inputMode="numeric"
              className="w-24 text-center"
              value={sanitizeNumberInput(config.paidLeavePerMonth)}
              onChange={(e) => {
                const cleaned = sanitizeNumberInput(e.target.value);
                const num = cleaned === '' ? 0 : Number(cleaned);
                setConfig({ ...config, paidLeavePerMonth: num, dailySalaryMethod: 'Calendar Days', deductionMethod: 'Calculated Daily Rate' });
              }}
              placeholder="2"
            />
          </SettingRow>

          <SettingRow title="Half days use paid leave" hint="Each half day uses half a paid leave from the monthly allowance (2 half days = 1 leave). Off: every half day is deducted.">
            <button
              type="button"
              role="switch"
              aria-checked={config.halfDayUsesPaidLeave !== false}
              onClick={() => setConfig({ ...config, halfDayUsesPaidLeave: config.halfDayUsesPaidLeave === false, dailySalaryMethod: 'Calendar Days' })}
              className={`hit-x relative h-6 w-11 rounded-full border transition-colors ${config.halfDayUsesPaidLeave !== false ? 'border-[var(--primary)] bg-[var(--primary)]' : 'border-[var(--border-strong)] bg-[var(--surface-2)]'}`}
            >
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-[#fff] shadow transition-all ${config.halfDayUsesPaidLeave !== false ? 'left-[22px]' : 'left-0.5'}`} />
              <span className="sr-only">{config.halfDayUsesPaidLeave !== false ? 'Enabled' : 'Disabled'}</span>
            </button>
          </SettingRow>

          <SettingRow title="Paid leave carry forward" hint="Allow unused paid leaves to roll over to the next month.">
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(config.paidLeaveCarryForward)}
              onClick={() => setConfig({ ...config, paidLeaveCarryForward: !config.paidLeaveCarryForward, dailySalaryMethod: 'Calendar Days' })}
              className={`hit-x relative h-6 w-11 rounded-full border transition-colors ${config.paidLeaveCarryForward ? 'border-[var(--primary)] bg-[var(--primary)]' : 'border-[var(--border-strong)] bg-[var(--surface-2)]'}`}
            >
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-[#fff] shadow transition-all ${config.paidLeaveCarryForward ? 'left-[22px]' : 'left-0.5'}`} />
              <span className="sr-only">{config.paidLeaveCarryForward ? 'Enabled' : 'Disabled'}</span>
            </button>
          </SettingRow>
        </Card>
      )}

      {tab === 'schedule' && (
        <ConfigScheduleTab key={JSON.stringify(config.workingSchedule)} config={config} setConfig={setConfig} onNotify={notify} />
      )}

      {tab === 'holidays' && <ConfigHolidaysTab onNotify={notify} />}
      {tab === 'leavetypes' && <ConfigLeaveTypesTab onNotify={notify} />}
      {tab === 'rules' && <ConfigRulesTab onNotify={notify} />}

      {tab === 'devices' && <ConfigDevicesTab />}
    </div>
  );
}
