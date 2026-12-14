import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Activity, ArrowUpRight, Bell, CalendarDays, ClipboardList, FileText, LayoutDashboard, LogOut, Menu, Pill, Search, Settings, ShieldCheck, Users, X, ChartNoAxesCombined } from 'lucide-react';
import { Avatar } from '../common/Avatar';
import { useAuth } from '../../context/AuthContext';
import { useSocket } from '../../context/SocketContext';
import type { UserRole } from '../../types';

const workspaces = {
  PATIENT: {
    label: 'Patient workspace',
    links: [
      ['/patient/dashboard', 'Overview', LayoutDashboard],
      ['/patient/appointments', 'Appointments', CalendarDays],
      ['/doctors', 'Find a doctor', Search],
      ['/patient/records', 'Medical records', FileText],
      ['/patient/prescriptions', 'Prescriptions', Pill],
      ['/patient/follow-ups', 'Follow-up care', ClipboardList],
      ['/patient/profile', 'Settings', Settings],
    ],
  },
  DOCTOR: {
    label: 'Clinical workspace',
    links: [
      ['/doctor/dashboard', 'Overview', LayoutDashboard],
      ['/doctor/calendar', 'Schedule', CalendarDays],
      ['/doctor/patients', 'Patients', Users],
      ['/doctor/prescriptions', 'Prescriptions', Pill],
      ['/doctor/availability', 'Availability', ClipboardList],
      ['/doctor/profile', 'Professional profile', Settings],
    ],
  },
  ADMIN: {
    label: 'Operations workspace',
    links: [
      ['/admin/overview', 'Overview', LayoutDashboard],
      ['/admin/verification', 'Doctor verification', ShieldCheck],
      ['/admin/users', 'Users', Users],
      ['/admin/appointments', 'Appointments', CalendarDays],
      ['/admin/analytics', 'Analytics', ChartNoAxesCombined],
      ['/admin/audit-logs', 'Audit log', FileText],
    ],
  },
} as const;

export function Brand() {
  return <Link to="/" className="brand"><span className="brand-mark"><Activity size={20} aria-hidden /></span>MediConnect</Link>;
}

function WorkspaceLinks({ role, close }: { role: UserRole; close?: () => void }) {
  return (
    <nav aria-label={workspaces[role].label} className="workspace-links">
      {workspaces[role].links.map(([to, label, Icon]) => (
        <NavLink to={to} key={to} onClick={close}><Icon size={17} aria-hidden />{label}</NavLink>
      ))}
    </nav>
  );
}

export function WorkspaceSidebar({ role }: { role: UserRole }) {
  return (
    <aside className="workspace-sidebar">
      <div className="workspace-caption">{workspaces[role].label}</div>
      <WorkspaceLinks role={role} />
      <Link className="workspace-home" to="/">Public website <ArrowUpRight size={15} aria-hidden /></Link>
    </aside>
  );
}

const publicLinks = [['/doctors', 'Find a doctor'], ['/how-it-works', 'How it works'], ['/about', 'About']] as const;
type Panel = 'navigation' | 'notifications' | 'account';

