import type { AppointmentStatus } from '../../types';

const label: Record<AppointmentStatus, string> = {
  PENDING: 'Pending', CONFIRMED: 'Confirmed', IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed', CANCELLED: 'Cancelled', NO_SHOW: 'No show',
};

export function AppointmentStatusLabel({ status }: { status: AppointmentStatus }) {
  return <span className="appointment-status" data-status={status}>{label[status] ?? status}</span>;
}
