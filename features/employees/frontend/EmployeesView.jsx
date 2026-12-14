import React, { useState, useMemo, useRef, useLayoutEffect, useEffect } from 'react';
import { loadListState, saveListState } from '../../../src/hooks/useScrollReset';
import { useApp } from '../../../src/AppContext';
import { PageHeader, Button, Input, Select, StatusBadge, Badge, Modal, DataTable, Avatar } from '../../../src/components/Common';
import { UserPlus, AlertTriangle } from 'lucide-react';
import { formatDate } from '../../../src/utils/formatters';
import { useLicense } from '../../../src/hooks/useLicense';
import { matchesStatusFilter } from '../../../src/utils/employeeFilters';

export function EmployeesView() {
  const { employees, addEmployee, setSelectedEmployeeId, setActiveView, todaySummary } = useApp();
  const { hasFeature } = useLicense();
  const savedF = loadListState('employees:filters');
  const [statusFilter, setStatusFilter] = useState('Active'); // Active | Inactive | On Leave | All
  useLayoutEffect(() => { if (savedF?.statusFilter) setStatusFilter(savedF.statusFilter); }, []); // restore remembered filter before paint
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [setupOnly, setSetupOnly] = useState(savedF?.setupOnly ?? false);
  // Filter changes re-render the list; keep the page where it was (nearest scrollable ancestor)
  const rootRef = useRef(null);
  const savedScroll = useRef(null);
  const scroller = () => {
    for (let el = rootRef.current?.parentElement; el; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return el;
    }
    return document.scrollingElement;
  };
  const keepScroll = (fn) => {
    const el = scroller();
    savedScroll.current = el ? { el, top: el.scrollTop } : null;
    fn();
  };
  useLayoutEffect(() => {
    if (savedScroll.current) { savedScroll.current.el.scrollTop = savedScroll.current.top; savedScroll.current = null; }
  });
  const [typeFilter, setTypeFilter] = useState(savedF?.typeFilter ?? 'all');
  useEffect(() => { saveListState('employees:filters', { statusFilter, setupOnly, typeFilter }); }, [statusFilter, setupOnly, typeFilter]);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const emptyForm = {
    employeeId: '',
    name: '',
    department: 'General',
    designation: 'Sales Representative',
    employee_type: 'Staff',
    phone: '',
    salary: 30000
  };
  const [formData, setFormData] = useState(emptyForm);

  const statusOf = (emp) => emp.status || 'Active';
  const typeOf = (emp) => emp.employee_type || 'Staff';
  // Same definition as the dashboard headcount: active people; payroll skips owners
  const needsSetupCount = employees.filter(emp => Number(emp.needs_setup) === 1 && typeOf(emp) !== 'Owner' && statusOf(emp) === 'Active').length;
  // "On Leave": active employees on approved leave today (from the server roster)
  const onLeaveIds = useMemo(() => new Set((todaySummary?.people?.leave || []).map(p => p.id)), [todaySummary]);
  const rows = useMemo(() => employees
    .filter(emp =>
      matchesStatusFilter(statusFilter, statusOf(emp), onLeaveIds.has(emp.id)) &&
      (typeFilter === 'all' || typeOf(emp) === typeFilter) &&
      (!setupOnly || (Number(emp.needs_setup) === 1 && typeOf(emp) !== 'Owner' && statusOf(emp) === 'Active'))
    )
    .map(emp => ({
      ...emp,
      code: emp.employeeId || emp.employee_code || `EMP${emp.id}`,
      joined: emp.joiningDate || emp.joining_date || '',
      statusText: statusOf(emp),
      typeText: typeOf(emp),
    })), [employees, onLeaveIds, statusFilter, typeFilter, setupOnly]);

  const closeAddModal = () => {
    setIsAddModalOpen(false);
    setFormError('');
  };

  const handleAddSubmit = async (e) => {
    e.preventDefault();
    if (!formData.name.trim()) return;

    // Convert salary input to INTEGER Paise (₹1 = 100 Paise)
    const salPaise = Math.round((Number(formData.salary) || 0) * 100);

    setSubmitting(true);
    setFormError('');
    try {
      await addEmployee({
        ...formData,
        employeeId: formData.employeeId.trim(),
        salary: salPaise,
        current_salary: salPaise
      });
      setIsAddModalOpen(false);
      setFormData(emptyForm);
    } catch (err) {
      setFormError(err.message || 'Failed to save employee.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEmployeeClick = (emp) => {
    setSelectedEmployeeId(emp.employeeId || emp.employee_code || emp.id);
    setActiveView('employee-profile');
  };

  const columns = [
    {
      key: 'name', header: 'Employee', sortable: true,
      render: (e) => (
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={e.name} size={32} />
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-medium text-[var(--text)]">{e.name}</span>
              {Number(e.needs_setup) === 1 && e.typeText !== 'Owner' && <Badge tone="warning" size="sm">Needs setup</Badge>}
            </div>
            <div className="truncate text-xs text-[var(--text-3)]">{e.phone || ''}</div>
          </div>
        </div>
      ),
      csv: (e) => e.name,
    },
    { key: 'code', header: 'Code', sortable: true, render: (e) => <span className="whitespace-nowrap">{e.code}</span> },
    { key: 'designation', header: 'Designation', sortable: true },
    {
      key: 'typeText', header: 'Type', sortable: true,
      render: (e) => <Badge tone={e.typeText === 'Owner' ? 'info' : e.typeText === 'Admin' ? 'warning' : 'neutral'} size="sm">{e.typeText}</Badge>,
    },
    { key: 'joined', header: 'Joined', sortable: true, render: (e) => <span className="whitespace-nowrap">{formatDate(e.joined, { fallback: e.joined || '—' })}</span> },
    { key: 'statusText', header: 'Status', sortable: true, render: (e) => <StatusBadge status={e.statusText} size="sm" /> },
  ];

  const toolbar = (
    <>
      <Select value={statusFilter} onChange={(e) => keepScroll(() => setStatusFilter(e.target.value))} aria-label="Filter by status" className="w-36">
        <option value="Active">Active</option>
        <option value="Inactive">Inactive</option>
        {hasFeature('leave') && <option value="On Leave">On Leave</option>}
        <option value="All">All</option>
      </Select>
      <Select value={typeFilter} onChange={(e) => keepScroll(() => setTypeFilter(e.target.value))} aria-label="Filter by type" className="w-32">
        <option value="all">All types</option>
        <option value="Staff">Staff</option>
        <option value="Owner">Owner</option>
        <option value="Admin">Admin</option>
      </Select>
      <label className="flex cursor-pointer select-none items-center gap-2 whitespace-nowrap text-[13px] text-[var(--text-2)]">
        <input type="checkbox" checked={setupOnly} onChange={(e) => keepScroll(() => setSetupOnly(e.target.checked))} />
        <span>Needs setup{needsSetupCount > 0 ? ` (${needsSetupCount})` : ''}</span>
      </label>
    </>
  );

  const label = (t) => <label className="field-label">{t}</label>;
  const set = (k) => (e) => setFormData({ ...formData, [k]: e.target.value });

  return (
    <div ref={rootRef} className="min-w-0 space-y-6 pb-10">
      <PageHeader
        title="Employees"
        subtitle="Workforce profiles, employment details and current compensation."
        actions={<Button icon={UserPlus} onClick={() => setIsAddModalOpen(true)}>Add Employee</Button>}
      />

      {needsSetupCount > 0 && (
        <div role="status" className="flex min-h-[52px] items-center gap-3 rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)] px-4 py-2.5 text-[13px] text-[var(--text)]">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--warning)]" />
          <span className="min-w-0 flex-1">
            <strong>{needsSetupCount} {needsSetupCount === 1 ? 'employee' : 'employees'}</strong> imported from machine need salary &amp; details.
            They are skipped in payroll until a salary is saved.
          </span>
          <Button size="sm" variant={setupOnly ? 'primary' : 'secondary'} aria-pressed={setupOnly} className="min-w-[150px] shrink-0" onClick={() => keepScroll(() => setSetupOnly(true))}>
            {setupOnly ? 'Showing only these' : 'Show them'}
          </Button>
        </div>
      )}

      <DataTable
        columns={columns}
        rows={rows}
        rowKey="id"
        onRowClick={handleEmployeeClick}
        searchable
        searchPlaceholder="Search employees..."
        toolbar={toolbar}
        exportName="employees"
        pageSize={15}
        memoryKey="employees:table"
        countLabel="employees"
        countTotal={employees.length}
        minBodyHeight={15 * 48 + 44}
        defaultSort={{ key: 'name', dir: 'asc' }}
        emptyTitle="No employees found"
        emptyDescription="Adjust the filters or add a new employee."
      />

      <Modal
        isOpen={isAddModalOpen}
        onClose={closeAddModal}
        title="Add New Employee"
        footer={(
          <>
            <Button variant="secondary" onClick={closeAddModal}>Cancel</Button>
            <Button type="submit" form="add-employee-form" loading={submitting}>{submitting ? 'Saving...' : 'Save Employee'}</Button>
          </>
        )}
      >
        <form id="add-employee-form" onSubmit={handleAddSubmit} className="space-y-4">
          {formError && (
            <div role="alert" className="rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] p-3 text-[13px] font-medium text-[var(--danger)]">
              {formError}
            </div>
          )}
          <div>
            {label('Full Name')}
            <Input value={formData.name} onChange={set('name')} placeholder="e.g. Ramesh Kulkarni" required />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              {label('Employee ID (Optional)')}
              <Input value={formData.employeeId} onChange={set('employeeId')} placeholder="Auto-generated if empty" />
            </div>
            <div>
              {label('Department')}
              <Select value="General" onChange={set('department')}>
                <option value="General">General</option>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              {label('Designation')}
              <Input value={formData.designation} onChange={set('designation')} required />
            </div>
            <div>
              {label('Monthly Salary (₹)')}
              <Input type="number" value={formData.salary} onChange={set('salary')} placeholder="30000" required />
            </div>
          </div>
          <div>
            {label('Type')}
            <Select value={formData.employee_type} onChange={set('employee_type')}>
              <option value="Staff">Staff</option>
              <option value="Owner">Owner</option>
              <option value="Admin">Admin</option>
            </Select>
            <p className="field-hint">Owner: full attendance tracking, excluded from payroll.</p>
          </div>
          <div>
            {label('Phone Number')}
            <Input value={formData.phone} onChange={set('phone')} placeholder="+91 98230 00000" />
          </div>
        </form>
      </Modal>
    </div>
  );
}
