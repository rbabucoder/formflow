import { NavLink, Outlet, useNavigate } from 'react-router';
import { useAuth } from '../auth';

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">F</span>
          FormFlow
        </div>
        <nav className="nav">
          <NavLink to="/forms">Forms</NavLink>
          <NavLink to="/responses">Responses</NavLink>
          <NavLink to="/webhooks">Webhooks</NavLink>
          <NavLink to="/domains">Domains</NavLink>
        </nav>
        <div className="sidebar-foot">
          <div className="user-name">{user?.name}</div>
          <div className="user-email">{user?.email}</div>
          <button
            className="btn btn-ghost btn-sm"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
          >
            Sign out
          </button>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}
