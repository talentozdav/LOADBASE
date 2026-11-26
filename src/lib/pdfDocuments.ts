import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import type { DocumentKind, InvoiceRecord, ShipmentRecord } from '../types/logistics.ts';

const DOCUMENT_TITLES: Record<DocumentKind, string> = {
  commercial_invoice: 'COMMERCIAL INVOICE',
  pro_forma_invoice: 'PRO FORMA INVOICE',
  packing_list: 'INTERNATIONAL PACKING LIST',
  customs_declaration: 'CUSTOMS DECLARATION (CN23 / AED)',
  air_waybill: 'AIR WAYBILL (NON-NEGOTIABLE)',
  bill_of_lading: 'OCEAN BILL OF LADING (PORT-TO-DOOR)',
  proof_of_delivery: 'PROOF OF DELIVERY CERTIFICATE',
  shipping_label: 'COURIER DISPATCH & ROUTING LABEL',
  payment_receipt: 'FREIGHT INVOICE & PAYMENT RECEIPT',
};

export async function generateShipmentPdf(
  kind: DocumentKind,
  shipment: ShipmentRecord,
  invoice?: InvoiceRecord
): Promise<void> {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const title = DOCUMENT_TITLES[kind];

  let qrDataUrl: string | null = null;
  try {
    qrDataUrl = await QRCode.toDataURL(shipment.barcodePayload || shipment.trackingNumber, {
      width: 140,
      margin: 1,
    });
  } catch {
    qrDataUrl = null;
  }

  // Header band
  doc.setFillColor(11, 31, 58);
  doc.rect(0, 0, pageWidth, 84, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text('NINECARGO COURIER', 40, 38);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text('Delivering Beyond Borders. · https://ninecargo.com', 40, 56);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text(title, pageWidth - 40, 42, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Tracking: ${shipment.trackingNumber}`, pageWidth - 40, 58, { align: 'right' });

  let y = 112;
  doc.setTextColor(17, 24, 39);

  // Meta bar
  doc.setFillColor(241, 245, 249);
  doc.rect(40, y - 16, pageWidth - 80, 44, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('TRACKING NUMBER', 52, y);
  doc.text('FACILITY ROUTING', 195, y);
  doc.text('SERVICE LANE', 325, y);
  doc.text('INCOTERMS / DATE', 460, y);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(shipment.trackingNumber, 52, y + 16);
  doc.text(`${shipment.originFacilityCode} -> ${shipment.destinationFacilityCode}`, 195, y + 16);
  doc.text(shipment.serviceName.slice(0, 22), 325, y + 16);
  doc.text(`${shipment.incoterms} · ${shipment.createdAt.slice(0, 10)}`, 460, y + 16);

  y += 54;

  // Shipper & Consignee columns
  doc.setDrawColor(203, 213, 225);
  doc.rect(40, y, 248, 105);
  doc.rect(304, y, 248, 105);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('SHIPPER / EXPORTER', 52, y + 18);
  doc.text('CONSIGNEE / IMPORTER', 316, y + 18);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(shipment.senderCompany || shipment.senderName, 52, y + 36);
  doc.text(shipment.senderName, 52, y + 50);
  doc.text(shipment.senderAddress.slice(0, 38), 52, y + 64);
  doc.text(`${shipment.senderCity}, ${shipment.senderCountry}`, 52, y + 78);
  doc.text(`Tel: ${shipment.senderPhone}`, 52, y + 92);

  doc.text(shipment.recipientCompany || shipment.recipientName, 316, y + 36);
  doc.text(shipment.recipientName, 316, y + 50);
  doc.text(shipment.recipientAddress.slice(0, 38), 316, y + 64);
  doc.text(`${shipment.recipientCity}, ${shipment.recipientCountry}`, 316, y + 78);
  doc.text(`Tel: ${shipment.recipientPhone}`, 316, y + 92);

  y += 126;

  // Goods & Customs Table
  doc.setFillColor(11, 31, 58);
  doc.rect(40, y, pageWidth - 80, 24, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('DESCRIPTION OF GOODS', 50, y + 15);
  doc.text('HS CODE', 270, y + 15);
  doc.text('QTY', 345, y + 15);
  doc.text('WEIGHT (KG)', 395, y + 15);
  doc.text('DECLARED (USD)', 478, y + 15);

  y += 24;
  doc.setTextColor(17, 24, 39);
  doc.setDrawColor(203, 213, 225);
  doc.rect(40, y, pageWidth - 80, 48);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(shipment.description.slice(0, 42), 50, y + 18);
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Category: ${shipment.packageCategory} | Dim: ${shipment.lengthCm}x${shipment.widthCm}x${shipment.heightCm} cm`,
    50,
    y + 34
  );
  doc.setTextColor(17, 24, 39);
  doc.setFontSize(9.5);
  doc.text(shipment.hsCode, 270, y + 20);
  doc.text(String(shipment.quantity), 345, y + 20);
  doc.text(`${shipment.actualWeightKg} (Chg: ${shipment.chargeableWeightKg})`, 395, y + 20);
  doc.text(`$${shipment.declaredValueUsd.toFixed(2)}`, 478, y + 20);

  y += 72;

  if (kind === 'payment_receipt' || kind === 'commercial_invoice' || kind === 'pro_forma_invoice') {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text('FREIGHT CHARGES & SETTLEMENT SUMMARY', 40, y);
    y += 16;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    const b = invoice?.breakdown;
    if (b) {
      doc.text(`Base Freight: $${b.baseFreightUsd.toFixed(2)}`, 40, y);
      doc.text(`Fuel Surcharge: $${b.fuelSurchargeUsd.toFixed(2)}`, 185, y);
      doc.text(`Customs Brokerage: $${b.customsBrokerageUsd.toFixed(2)}`, 335, y);
      y += 16;
      doc.text(`Cargo Insurance: $${b.insuranceUsd.toFixed(2)}`, 40, y);
      doc.text(`Business Discount: -$${b.discountUsd.toFixed(2)}`, 185, y);
      doc.setFont('helvetica', 'bold');
      doc.text(`TOTAL CHARGED: $${(invoice?.amountUsd ?? shipment.totalCostUsd).toFixed(2)} USD`, 335, y);
    } else {
      doc.setFont('helvetica', 'bold');
      doc.text(`Total Freight Value: $${shipment.totalCostUsd.toFixed(2)} USD`, 40, y);
    }
    if (invoice) {
      y += 18;
      doc.setFont('helvetica', 'normal');
      doc.text(
        `Invoice #: ${invoice.invoiceNumber} | Status: ${invoice.status.toUpperCase()} | Mode: ${invoice.paymentMode}`,
        40,
        y
      );
    }
    y += 32;
  }

  if (kind === 'proof_of_delivery') {
    doc.setFillColor(240, 253, 244);
    doc.rect(40, y, pageWidth - 80, 62, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text('DELIVERY CONFIRMATION', 52, y + 20);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    if (shipment.proofOfDelivery) {
      doc.text(`Signed By: ${shipment.proofOfDelivery.signedBy}`, 52, y + 38);
      doc.text(
        `Delivered At: ${new Date(shipment.proofOfDelivery.deliveredAt).toUTCString()} | Ref: ${shipment.proofOfDelivery.facilityRef}`,
        52,
        y + 52
      );
    } else {
      doc.text(`Current Status: ${shipment.status} @ ${shipment.currentLocation}`, 52, y + 40);
    }
    y += 84;
  }

  // Machine-readable QR + Routing block on Shipping Label & Waybill
  if (kind === 'shipping_label' || kind === 'air_waybill' || kind === 'bill_of_lading') {
    doc.setDrawColor(11, 31, 58);
    doc.setLineWidth(1.5);
    doc.rect(40, y, pageWidth - 80, 125);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.text(`${shipment.senderCountry}  -->  ${shipment.recipientCountry}`, 56, y + 34);
    doc.setFont('courier', 'bold');
    doc.setFontSize(14);
    doc.text(shipment.trackingNumber, 56, y + 58);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(`ROUTE: ${shipment.originFacilityCode} -> ${shipment.destinationFacilityCode}`, 56, y + 78);
    doc.text(`PAYLOAD: ${shipment.barcodePayload}`, 56, y + 94);
    doc.text(`WT: ${shipment.actualWeightKg} KG (CHG: ${shipment.chargeableWeightKg} KG) | ${shipment.serviceName}`, 56, y + 110);

    if (qrDataUrl) {
      doc.addImage(qrDataUrl, 'PNG', pageWidth - 150, y + 14, 96, 96);
    }
    y += 142;
  }

  // Customs & Regulatory Declaration Footer
  doc.setDrawColor(226, 232, 240);
  doc.line(40, 725, pageWidth - 40, 725);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    'DECLARATION: I hereby certify that the information on this document is true and accurate and that the contents comply with international IATA/IMO and customs regulations.',
    40,
    742,
    { maxWidth: pageWidth - 80 }
  );
  doc.text(
    `Generated by NINECARGO Courier Platform (https://ninecargo.com) · Mode: ${shipment.carrierIntegrationMode} · ${new Date().toISOString()}`,
    40,
    776
  );

  doc.save(`${shipment.trackingNumber}_${kind}.pdf`);
}