export function Navbar({ workspace }: { workspace: boolean }) {
  const { user, logout, switchDemoUser, demoEnabled } = useAuth();
  const { notifications, unreadCount, markAsRead, markAllAsRead } = useSocket();
  const [panel, setPanel] = useState<Panel | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const toggle = (next: Panel) => setPanel(panel === next ? null : next);
  const close = () => setPanel(null);

  useEffect(() => { setPanel(null); }, [location.key]);
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && panel) {
        document.getElementById(`header-toggle-${panel}`)?.focus();
        setPanel(null);
      }
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [panel]);

  return (
    <header className={`site-header ${workspace ? 'site-header-workspace' : ''}`}>
      <div className="site-header-inner" onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      }}>
        <Brand />
        {workspace && user ? (
          <span className="header-workspace-label">{workspaces[user.role].label}</span>
        ) : (
          <nav className="public-nav" aria-label="Main navigation">
            {publicLinks.map(([to, label]) => <NavLink key={to} to={to}>{label}</NavLink>)}
          </nav>
        )}
        <div className="header-actions">
          {!user && (
            <>
              <Link className="btn btn-ghost header-login" to="/auth?mode=login">Sign in</Link>
              <Link className="btn btn-primary" to="/auth?mode=register">Create account</Link>
            </>
          )}
          {user && (
            <>
              {!workspace && <Link className="btn btn-secondary header-login" to={workspaces[user.role].links[0][0]}>Workspace</Link>}
              <button type="button" className="icon-button" id="header-toggle-notifications" aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'} aria-expanded={panel === 'notifications'} aria-controls={panel === 'notifications' ? 'header-notifications' : undefined} onClick={() => toggle('notifications')}>
                <Bell size={19} aria-hidden />{unreadCount > 0 && <span className="notification-dot" />}
              </button>
            </>
          )}
          {(user || demoEnabled) && (
            <button type="button" id="header-toggle-account" className="account-button" aria-label={user ? 'Account' : 'Demo accounts'} aria-expanded={panel === 'account'} aria-controls={panel === 'account' ? 'header-account' : undefined} onClick={() => toggle('account')}>
              {user ? <Avatar src={user.avatar} alt={user.name} className="account-avatar" /> : 'Demo'}
            </button>
          )}
          <button type="button" id="header-toggle-navigation" className="icon-button mobile-nav-toggle" aria-label="Navigation" aria-expanded={panel === 'navigation'} aria-controls={panel === 'navigation' ? 'header-navigation' : undefined} onClick={() => toggle('navigation')}>
            {panel === 'navigation' ? <X size={20} aria-hidden /> : <Menu size={20} aria-hidden />}
          </button>
        </div>
        {panel === 'navigation' && (
          <div className="header-panel mobile-navigation" id="header-navigation">
            {workspace && user ? <WorkspaceLinks role={user.role} close={close} /> : (
              <nav className="workspace-links" aria-label="Main navigation">
                {publicLinks.map(([to, label]) => <NavLink key={to} to={to} onClick={close}>{label}</NavLink>)}
                {user ? <Link to={workspaces[user.role].links[0][0]}>Workspace</Link> : <Link to="/auth?mode=login">Sign in</Link>}
              </nav>
            )}
          </div>
        )}
        {panel === 'account' && (
          <section className="header-panel account-panel" id="header-account" aria-label="Account">
            {user && (
              <>
                <div className="panel-heading"><strong>{user.name}</strong><span>{workspaces[user.role].label}</span></div>
                {user.role !== 'ADMIN' && <Link className="panel-action" to={user.role === 'PATIENT' ? '/patient/profile' : '/doctor/profile'}>Workspace settings</Link>}
                <button className="panel-action" onClick={async () => { await logout(); navigate('/'); }}><LogOut size={16} aria-hidden /> Sign out</button>
              </>
            )}
            {demoEnabled && (Object.keys(workspaces) as UserRole[]).map((role) => (
              <button key={role} className="panel-action" onClick={async () => {
                close();
                if (await switchDemoUser(role)) navigate(workspaces[role].links[0][0]);
              }}>Open {workspaces[role].label.toLowerCase()} demo</button>
            ))}
          </section>
        )}
        {panel === 'notifications' && user && (
          <section className="header-panel notification-panel" aria-label="Notifications" id="header-notifications">
            <div className="panel-heading panel-heading-row"><strong>Notifications</strong>
              {unreadCount > 0 && <button className="text-link" onClick={() => void markAllAsRead()}>Mark all read</button>}
            </div>
            {notifications.length === 0 && <p className="panel-empty">You have no notifications yet.</p>}
            <ul>{notifications.map((notification) => (
              <li key={notification.id}><button className={`notification-item ${notification.isRead ? '' : 'notification-unread'}`} onClick={() => {
                if (!notification.isRead) void markAsRead(notification.id);
                if (notification.link) navigate(notification.link);
              }}><strong>{notification.title}</strong><span>{notification.message}</span></button></li>
            ))}</ul>
          </section>
        )}
      </div>
    </header>
  );
}
