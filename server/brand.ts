export const SERVER_BRAND = {
  companyName: process.env.BRAND_NAME?.trim() || 'NINECARGO',
  legalEntity: process.env.BRAND_LEGAL_ENTITY?.trim() || 'NINECARGO International Courier B.V.',
  tagline: 'Delivering Beyond Borders.',
  canonicalOrigin: process.env.CANONICAL_ORIGIN?.trim() || 'https://ninecargo.com',
  supportEmail: process.env.SUPPORT_EMAIL?.trim() || 'support@ninecargo.com',
  // Historical LBZ-* tracking prefix preserved per migration continuity policy
  trackingPrefix: 'LBZ',
  storageBuckets: {
    documents: 'loadbaze-documents' as const,
    images: 'loadbaze-shipment-images' as const,
  },
} as const;
