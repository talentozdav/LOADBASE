import { useState } from 'react';
import { Menu, X } from 'lucide-react';
import type { PublicUserProfile, UserRole } from '../types/logistics.ts';

interface NavbarProps {
  user: PublicUserProfile | null;
  activeView: 'public' | 'customer' | 'admin';
  onNavigateView: (view: 'public' | 'customer' | 'admin') => void;
  onScrollToSection: (sectionId: string) => void;
  onOpenAuth: () => void;
  onLogout: () => void;
}

const STAFF_ROLES = new Set<UserRole>([
  'super_admin',
  'operations_admin',
  'warehouse_staff',
  'collection_courier',
  'delivery_driver',
  'customer_support',
  'finance_officer',
]);

function getPortalLabel(role: UserRole): string {
  switch (role) {
    case 'warehouse_staff':
      return 'Warehouse Console';
    case 'collection_courier':
      return 'Courier Run Sheet';
    case 'delivery_driver':
      return 'Driver Delivery App';
    case 'customer_support':
      return 'Support Desk';
    case 'finance_officer':
      return 'Finance Ledger';
    case 'operations_admin':
    case 'super_admin':
      return 'Operations Portal';
    default:
      return 'Customer Portal';
  }
}

export function Navbar({
  user,
  activeView,
  onNavigateView,
  onScrollToSection,
  onOpenAuth,
  onLogout,
}: NavbarProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const isStaff = user ? STAFF_ROLES.has(user.role) : false;

  const handleLink = (sectionId: string) => {
    setMobileOpen(false);
    if (activeView !== 'public') {
      onNavigateView('public');
      setTimeout(() => onScrollToSection(sectionId), 60);
    } else {
      onScrollToSection(sectionId);
    }
  };

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-sm border-b border-slate-200">
      <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Original Brand Mark + Single-Line Wordmark */}
        <button
          type="button"
          onClick={() => {
            onNavigateView('public');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="inline-flex items-center gap-2.5 text-lg font-display font-bold tracking-tight text-[#0B1F3A] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] rounded"
        >
          <svg
            width="30"
            height="30"
            viewBox="0 0 30 30"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <rect x="2" y="2" width="26" height="26" rx="5" fill="#0B1F3A" />
            <path d="M8 9H13.5V19H22V22H8V9Z" fill="#FFFFFF" />
            <path d="M16 9H22V15" stroke="#EA580C" strokeWidth="2.4" strokeLinecap="square" />
            <path d="M15.5 15.5L21.5 9.5" stroke="#EA580C" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
          <span className="tracking-tight font-extrabold">LOADBAZE</span>
        </button>

        {/* Zone 2: Concise single-line navigation links */}
        <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-slate-600" aria-label="Main navigation">
          <button
            type="button"
            onClick={() => handleLink('track')}
            className="hover:text-[#0B1F3A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Track
          </button>
          <button
            type="button"
            onClick={() => handleLink('calculator')}
            className="hover:text-[#0B1F3A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Ship & Quote
          </button>
          <button
            type="button"
            onClick={() => handleLink('services')}
            className="hover:text-[#0B1F3A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Services
          </button>
          <button
            type="button"
            onClick={() => handleLink('facilities')}
            className="hover:text-[#0B1F3A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Locations
          </button>
          <button
            type="button"
            onClick={() => handleLink('business')}
            className="hover:text-[#0B1F3A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Business
          </button>
        </nav>

        {/* Zone 3: Primary Action Zone */}
        <div className="hidden md:flex items-center gap-4 shrink-0">
          {user ? (
            <>
              <button
                type="button"
                onClick={() => onNavigateView(isStaff ? 'admin' : 'customer')}
                className={`text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeView !== 'public'
                    ? 'text-[#1D4ED8] underline underline-offset-4'
                    : 'text-slate-700 hover:text-[#0B1F3A]'
                }`}
              >
                {getPortalLabel(user.role)}
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="text-sm font-medium text-slate-500 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Sign Out
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="text-sm font-medium text-slate-700 hover:text-[#0B1F3A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (user && !isStaff) {
                onNavigateView('customer');
              } else {
                handleLink('calculator');
              }
            }}
            className="px-4 py-2 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#EA580C]"
          >
            Ship a Package
          </button>
        </div>

        {/* Mobile Menu Trigger */}
        <button
          type="button"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
          className="lg:hidden p-2 text-slate-700 hover:text-[#0B1F3A] rounded-md cursor-pointer"
        >
          {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="lg:hidden border-t border-slate-200 bg-white px-4 py-4 space-y-2">
          <div className="grid grid-cols-2 gap-2 text-sm font-medium text-slate-700">
            <button type="button" onClick={() => handleLink('track')} className="text-left py-2.5 px-2 rounded hover:bg-slate-50">
              Track Package
            </button>
            <button type="button" onClick={() => handleLink('calculator')} className="text-left py-2.5 px-2 rounded hover:bg-slate-50">
              Calculate Rates
            </button>
            <button type="button" onClick={() => handleLink('services')} className="text-left py-2.5 px-2 rounded hover:bg-slate-50">
              Courier Services
            </button>
            <button type="button" onClick={() => handleLink('facilities')} className="text-left py-2.5 px-2 rounded hover:bg-slate-50">
              Hubs & Depots
            </button>
            <button type="button" onClick={() => handleLink('business')} className="text-left py-2.5 px-2 rounded hover:bg-slate-50">
              Business
            </button>
            <button type="button" onClick={() => handleLink('contact')} className="text-left py-2.5 px-2 rounded hover:bg-slate-50">
              Support & Contact
            </button>
          </div>
          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
            {user ? (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    onNavigateView(isStaff ? 'admin' : 'customer');
                  }}
                  className="px-3 py-2 text-sm font-semibold text-[#0B1F3A] bg-slate-100 rounded-md"
                >
                  {getPortalLabel(user.role)}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    onLogout();
                  }}
                  className="text-sm text-slate-600"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onOpenAuth();
                }}
                className="px-3 py-2 text-sm font-semibold text-[#0B1F3A] border border-slate-300 rounded-md"
              >
                Sign In / Account
              </button>
            )}
            <button
              type="button"
              onClick={() => handleLink('calculator')}
              className="px-4 py-2 text-sm font-semibold text-white bg-[#EA580C] rounded-md"
            >
              Ship a Package
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
