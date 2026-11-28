import { useState } from 'react';
import { Menu, X } from 'lucide-react';
import type { PublicUserProfile, UserRole } from '../types/logistics.ts';
import { BrandLogo } from './BrandLogo.tsx';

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
      return 'Driver Delivery';
    case 'customer_support':
      return 'Support Desk';
    case 'finance_officer':
      return 'Finance Ledger';
    case 'operations_admin':
    case 'super_admin':
      return 'Admin Dashboard';
    default:
      return 'My Account';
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

  const handleCreateShipmentNav = () => {
    setMobileOpen(false);
    if (user) {
      onNavigateView(isStaff ? 'admin' : 'customer');
    } else {
      onOpenAuth();
    }
  };

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-sm border-b border-slate-200">
      <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Brand Wordmark */}
        <button
          type="button"
          onClick={() => {
            setMobileOpen(false);
            onNavigateView('public');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="inline-flex items-center gap-2.5 text-lg font-display font-extrabold tracking-tight text-[#0B1F3A] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] rounded"
        >
          <BrandLogo size={30} />
          <span>NINECARGO</span>
        </button>

        {/* Zone 2: Concise Single-Line Navigation */}
        <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-slate-600" aria-label="Main navigation">
          <button
            type="button"
            onClick={() => handleLink('track')}
            className="hover:text-[#0B1F3A] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Track Shipment
          </button>
          <button
            type="button"
            onClick={() => handleLink('calculator')}
            className="hover:text-[#0B1F3A] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Shipping Quote
          </button>
          <button
            type="button"
            onClick={() => handleLink('services')}
            className="hover:text-[#0B1F3A] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Services
          </button>
          <button
            type="button"
            onClick={() => handleLink('facilities')}
            className="hover:text-[#0B1F3A] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Locations
          </button>
          <button
            type="button"
            onClick={() => handleLink('contact')}
            className="hover:text-[#0B1F3A] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Contact
          </button>
        </nav>

        {/* Zone 3: Primary Action */}
        <div className="hidden md:flex items-center gap-3 shrink-0">
          {user ? (
            <>
              <button
                type="button"
                onClick={() => onNavigateView(isStaff ? 'admin' : 'customer')}
                className={`px-3 py-2 text-sm font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeView !== 'public'
                    ? 'text-[#1D4ED8] bg-blue-50'
                    : 'text-[#0B1F3A] hover:bg-slate-100'
                }`}
              >
                {getPortalLabel(user.role)}
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="px-3 py-2 text-sm font-semibold text-slate-700 border border-slate-300 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Log Out
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="px-3.5 py-2 text-sm font-semibold text-[#0B1F3A] hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          )}

          <button
            type="button"
            onClick={handleCreateShipmentNav}
            className="px-4 py-2 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#EA580C]"
          >
            Send a Shipment
          </button>
        </div>

        {/* Mobile Menu Trigger */}
        <button
          type="button"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
          className="lg:hidden p-2.5 text-slate-700 hover:text-[#0B1F3A] rounded-md cursor-pointer"
        >
          {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="lg:hidden border-t border-slate-200 bg-white px-4 py-4 space-y-3">
          <div className="grid grid-cols-2 gap-2 text-sm font-medium text-slate-700">
            <button type="button" onClick={() => handleLink('track')} className="text-left py-2.5 px-3 rounded-md hover:bg-slate-50">
              Track Shipment
            </button>
            <button type="button" onClick={() => handleLink('calculator')} className="text-left py-2.5 px-3 rounded-md hover:bg-slate-50">
              Get a Quote
            </button>
            <button type="button" onClick={() => handleLink('services')} className="text-left py-2.5 px-3 rounded-md hover:bg-slate-50">
              Services
            </button>
            <button type="button" onClick={() => handleLink('facilities')} className="text-left py-2.5 px-3 rounded-md hover:bg-slate-50">
              Locations
            </button>
            <button type="button" onClick={() => handleLink('contact')} className="text-left py-2.5 px-3 rounded-md hover:bg-slate-50">
              Contact & FAQ
            </button>
          </div>
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
            {user ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    onNavigateView(isStaff ? 'admin' : 'customer');
                  }}
                  className="px-3.5 py-2.5 text-sm font-semibold text-[#0B1F3A] bg-slate-100 rounded-md"
                >
                  {getPortalLabel(user.role)}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    onLogout();
                  }}
                  className="px-3.5 py-2.5 text-sm font-semibold text-slate-700 border border-slate-300 rounded-md"
                >
                  Log Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onOpenAuth();
                }}
                className="px-4 py-2.5 text-sm font-semibold text-[#0B1F3A] border border-slate-300 rounded-md"
              >
                Sign In
              </button>
            )}
            <button
              type="button"
              onClick={handleCreateShipmentNav}
              className="px-4 py-2.5 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md"
            >
              Send a Shipment
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
