import { useCallback, useEffect, useState } from 'react';
import { Card, Button, Input, Select, Badge, Modal, DataTable } from '../../../src/components/Common';
import { Plus, Edit3, Trash2 } from 'lucide-react';
import { apiRequest } from '../../../src/config/api';
import { Switch } from './ConfigShared';

const thisYear = new Date().getFullYear();
const YEARS = Array.from({ length: 7 }, (_, i) => thisYear - 2 + i);

export function ConfigHolidaysTab({ onNotify }) {
  const [year, setYear] = useState(String(thisYear));
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null); // null | { id?, date, name, paid }
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest(`/configurations/holidays?year=${year}`, 'GET');
      setRows(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => { load(); }, [load]);

  const save = async (e) => {
    e.preventDefault();
    if (!editing.name.trim()) return setFormError('Holiday name is required.');
    if (!editing.date) return setFormError('Date is required.');
    setSaving(true);
    setFormError('');
    try {
      const body = { date: editing.date, name: editing.name.trim(), paid: editing.paid ? 1 : 0 };
      if (editing.id) await apiRequest(`/configurations/holidays/${editing.id}`, 'PUT', body);
      else await apiRequest('/configurations/holidays', 'POST', body);
      setEditing(null);
      onNotify('Holiday saved.');
      await load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (row) => {
    if (!window.confirm(`Delete holiday "${row.name}" on ${row.date}?`)) return;
    try {
      await apiRequest(`/configurations/holidays/${row.id}`, 'DELETE');
      onNotify('Holiday deleted.');
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  const columns = [
    { key: 'date', header: 'Date', render: (r) => <span className="tabular-nums">{r.date}</span> },
    { key: 'day', header: 'Day', accessor: (r) => new Date(`${r.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long' }) },
    { key: 'name', header: 'Holiday' },
    { key: 'paid', header: 'Pay', accessor: (r) => (r.paid ? 'Paid' : 'Unpaid'), render: (r) => <Badge tone={r.paid ? 'success' : 'warning'} size="sm">{r.paid ? 'Paid' : 'Unpaid'}</Badge> },
    { key: 'act', header: '', align: 'right', csv: () => '', render: (r) => (
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="secondary" icon={Edit3} onClick={() => { setFormError(''); setEditing({ id: r.id, date: r.date, name: r.name, paid: Boolean(r.paid) }); }}>Edit</Button>
        <Button size="sm" variant="ghost" iconOnly icon={Trash2} aria-label={`Delete ${r.name}`} onClick={() => remove(r)} />
      </div>
    ) }
  ];

  return (
    <Card
      title="Holidays"
      padded={false}
      actions={
        <>
          <Select value={year} onChange={(e) => setYear(e.target.value)} aria-label="Year" className="w-28">
            {YEARS.map((y) => <option key={y} value={String(y)}>{y}</option>)}
          </Select>
          <Button size="sm" icon={Plus} onClick={() => { setFormError(''); setEditing({ date: `${year}-01-01`, name: '', paid: true }); }}>Add holiday</Button>
        </>
      }
    >
      <p className="px-5 pb-3 pt-4 text-sm text-[var(--text-3)]">
        Off by default: no holidays are defined until you add them. A paid holiday is not deducted; an unpaid holiday is a day off without pay.
      </p>
      {error && <p role="alert" className="px-5 pt-2 text-sm text-[var(--danger)]">{error}</p>}
      <DataTable columns={columns} rows={rows} rowKey="id" loading={loading} pageSize={12} dense
        emptyTitle="No holidays" emptyDescription={`No holidays configured for ${year}.`} />

      <Modal isOpen={Boolean(editing)} onClose={() => setEditing(null)} title={editing?.id ? 'Edit holiday' : 'Add holiday'} size="sm" footer={
        <>
          <Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
          <Button type="submit" form="holiday-form" loading={saving}>Save</Button>
        </>
      }>
        {editing && (
          <form id="holiday-form" onSubmit={save} className="space-y-4">
            <div>
              <label className="field-label" htmlFor="hol-date">Date *</label>
              <Input id="hol-date" type="date" value={editing.date} onChange={(e) => setEditing({ ...editing, date: e.target.value })} required />
            </div>
            <div>
              <label className="field-label" htmlFor="hol-name">Name *</label>
              <Input id="hol-name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Diwali" required />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-[var(--text)]">Paid holiday</span>
              <Switch checked={editing.paid} onChange={(v) => setEditing({ ...editing, paid: v })} label="Paid holiday" />
            </div>
            {formError && <p role="alert" className="text-sm text-[var(--danger)]">{formError}</p>}
          </form>
        )}
      </Modal>
    </Card>
  );
}
