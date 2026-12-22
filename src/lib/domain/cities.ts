import { CITIES, type SupportedCity } from "@/types/database";

/**
 * Default representative coordinates for all 6 dataset cities.
 * Each coordinate lies inside the exact min/max bounding box of that city's
 * 20 restaurants in `twiggy_genie_v1` (verified during dataset analysis).
 * Used when an evaluation user or onboarding user does not specify lat/lng.
 */
export interface CityDefaults {
  city: SupportedCity;
  lat: number;
  lng: number;
  defaultAddress: string;
}

export const CITY_DEFAULTS: Record<SupportedCity, CityDefaults> = {
  Bengaluru: {
    city: "Bengaluru",
    lat: 12.9716,
    lng: 77.5946,
    defaultAddress: "MG Road, Central Bengaluru, Karnataka 560001",
  },
  Chennai: {
    city: "Chennai",
    lat: 13.0827,
    lng: 80.2707,
    defaultAddress: "Anna Salai, Central Chennai, Tamil Nadu 600002",
  },
  Delhi: {
    city: "Delhi",
    lat: 28.6139,
    lng: 77.209,
    defaultAddress: "Connaught Place, New Delhi, Delhi 110001",
  },
  Hyderabad: {
    city: "Hyderabad",
    lat: 17.385,
    lng: 78.4867,
    defaultAddress: "Banjara Hills Road No 1, Hyderabad, Telangana 500034",
  },
  Mumbai: {
    city: "Mumbai",
    lat: 19.076,
    lng: 72.8777,
    defaultAddress: "Bandra West, Mumbai, Maharashtra 400050",
  },
  Pune: {
    city: "Pune",
    lat: 18.5204,
    lng: 73.8567,
    defaultAddress: "Shivajinagar, Pune, Maharashtra 411005",
  },
};

const CITY_ALIASES: Record<string, SupportedCity> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  blr: "Bengaluru",
  chennai: "Chennai",
  madras: "Chennai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  ncr: "Delhi",
  hyderabad: "Hyderabad",
  hyd: "Hyderabad",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  pune: "Pune",
};

export function normalizeCity(input: string): SupportedCity | null {
  const key = input.trim().toLowerCase();
  if (key in CITY_ALIASES) {
    return CITY_ALIASES[key] ?? null;
  }
  const exact = CITIES.find((c) => c.toLowerCase() === key);
  return exact ?? null;
}

export function getCityDefaults(city: SupportedCity): CityDefaults {
  return CITY_DEFAULTS[city];
}
