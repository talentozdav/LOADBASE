import { Download, Printer, X } from 'lucide-react';
import type { InvoiceRecord, ShipmentRecord } from '../types/logistics.ts';
import { BarcodeGraphic } from './BarcodeGraphic.tsx';
import { generateShipmentPdf } from '../lib/pdfDocuments.ts';

interface CourierLabelModalProps {
  shipment: ShipmentRecord | null;
  invoice?: InvoiceRecord;
  onClose: () => void;
}

export function CourierLabelModal({ shipment, invoice, onClose }: CourierLabelModalProps) {
  if (!shipment) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="label-modal-title"
        className="w-full max-w-lg bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden"
      >
        <div className="px-5 py-3.5 bg-[#0B1F3A] text-white flex items-center justify-between">
          <h2 id="label-modal-title" className="text-sm font-display font-bold">
            Courier Shipping Label · {shipment.trackingNumber}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close label preview"
            className="p-1 text-slate-300 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Printable Courier Waybill Frame */}
          <div className="border-2 border-[#0B1F3A] rounded-md p-5 space-y-4 bg-white">
            <div className="flex items-start justify-between border-b-2 border-[#0B1F3A] pb-3">
              <div>
                <div className="text-base font-display font-extrabold text-[#0B1F3A] tracking-tight">
                  NINECARGO COURIER
                </div>
                <div className="text-[11px] font-medium text-slate-500">
                  Delivering Beyond Borders. · ninecargo.com
                </div>
                <div className="text-xs font-semibold text-slate-700 mt-0.5">{shipment.serviceName}</div>
              </div>
              <div className="text-right font-mono">
                <div className="text-xl font-bold text-[#0B1F3A]">
                  {shipment.senderCountry} → {shipment.recipientCountry}
                </div>
                <div className="text-[11px] text-slate-500">
                  {shipment.originFacilityCode} / {shipment.destinationFacilityCode}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 text-xs border-b border-slate-200 pb-3">
              <div>
                <div className="font-semibold text-slate-500 uppercase text-[10px]">From (Shipper)</div>
                <div className="font-bold text-slate-900 mt-0.5">{shipment.senderCompany || shipment.senderName}</div>
                <div className="text-slate-700">{shipment.senderAddress}</div>
                <div className="text-slate-700">{shipment.senderCity}, {shipment.senderCountry}</div>
              </div>
              <div>
                <div className="font-semibold text-slate-500 uppercase text-[10px]">To (Consignee)</div>
                <div className="font-bold text-slate-900 mt-0.5">{shipment.recipientCompany || shipment.recipientName}</div>
                <div className="text-slate-700">{shipment.recipientAddress}</div>
                <div className="text-slate-700">{shipment.recipientCity}, {shipment.recipientCountry}</div>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-2 text-xs font-mono border-b border-slate-200 pb-3 tabular-nums">
              <div>
                <span className="text-slate-500 block text-[10px]">ACT WT</span>
                <span className="font-bold text-slate-900">{shipment.actualWeightKg} KG</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px]">CHG WT</span>
                <span className="font-bold text-slate-900">{shipment.chargeableWeightKg} KG</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px]">DIMS (CM)</span>
                <span className="font-bold text-slate-900">
                  {shipment.lengthCm}×{shipment.widthCm}×{shipment.heightCm}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px]">PCS / TERM</span>
                <span className="font-bold text-slate-900">
                  {shipment.quantity} · {shipment.incoterms}
                </span>
              </div>
            </div>

            <div className="flex justify-center pt-1">
              <BarcodeGraphic
                trackingNumber={shipment.trackingNumber}
                barcodePayload={shipment.barcodePayload}
              />
            </div>

            <div className="text-[11px] font-mono text-slate-500 text-center space-y-0.5">
              <div>SCAN PAYLOAD: {shipment.barcodePayload}</div>
              <div>
                {shipment.isDemoShipment ? 'DEMONSTRATION WAYBILL' : 'NINECARGO LIVE WAYBILL'} · NINECARGO COURIER NETWORK
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => window.print()}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-[#0B1F3A] border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Label</span>
            </button>
            <button
              type="button"
              onClick={() => generateShipmentPdf('shipping_label', shipment, invoice)}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Label PDF</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
