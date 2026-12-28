import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/contexts/authStore';

interface ProtectedRouteProps {
  requiredPermission?: string;
}

export function ProtectedRoute({ requiredPermission }: ProtectedRouteProps) {
  const location = useLocation();
  const { accessToken, isInitialized, organizations, activeOrgId } = useAuthStore();

  if (!isInitialized) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-sm text-slate-400">
        Verifying session…
      </div>
    );
  }

  if (!accessToken) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (requiredPermission) {
    const activeOrg = organizations.find((o) => o.id === activeOrgId);
    const allowed =
      activeOrg?.role === 'SUPER_ADMIN' || activeOrg?.permissions.includes(requiredPermission);
    if (!allowed) {
      return <Navigate to="/unauthorized" replace />;
    }
  }

  return <Outlet />;
}
