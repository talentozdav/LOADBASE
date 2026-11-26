interface BrandLogoProps {
  size?: number;
  variant?: 'light' | 'dark';
  className?: string;
}

export function BrandLogo({ size = 32, variant = 'light', className = '' }: BrandLogoProps) {
  const svg = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      {/* Hand-drawn sketch motion strokes */}
      <path d="M2.5 13.5H6" stroke="#0B1F3A" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M3.5 17H6.5" stroke="#0B1F3A" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M3 20.5H5.5" stroke="#0B1F3A" strokeWidth="1.3" strokeLinecap="round" />
      {/* Cargo box with subtle navy ink wash & sketch hatch lines */}
      <path
        d="M8.2 11.2C8.2 10.65 8.65 10.2 9.2 10.2H21.2C21.75 10.2 22.2 10.65 22.2 11.2V23.2H8.2V11.2Z"
        fill="#0B1F3A"
        fillOpacity="0.1"
        stroke="#0B1F3A"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M10.8 13.2L13.6 10.6" stroke="#0B1F3A" strokeWidth="1.15" strokeLinecap="round" opacity="0.55" />
      <path d="M10.8 16.5L16.6 10.8" stroke="#0B1F3A" strokeWidth="1.15" strokeLinecap="round" opacity="0.4" />
      <path
        d="M10.3 19.8H20"
        stroke="#0B1F3A"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeDasharray="2.5 2"
        opacity="0.65"
      />
      {/* Courier truck cab & windshield sketch */}
      <path
        d="M22.2 13.8H26.4C27.1 13.8 27.7 14.15 28.05 14.75L30.6 18.8C30.8 19.15 30.9 19.55 30.9 19.95V23.2H22.2V13.8Z"
        fill="#0B1F3A"
        fillOpacity="0.14"
        stroke="#0B1F3A"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M24 15.6H26.7L28.6 18.7H24V15.6Z"
        fill="#FFFFFF"
        stroke="#0B1F3A"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M30.9 21.4H32.2" stroke="#0B1F3A" strokeWidth="1.7" strokeLinecap="round" />
      {/* Sketched wheels & road line */}
      <circle cx="13" cy="24.2" r="2.9" fill="#FFFFFF" stroke="#0B1F3A" strokeWidth="1.8" />
      <circle cx="13" cy="24.2" r="0.9" fill="#0B1F3A" />
      <circle cx="26.8" cy="24.2" r="2.9" fill="#FFFFFF" stroke="#0B1F3A" strokeWidth="1.8" />
      <circle cx="26.8" cy="24.2" r="0.9" fill="#0B1F3A" />
      <path
        d="M5 28.3H32"
        stroke="#0B1F3A"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeDasharray="14 2.5 6 2"
        opacity="0.7"
      />
    </svg>
  );

  if (variant === 'dark') {
    return (
      <span
        className={`inline-flex items-center justify-center bg-white rounded-md p-1 shadow-xs shrink-0 ${className}`}
      >
        {svg}
      </span>
    );
  }

  return <span className={`inline-flex items-center justify-center shrink-0 ${className}`}>{svg}</span>;
}
