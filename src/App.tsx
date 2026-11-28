import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { CountryInfo, FacilityRecord, PublicUserProfile, QuoteOption, UserRole } from './types/logistics.ts';
import { apiRequest, setAuthToken } from './lib/api.ts';
import { Navbar } from './components/Navbar.tsx';
import { HeroAndTracking, type QuickQuoteTransfer } from './components/HeroAndTracking.tsx';
import { ShippingCalculator, type CalculatorFormState } from './components/ShippingCalculator.tsx';
import { ServicesAndCorridors } from './components/ServicesAndCorridors.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { CustomerPortal, type PrefilledBooking } from './components/CustomerPortal.tsx';
import { AdminDashboard } from './components/AdminDashboard.tsx';

const STAFF_ROLES = new Set<UserRole>([
  'super_admin',
  'operations_admin',
  'warehouse_staff',
  'collection_courier',
  'delivery_driver',
  'customer_support',
  'finance_officer',
]);

export default function App() {
  const [countries, setCountries] = useState<CountryInfo[]>([]);
  const [facilities, setFacilities] = useState<FacilityRecord[]>([]);
  const [user, setUser] = useState<PublicUserProfile | null>(null);
  const [activeView, setActiveView] = useState<'public' | 'customer' | 'admin'>('public');
  const [pathname, setPathname] = useState(() => window.location.pathname);

  const navigateToPath = (path: string, replace = false) => {
    if (window.location.pathname !== path) {
      if (replace) window.history.replaceState({}, '', path);
      else window.history.pushState({}, '', path);
    }
    setPathname(path);
  };

  useEffect(() => {
    const handlePopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const adminPaths = [
    '/admin', '/admin/dashboard', '/admin/shipments', '/admin/tracking',
    '/admin/customers', '/admin/staff', '/admin/operations', '/admin/warehouses',
    '/admin/pickups', '/admin/reports', '/admin/settings',
  ];
  const staffPaths = ['/staff', '/staff/shipments', '/staff/tracking', '/staff/profile'];
  const customerPaths = [
    '/account', '/account/shipments', '/account/create-shipment',
    '/account/pickups', '/account/profile', '/account/notifications',
  ];
  const adminRoute = adminPaths.includes(pathname);
  const staffRoute = staffPaths.includes(pathname);
  const customerRoute = customerPaths.includes(pathname) || /^\/account\/shipments\/[^/]+$/.test(pathname);
  const authRoute = ['/login', '/register', '/forgot-password', '/reset-password', '/verify-email'].includes(pathname);
  const knownPublicRoute = [
    '/', '/about', '/services', '/services/international-shipping',
    '/services/domestic-shipping', '/services/express-delivery',
    '/shipping-rates', '/track', '/contact', '/faq', '/terms', '/privacy',
  ].includes(pathname) || /^\/track\/[^/]+$/.test(pathname);
  const knownRoute = knownPublicRoute || authRoute || adminRoute || staffRoute || customerRoute;
  const isAdminUser = !!user && (user.role === 'super_admin' || user.role === 'operations_admin');

  useEffect(() => {
    if (authRoute) {
      setAuthInitialMode(pathname === '/register' ? 'register_individual' : 'login');
      setAuthModalOpen(true);
      return;
    }
    if ((adminRoute || staffRoute || customerRoute) && !user) {
      setAuthInitialMode('login');
      setAuthModalOpen(true);
      return;
    }
    if (adminRoute && user && !isAdminUser) {
      navigateToPath(user.role === 'customer' ? '/account' : '/staff', true);
      return;
    }
    if (staffRoute && user && !STAFF_ROLES.has(user.role)) {
      navigateToPath('/login', true);
      return;
    }
    if (customerRoute && user && user.role !== 'customer') {
      navigateToPath(isAdminUser ? '/admin' : '/staff', true);
      return;
    }
    if (adminRoute && isAdminUser) setActiveView('admin');
    else if (staffRoute && user && STAFF_ROLES.has(user.role)) setActiveView('admin');
    else if (customerRoute && user?.role === 'customer') setActiveView('customer');
    else if (knownPublicRoute) setActiveView('public');
  }, [pathname, user]);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authInitialMode, setAuthInitialMode] = useState<
    'login' | 'register_individual' | 'register_business' | 'admin_setup'
  >('login');

  const [transferQuote, setTransferQuote] = useState<QuickQuoteTransfer | null>(null);
  const [pendingBooking, setPendingBooking] = useState<PrefilledBooking | null>(null);
  const [legalModal, setLegalModal] = useState<'privacy' | 'terms' | null>(null);
  const [cookieConsentDismissed, setCookieConsentDismissed] = useState(false);

  useEffect(() => {
    apiRequest<{ countries: CountryInfo[]; facilities: FacilityRecord[] }>('/api/meta')
      .then((res) => {
        setCountries(res.countries);
        setFacilities(res.facilities || []);
      })
      .catch((err) => console.error('Failed to load metadata:', err));
  }, []);

  const scrollToSection = (sectionId: string) => {
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleQuickQuoteSubmit = (payload: QuickQuoteTransfer) => {
    setTransferQuote({ ...payload });
    scrollToSection('calculator');
  };

  const handleSelectCorridor = (originCode: string, destCode: string) => {
    setTransferQuote({
      originCountry: originCode,
      destinationCountry: destCode,
      packageCategory: 'E-commerce Retail Goods',
    });
    scrollToSection('calculator');
  };

  const handleStartShipAction = () => {
    if (user) {
      if (user.role === 'super_admin' || user.role === 'operations_admin') {
        setActiveView('admin');
        navigateToPath('/admin');
      } else if (STAFF_ROLES.has(user.role)) {
        setActiveView('admin');
        navigateToPath('/staff');
      } else {
        setActiveView('customer');
        navigateToPath('/account');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      setAuthInitialMode('login');
      setAuthModalOpen(true);
    }
  };

  const handleBookQuote = (quote: QuoteOption, form: CalculatorFormState) => {
    setPendingBooking({ quote, form });
    if (user) {
      if (user.role === 'super_admin' || user.role === 'operations_admin') {
        setActiveView('admin');
        navigateToPath('/admin');
      } else if (STAFF_ROLES.has(user.role)) {
        setActiveView('admin');
        navigateToPath('/staff');
      } else {
        setActiveView('customer');
        navigateToPath('/account');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      setAuthInitialMode('register_individual');
      setAuthModalOpen(true);
    }
  };

  const handleAuthenticated = (authedUser: PublicUserProfile) => {
    setUser(authedUser);
    if (authedUser.role === 'super_admin' || authedUser.role === 'operations_admin') {
      setActiveView('admin');
      navigateToPath('/admin');
    } else if (STAFF_ROLES.has(authedUser.role)) {
      setActiveView('admin');
      navigateToPath('/staff');
    } else {
      setActiveView('customer');
      navigateToPath('/account');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network/expiry errors during local cleanup
    }
    setAuthToken(null);
    setUser(null);
    setPendingBooking(null);
    setActiveView('public');
    navigateToPath('/');
  };

  return (
    <div className="min-h-screen flex flex-col bg-white text-slate-900">
      <Navbar
        user={user}
        activeView={activeView}
        onNavigateView={(view) => {
          setActiveView(view);
          navigateToPath(view === 'admin'
            ? (isAdminUser ? '/admin' : '/staff')
            : view === 'customer' ? '/account' : '/');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onScrollToSection={scrollToSection}
        onOpenAuth={() => {
          setAuthInitialMode('login');
          setAuthModalOpen(true);
        }}
        onLogout={handleLogout}
      />

      {!knownRoute && (
        <main className="flex-1 min-h-[60vh] flex items-center justify-center px-6">
          <section className="max-w-xl text-center">
            <p className="text-sm font-semibold tracking-widest text-[#EA580C]">404 · PAGE NOT FOUND</p>
            <h1 className="mt-3 text-3xl font-bold text-[#0B1F3A]">This page does not exist</h1>
            <p className="mt-3 text-slate-600">Check the address or return to the NINECARGO homepage.</p>
            <button type="button" onClick={() => navigateToPath('/')} className="mt-6 rounded-md bg-[#EA580C] px-5 py-3 text-sm font-semibold text-white">Back to homepage</button>
          </section>
        </main>
      )}

      {activeView === 'public' && knownRoute && (
        <main className="flex-1">
          <HeroAndTracking
            countries={countries}
            facilities={facilities}
            onQuickQuoteSubmit={handleQuickQuoteSubmit}
            onStartShipAction={handleStartShipAction}
          />
          <ShippingCalculator
            countries={countries}
            transferQuote={transferQuote}
            onBookQuote={handleBookQuote}
          />
          <ServicesAndCorridors
            countries={countries}
            onSelectCorridor={handleSelectCorridor}
            onOpenBusinessRegister={() => {
              setAuthInitialMode('register_business');
              setAuthModalOpen(true);
            }}
            onOpenLegalModal={(doc) => setLegalModal(doc)}
          />
          {pathname !== '/' && (
            <section className="mx-auto my-10 max-w-5xl px-6 py-8 border-t border-slate-200">
              <p className="text-xs font-semibold uppercase tracking-widest text-[#EA580C]">NINECARGO</p>
              <h1 className="mt-2 text-2xl font-bold text-[#0B1F3A]">
                {pathname.startsWith('/track') ? 'Shipment Tracking'
                  : pathname.startsWith('/services') ? 'Courier Services'
                  : pathname === '/shipping-rates' ? 'Shipping Rates'
                  : pathname === '/about' ? 'About NINECARGO'
                  : pathname === '/contact' ? 'Contact NINECARGO'
                  : pathname === '/faq' ? 'Frequently Asked Questions'
                  : pathname === '/terms' ? 'Terms & Conditions'
                  : pathname === '/privacy' ? 'Privacy Policy'
                  : 'NINECARGO'}
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">
                {pathname.startsWith('/track') ? 'Use the shipment tracking form above to look up the latest available shipment status.'
                  : pathname.startsWith('/services') ? 'Explore our shipping options, international corridors, and logistics services in the services section above.'
                  : pathname === '/shipping-rates' ? 'Use the shipping calculator above to estimate a shipment quote based on your route and package details.'
                  : pathname === '/about' ? 'NINECARGO provides international courier and parcel logistics services with shipment visibility from collection through delivery.'
                  : pathname === '/contact' ? 'For shipment assistance, use the support and contact options available in the page above.'
                  : pathname === '/faq' ? 'For common shipping questions, review the service information and shipment guidance on this page.'
                  : pathname === '/terms' ? 'Terms governing shipment acceptance, carriage, customs declarations, and delivery are available in the legal information dialog.'
                  : pathname === '/privacy' ? 'Our privacy information explains how shipment and account data is handled. Open the privacy policy from the page footer controls.'
                  : ''}
              </p>
            </section>
          )}
        </main>
      )}

      {activeView === 'customer' && user && (
        <CustomerPortal
          user={user}
          countries={countries}
          prefilledBooking={pendingBooking}
          onClearPrefill={() => setPendingBooking(null)}
          onUserUpdated={setUser}
          onBackToPublic={() => setActiveView('public')}
        />
      )}

      {activeView === 'admin' && user && STAFF_ROLES.has(user.role) && (
        <AdminDashboard
          user={user}
          onBackToPublic={() => setActiveView('public')}
        />
      )}

      <AuthModal
        open={authModalOpen}
        initialMode={authInitialMode}
        countries={countries}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />

      {legalModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-xl bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden"
          >
            <div className="px-6 py-4 bg-[#0B1F3A] text-white flex items-center justify-between">
              <h2 className="text-base font-display font-bold">
                {legalModal === 'privacy'
                  ? 'Privacy Policy & GDPR Data Controls'
                  : 'Terms & Conditions of International Carriage'}
              </h2>
              <button
                type="button"
                onClick={() => setLegalModal(null)}
                aria-label="Close legal dialog"
                className="p-1 text-slate-300 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 text-sm text-slate-600 space-y-3 max-h-[70vh] overflow-y-auto leading-relaxed">
              {legalModal === 'privacy' ? (
                <>
                  <p>
                    NINECARGO International Courier B.V. (https://ninecargo.com) processes shipper, consignee, and customs declaration data strictly to fulfill international parcel transport, customs clearance, and regulatory compliance obligations (GDPR Article 6(1)(b) and 6(1)(c)).
                  </p>
                  <p>
                    Authenticated users may export their personal records in machine-readable JSON format directly from the Customer Portal under Delivery Prefs & GDPR. Session tokens are retained strictly in volatile browser memory and cleared on sign-out.
                  </p>
                </>
              ) : (
                <>
                  <p>
                    All international air and maritime shipments are subject to the Montreal Convention, Hague-Visby Rules, IATA Dangerous Goods Regulations, and applicable EU, US CBP, CBSA, and destination customs laws.
                  </p>
                  <p>
                    Shippers are responsible for accurate HS tariff classification, declared customs values, and verifying goods are not prohibited under origin or destination export controls.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {!cookieConsentDismissed && activeView === 'public' && (
        <div className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-40 bg-[#0B1F3A] text-white border border-white/15 rounded-lg p-4 shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <p className="text-slate-200 leading-snug">
            Essential session security and GDPR privacy controls are active. No third-party ad trackers are loaded.
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setLegalModal('privacy')}
              className="underline text-slate-300 hover:text-white cursor-pointer"
            >
              Policy
            </button>
            <button
              type="button"
              onClick={() => setCookieConsentDismissed(true)}
              className="px-3 py-1.5 font-semibold bg-[#EA580C] hover:bg-[#C2410C] text-white rounded cursor-pointer"
            >
              Accept
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
