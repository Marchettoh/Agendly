import { lazy, Suspense, type ReactNode } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { DataProvider } from './contexts/DataContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { ToastProvider } from './contexts/ToastContext';
import { AppLayout } from './components/AppLayout';
import { SplashScreen } from './components/Logo';
import { PageLoader } from './components/ui/Spinner';
import { isFirebaseConfigured } from './lib/firebase';
import { ONBOARDING_KEY } from './pages/OnboardingPage';
import TodayPage from './pages/TodayPage';
import SetupRequiredPage from './pages/SetupRequiredPage';

const OnboardingPage = lazy(() => import('./pages/OnboardingPage'));
const AuthPage = lazy(() => import('./pages/AuthPage'));
const AgendaPage = lazy(() => import('./pages/AgendaPage'));
const SearchPage = lazy(() => import('./pages/SearchPage'));
const ItemDetailPage = lazy(() => import('./pages/ItemDetailPage'));
const ItemFormPage = lazy(() => import('./pages/ItemFormPage'));
const RemindersPage = lazy(() => import('./pages/RemindersPage'));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const AgendasPage = lazy(() => import('./pages/AgendasPage'));
const JoinAgendaPage = lazy(() => import('./pages/JoinAgendaPage'));
const TeamPage = lazy(() => import('./pages/TeamPage'));
const PresenzePage = lazy(() => import('./pages/PresenzePage'));
const PianoPage = lazy(() => import('./pages/PianoPage'));

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <SplashScreen />;
  if (!user) {
    const onboarded = localStorage.getItem(ONBOARDING_KEY) === '1';
    return <Navigate to={onboarded ? '/accedi' : '/benvenuto'} replace state={{ from: location.pathname + location.search }} />;
  }
  return <DataProvider>{children}</DataProvider>;
}

/**
 * iOS apre la web app dall'URL in cui è stata aggiunta alla Home: se era /benvenuto,
 * chi è già connesso (o ha già visto la presentazione) non deve rivederla a ogni avvio.
 */
function OnboardingGate() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <SplashScreen />;
  if (user) return <Navigate to="/oggi" replace />;
  // ?tour=1 arriva dal pulsante "Accedi" del sito vetrina: la presentazione si vede sempre prima del login
  const replay = (location.state as { replay?: boolean } | null)?.replay || new URLSearchParams(location.search).has('tour');
  if (!replay && localStorage.getItem(ONBOARDING_KEY) === '1') return <Navigate to="/accedi" replace />;
  return <OnboardingPage />;
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { loading } = useAuth();
  return loading ? <SplashScreen /> : <>{children}</>;
}

export default function App() {
  if (!isFirebaseConfigured) return <SetupRequiredPage />;
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <BrowserRouter>
            <ErrorBoundary>
            <Suspense fallback={<PageLoader />}>
              <Routes>
                <Route path="/benvenuto" element={<OnboardingGate />} />
                <Route path="/accedi" element={<PublicOnly><AuthPage /></PublicOnly>} />
                <Route path="/registrati" element={<PublicOnly><AuthPage /></PublicOnly>} />
                <Route
                  element={
                    <RequireAuth>
                      <AppLayout />
                    </RequireAuth>
                  }
                >
                  <Route index element={<Navigate to="/oggi" replace />} />
                  <Route path="oggi" element={<TodayPage />} />
                  <Route path="agenda" element={<AgendaPage />} />
                  <Route path="cerca" element={<SearchPage />} />
                  <Route path="nuovo" element={<ItemFormPage />} />
                  <Route path="voce/:id" element={<ItemDetailPage />} />
                  <Route path="voce/:id/modifica" element={<ItemFormPage />} />
                  <Route path="promemoria" element={<RemindersPage />} />
                  <Route path="notifiche" element={<NotificationsPage />} />
                  <Route path="impostazioni" element={<SettingsPage />} />
                  <Route path="agende" element={<AgendasPage />} />
                  <Route path="team" element={<TeamPage />} />
                  <Route path="presenze" element={<PresenzePage />} />
                  <Route path="piano" element={<PianoPage />} />
                  <Route path="unisciti/:code" element={<JoinAgendaPage />} />
                  <Route path="*" element={<NotFoundPage />} />
                </Route>
              </Routes>
            </Suspense>
            </ErrorBoundary>
          </BrowserRouter>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
