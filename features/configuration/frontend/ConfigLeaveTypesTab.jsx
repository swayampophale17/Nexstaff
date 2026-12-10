import { useCallback, useEffect, useState } from 'react';
import { Card, Button, Input, Badge, Modal, DataTable } from '../../../src/components/Common';
import { Plus, Edit3, Trash2 } from 'lucide-react';
import { apiRequest } from '../../../src/config/api';
import { Switch } from './ConfigShared';

export function ConfigLeaveTypesTab({ onNotify }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest('/configurations/leave-types', 'GET');
      setRows(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const save = async (e) => {
    e.preventDefault();
    if (!editing.name.trim()) return setFormError('Name is required.');
    setSaving(true);
    setFormError('');
    try {
      const body = {
        name: editing.name.trim(),
        monthly_quota: editing.monthly_quota === '' ? 0 : Number(editing.monthly_quota),
        carry_forward: editing.carry_forward ? 1 : 0,
        paid: editing.paid ? 1 : 0
      };
      if (editing.id) await apiRequest(`/configurations/leave-types/${editing.id}`, 'PUT', body);
      else await apiRequest('/configurations/leave-types', 'POST', body);
      setEditing(null);
      onNotify('Leave type saved.');
      await load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (row) => {
    if (!window.confirm(`Delete leave type "${row.name}"?`)) return;
    try {
      await apiRequest(`/configurations/leave-types/${row.id}`, 'DELETE');
      onNotify('Leave type deleted.');
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  const columns = [
    { key: 'name', header: 'Leave type' },
    { key: 'monthly_quota', header: 'Monthly quota', numeric: true },
    { key: 'carry_forward', header: 'Carry forward', accessor: (r) => (r.carry_forward ? 'Yes' : 'No'), render: (r) => <Badge tone={r.carry_forward ? 'primary' : 'neutral'} size="sm">{r.carry_forward ? 'Yes' : 'No'}</Badge> },
    { key: 'paid', header: 'Pay', accessor: (r) => (r.paid ? 'Paid' : 'Unpaid'), render: (r) => <Badge tone={r.paid ? 'success' : 'warning'} size="sm">{r.paid ? 'Paid' : 'Unpaid'}</Badge> },
    { key: 'act', header: '', align: 'right', csv: () => '', render: (r) => (
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="secondary" icon={Edit3} onClick={() => { setFormError(''); setEditing({ id: r.id, name: r.name, monthly_quota: String(r.monthly_quota ?? 0), carry_forward: Boolean(r.carry_forward), paid: Boolean(r.paid) }); }}>Edit</Button>
        <Button size="sm" variant="ghost" iconOnly icon={Trash2} aria-label={`Delete ${r.name}`} onClick={() => remove(r)} />
      </div>
    ) }
  ];

  return (
    <Card
      title="Leave types"
      padded={false}
      actions={<Button size="sm" icon={Plus} onClick={() => { setFormError(''); setEditing({ name: '', monthly_quota: '0', carry_forward: false, paid: true }); }}>Add leave type</Button>}
    >
      <p className="px-5 pb-3 pt-4 text-sm text-[var(--text-3)]">
        Off by default: no leave types exist until you add them. They can be chosen as the status of an attendance correction.
      </p>
      {error && <p role="alert" className="px-5 pt-2 text-sm text-[var(--danger)]">{error}</p>}
      <DataTable columns={columns} rows={rows} rowKey="id" loading={loading} pageSize={10} dense
        emptyTitle="No leave types" emptyDescription="Add a leave type such as Casual Leave or Sick Leave." />

      <Modal isOpen={Boolean(editing)} onClose={() => setEditing(null)} title={editing?.id ? 'Edit leave type' : 'Add leave type'} size="sm" footer={
        <>
          <Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
          <Button type="submit" form="leave-type-form" loading={saving}>Save</Button>
        </>
      }>
        {editing && (
          <form id="leave-type-form" onSubmit={save} className="space-y-4">
            <div>
              <label className="field-label" htmlFor="lt-name">Name *</label>
              <Input id="lt-name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Casual Leave" required />
            </div>
            <div>
              <label className="field-label" htmlFor="lt-quota">Monthly quota (days)</label>
              <Input id="lt-quota" type="number" min="0" step="any" value={editing.monthly_quota} onChange={(e) => setEditing({ ...editing, monthly_quota: e.target.value })} />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-[var(--text)]">Carry forward unused days</span>
              <Switch checked={editing.carry_forward} onChange={(v) => setEditing({ ...editing, carry_forward: v })} label="Carry forward" />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-[var(--text)]">Paid leave</span>
              <Switch checked={editing.paid} onChange={(v) => setEditing({ ...editing, paid: v })} label="Paid leave" />
            </div>
            {formError && <p role="alert" className="text-sm text-[var(--danger)]">{formError}</p>}
          </form>
        )}
      </Modal>
    </Card>
  );
}
