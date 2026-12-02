import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import type { User } from 'firebase/auth';
import {
  initFirebaseAuth,
  logoutFirebase,
  subscribeAuthState,
} from './auth/firebase';
import { AdminPage } from './pages/AdminPage';
import { LoginPage } from './pages/LoginPage';
import { VisitorPage } from './pages/VisitorPage';

function ProtectedAdminRoute() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseEnabled, setFirebaseEnabled] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [demoMode, setDemoMode] = useState(false);

  useEffect(() => {
    let unsubscribe = () => {};
    let mounted = true;

    initFirebaseAuth()
      .then((state) => {
        if (!mounted) return;
        setFirebaseEnabled(state.enabled);
        if (state.enabled) {
          unsubscribe = subscribeAuthState((nextUser) => {
            if (!mounted) return;
            setUser(nextUser);
            setAuthReady(true);
          });
        } else {
          setAuthReady(true);
        }
      })
      .catch(() => {
        if (mounted) setAuthReady(true);
      });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm font-medium text-slate-500">
        Initializing authentication…
      </div>
    );
  }

  const isAuthenticated = firebaseEnabled ? Boolean(user) : demoMode;

  if (!isAuthenticated) {
    return (
      <LoginPage
        firebaseEnabled={firebaseEnabled}
        onDemoAccess={() => setDemoMode(true)}
      />
    );
  }

  const handleLogout = async () => {
    if (firebaseEnabled) {
      await logoutFirebase();
    } else {
      setDemoMode(false);
    }
  };

  return (
    <AdminPage
      userEmail={user?.email || (demoMode ? 'local-preview@rewe-digital.es' : null)}
      onLogout={handleLogout}
    />
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<ProtectedAdminRoute />} />
        <Route path="/visit/:token" element={<VisitorPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
