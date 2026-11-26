import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface BarcodeGraphicProps {
  trackingNumber: string;
  barcodePayload: string;
  compact?: boolean;
}

function generateDeterministicBars(value: string): number[] {
  const bars: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    bars.push(((code >> 4) % 3) + 1);
    bars.push(((code >> 2) % 2) + 1);
    bars.push((code % 3) + 1);
  }
  return bars;
}

export function BarcodeGraphic({ trackingNumber, barcodePayload, compact = false }: BarcodeGraphicProps) {
  const [qrUrl, setQrUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(barcodePayload || trackingNumber, {
      width: compact ? 84 : 112,
      margin: 1,
      color: { dark: '#0B1F3A', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [barcodePayload, trackingNumber, compact]);

  const bars = generateDeterministicBars(trackingNumber);
  let cursor = 4;
  const barElements = bars.map((w, idx) => {
    const x = cursor;
    cursor += w + (idx % 2 === 0 ? 1.5 : 2.5);
    if (idx % 2 === 1) return null;
    return <rect key={idx} x={x} y={2} width={w} height={compact ? 30 : 42} fill="#0B1F3A" />;
  });

  return (
    <div className="inline-flex items-center gap-4 bg-white border border-slate-200 rounded-md p-3">
      <div className="space-y-1">
        <svg
          width={Math.min(220, cursor + 4)}
          height={compact ? 34 : 46}
          viewBox={`0 0 ${cursor + 4} ${compact ? 34 : 46}`}
          aria-label={`Linear barcode for ${trackingNumber}`}
          className="block"
        >
          {barElements}
        </svg>
        <div className="font-mono text-[11px] font-semibold text-[#0B1F3A] tracking-wider text-center">
          {trackingNumber}
        </div>
      </div>

      {qrUrl && (
        <img
          src={qrUrl}
          alt={`QR code for ${trackingNumber}`}
          width={compact ? 64 : 84}
          height={compact ? 64 : 84}
          className="border border-slate-100 rounded-xs shrink-0"
        />
      )}
    </div>
  );
}
