-- NINECARGO Idempotent Reference Data Seed (Europe & North America Facilities, Service Rates, Zones, Compliance)

INSERT INTO public.facilities (code, name, type, city, country, address, operating_hours, active)
VALUES
  ('FRA-HUB-01', 'Frankfurt CargoCity Origin Sorting Hub', 'Origin Sorting Hub', 'Frankfurt', 'DE', 'CargoCity Süd, Gebäude 558, 60549 Frankfurt am Main', '24/7 Automated Sort', TRUE),
  ('AMS-IDC-01', 'Amsterdam Schiphol International Transit Hub', 'International Transit Hub', 'Amsterdam', 'NL', 'Pelikaanweg 120, 1118 DX Schiphol', '24/7 Air Gateway', TRUE),
  ('LHR-CUST-01', 'London Heathrow Customs Facility', 'Customs Facility', 'London', 'GB', 'Shoreham Road West, Hounslow TW6 3UA', '05:00 - 23:30 GMT', TRUE),
  ('CDG-COL-01', 'Paris CDG Parcel Collection Centre', 'Collection Centre', 'Paris', 'FR', 'Zone Cargo 4, Rue du Pavé, 95700 Roissy', '07:00 - 21:00 CET', TRUE),
  ('RTM-DEP-03', 'Rotterdam Europort Local Delivery Depot', 'Local Delivery Depot', 'Rotterdam', 'NL', 'Maasvlakte Plaza 14, 3199 DB Rotterdam', '06:00 - 20:00 CET', TRUE),
  ('JFK-IDC-02', 'New York JFK Destination Sorting Hub', 'Destination Sorting Hub', 'New York', 'US', 'Building 75, JFK International Airport, Jamaica, NY 11430', '24/7 US Gateway', TRUE),
  ('EWR-DEP-04', 'Newark Metro Local Delivery Depot', 'Local Delivery Depot', 'Newark', 'US', '310 Corbin St, Port Newark, NJ 07114', '06:00 - 21:00 EST', TRUE),
  ('YYZ-HUB-01', 'Toronto Pearson Destination Sorting Hub', 'Destination Sorting Hub', 'Toronto', 'CA', '6500 Silver Dart Dr, Mississauga, ON L5P 1B2', '24/7 Sort & Customs', TRUE),
  ('ORD-DEP-05', 'Chicago O''Hare Local Delivery Depot', 'Local Delivery Depot', 'Chicago', 'US', '518 Express Center Dr, Chicago, IL 60666', '05:30 - 21:00 CST', TRUE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.shipping_rates (id, name, category, description, base_fee_usd, per_kg_usd, dim_divisor, fuel_surcharge_pct, customs_brokerage_usd, min_transit_days, max_transit_days, max_weight_kg, active)
VALUES
  ('express_air', 'International Express Air', 'Priority Parcel & Documents', 'Priority next-flight-out courier delivery across Europe, the United States, and Canada.', 48.00, 9.25, 5000, 14.00, 28.00, 1, 3, 70, TRUE),
  ('standard_international', 'Standard International Courier', 'Scheduled Air Parcel', 'Balanced cost and reliable 4-6 business day tracked door-to-door delivery across Europe & North America.', 32.00, 5.80, 5000, 12.00, 22.00, 4, 6, 70, TRUE),
  ('air_freight', 'Air Freight Consolidated', 'Commercial Air Cargo', 'Airport-to-airport and door-to-door consolidated ULD air cargo via commercial airline linehaul.', 120.00, 4.90, 6000, 15.00, 65.00, 3, 5, 2500, TRUE),
  ('sea_freight', 'Ocean Container Freight (LCL/FCL)', 'Maritime Cargo', 'Weekly transatlantic vessel sailings from Rotterdam, Antwerp, and Le Havre to US and Canadian ports.', 340.00, 1.35, 1000, 10.00, 95.00, 14, 24, 24000, TRUE),
  ('commercial_cargo', 'Commercial Cargo & E-Commerce Bulk', 'Enterprise Multi-Piece Freight', 'Custom bonded linehaul and automated customs pre-clearance across Europe, US, and Canada.', 185.00, 3.60, 5000, 13.00, 55.00, 5, 9, 10000, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.zone_multipliers (id, origin_region, destination_region, corridor_name, multiplier, transit_adjustment_days, active)
VALUES
  ('eu-na', 'Europe', 'North America', 'Europe <-> North America (Transatlantic)', 1.150, 0, TRUE),
  ('eu-eu', 'Europe', 'Europe', 'Intra-European Corridor', 0.780, -1, TRUE),
  ('na-na', 'North America', 'North America', 'United States <-> Canada Corridor', 0.840, -1, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.compliance_rules (id, restricted_countries, prohibited_keywords, high_value_threshold_usd, require_hs_code_above_usd)
VALUES (
  'global',
  ARRAY['KP', 'IR', 'SY'],
  ARRAY['explosive', 'ammunition', 'firearm', 'narcotic', 'radioactive', 'counterfeit'],
  2500.00,
  500.00
)
ON CONFLICT (id) DO NOTHING;
