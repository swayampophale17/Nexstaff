/** Status dropdown of the Employees list: Active (default) | Inactive (only inactive) | On Leave (active, on approved leave today) | All. */
export function matchesStatusFilter(filter, status, onLeaveToday) {
  if (filter === 'All') return true;
  if (filter === 'Inactive') return status === 'Inactive';
  if (filter === 'On Leave') return status !== 'Inactive' && Boolean(onLeaveToday);
  return status === 'Active';
}
