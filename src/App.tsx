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
      setActiveView(STAFF_ROLES.has(user.role) ? 'admin' : 'customer');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      setAuthInitialMode('login');
      setAuthModalOpen(true);
    }
  };

  const handleBookQuote = (quote: QuoteOption, form: CalculatorFormState) => {
    setPendingBooking({ quote, form });
    if (user) {
      setActiveView(STAFF_ROLES.has(user.role) ? 'admin' : 'customer');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      setAuthInitialMode('register_individual');
      setAuthModalOpen(true);
    }
  };

  const handleAuthenticated = (authedUser: PublicUserProfile) => {
    setUser(authedUser);
    if (STAFF_ROLES.has(authedUser.role)) {
      setActiveView('admin');
    } else {
      setActiveView('customer');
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
  };

  return (
    <div className="min-h-screen flex flex-col bg-white text-slate-900">
      <Navbar
        user={user}
        activeView={activeView}
        onNavigateView={(view) => {
          setActiveView(view);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onScrollToSection={scrollToSection}
        onOpenAuth={() => {
          setAuthInitialMode('login');
          setAuthModalOpen(true);
        }}
        onLogout={handleLogout}
      />

      {activeView === 'public' && (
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
