// Business discovery. Every source is a real, permitted one:
//  - OpenStreetMap via the public Overpass API (no key; ODbL data, credit kept on the page)
//  - Google Places API (New) Text Search, only when GOOGLE_PLACES_API_KEY is set
//  - The Call Sheet's own Business leads that list a website (to audit leads you already have)
// Nothing is invented: a business only exists here if a source returned it.
import { fetchWithTimeout, str, normUrl, isDirectoryHost, phone10, errText, uid } from "./util.js";
import businessLeads from "../../data/leads.js";
import { redis } from "../../api/_lib.js";

export const MD_AREA = 3600162112;

// Priority counties first (the ones you asked for), then the rest of Maryland.
export const COUNTIES = [
  "Montgomery County", "Prince George's County", "Howard County", "Frederick County", "Baltimore County",
  "Anne Arundel County", "Baltimore City", "Carroll County", "Harford County", "Charles County",
  "Calvert County", "St. Mary's County", "Washington County", "Allegany County", "Garrett County",
  "Cecil County", "Kent County", "Queen Anne's County", "Talbot County", "Caroline County",
  "Dorchester County", "Wicomico County", "Somerset County", "Worcester County",
];
const OSM_COUNTY_NAME = { "Baltimore City": "Baltimore" };

// Category -> OpenStreetMap tag filters, plus words used for Google text search and
// for "is this feature relevant to this industry" decisions in scoring.
export const CATEGORIES = {
  "Restaurants": { osm: [["amenity", "restaurant"]], q: "restaurants", profile: "restaurant" },
  "Cafes & Bakeries": { osm: [["amenity", "cafe"], ["shop", "bakery"]], q: "cafes and bakeries", profile: "restaurant" },
  "Barbershops & Hair Salons": { osm: [["shop", "hairdresser"]], q: "barbershops and hair salons", profile: "appointment" },
  "Beauty, Nails & Spas": { osm: [["shop", "beauty"], ["shop", "massage"], ["leisure", "spa"]], q: "nail salons and spas", profile: "appointment" },
  "Landscaping & Lawn Care": { osm: [["craft", "gardener"], ["craft", "landscaper"]], q: "landscaping and lawn care companies", profile: "trade" },
  "Plumbers": { osm: [["craft", "plumber"]], q: "plumbers", profile: "trade" },
  "Electricians": { osm: [["craft", "electrician"]], q: "electricians", profile: "trade" },
  "HVAC": { osm: [["craft", "hvac"]], q: "HVAC companies", profile: "trade" },
  "Roofing & Contractors": { osm: [["craft", "roofer"], ["craft", "builder"], ["office", "construction_company"]], q: "roofing contractors and home builders", profile: "trade" },
  "Auto Repair": { osm: [["shop", "car_repair"], ["shop", "tyres"]], q: "auto repair shops", profile: "appointment" },
  "Dentists": { osm: [["amenity", "dentist"], ["healthcare", "dentist"]], q: "dentists", profile: "appointment" },
  "Medical Clinics": { osm: [["amenity", "doctors"], ["amenity", "clinic"]], q: "medical clinics and doctors", profile: "appointment" },
  "Pet Services & Vets": { osm: [["amenity", "veterinary"], ["shop", "pet_grooming"]], q: "veterinarians and pet groomers", profile: "appointment" },
  "Fitness & Gyms": { osm: [["leisure", "fitness_centre"]], q: "gyms and fitness studios", profile: "appointment" },
  "Lawyers": { osm: [["office", "lawyer"]], q: "law firms", profile: "professional" },
  "Accountants": { osm: [["office", "accountant"], ["office", "tax_advisor"]], q: "accountants and tax preparers", profile: "professional" },
  "Real Estate": { osm: [["office", "estate_agent"]], q: "real estate agencies", profile: "professional" },
  "Insurance": { osm: [["office", "insurance"]], q: "insurance agencies", profile: "professional" },
  "Florists": { osm: [["shop", "florist"]], q: "florists", profile: "retail" },
  "Retail Boutiques": { osm: [["shop", "clothes"], ["shop", "boutique"], ["shop", "gift"]], q: "boutiques and gift shops", profile: "retail" },
  "Cleaning & Laundry": { osm: [["shop", "dry_cleaning"], ["shop", "laundry"], ["craft", "cleaning"]], q: "cleaning services and dry cleaners", profile: "trade" },
  "Photographers": { osm: [["craft", "photographer"], ["shop", "photo"]], q: "photographers", profile: "professional" },
};

const CHAINS = /\b(mcdonald|subway|starbucks|great clips|floyd'?s 99|supercuts|sport clips|fantastic sams|jiffy lube|midas|meineke|firestone|pep boys|monro|valvoline|h&r block|jackson hewitt|state farm|allstate|geico|farmers insurance|re\/?max|keller williams|coldwell banker|century 21|long & foster|planet fitness|la fitness|anytime fitness|orangetheory|crunch fitness|gold'?s gym|european wax|massage envy|hand & stone|the joint|aspen dental|banfield|vca |petsmart|petco|7-eleven|dunkin|chipotle|panera|domino|pizza hut|papa john|wendy|burger king|taco bell|kfc|popeyes|chick-fil-a|sonic drive|ihop|applebee|olive garden|chili'?s|cvs|walgreens|rite aid|ups store|fedex|sherwin|regis|cost cutters|smartstyle|hair cuttery|kumon|mathnasium|servpro|roto-rooter|mr\. rooter|molly maid|merry maids|two men and a truck)\b/i;
export const isChain = name => CHAINS.test(String(name || ""));

export function profileFor(category) {
  const c = String(category || "").toLowerCase();
  for (const [k, v] of Object.entries(CATEGORIES)) if (k.toLowerCase() === c) return v.profile;
  if (/restaurant|cafe|bakery|pizza|grill|diner|food|catering|cake/.test(c)) return "restaurant";
  if (/salon|barber|hair|nail|spa|beauty|dental|dentist|clinic|doctor|fitness|gym|vet|groom|pet|auto|mechanic|tutor|massage|trainer/.test(c)) return "appointment";
  if (/plumb|electric|hvac|roof|landscap|lawn|contract|construct|clean|paint|remodel|handyman|fence|tree|pressure|moving|pest|floor|concrete|masonry|gutter|window|junk|pool/.test(c)) return "trade";
  if (/law|account|tax|insur|real estate|photo|design|consult|wedding|event/.test(c)) return "professional";
  if (/shop|boutique|store|retail|florist|gift|clothing/.test(c)) return "retail";
  return "general";
}

/* ---------------- OpenStreetMap ---------------- */

// Fastest-answering public servers first (measured 2026-11-30: mail.ru ~7s, overpass-api.de often "at capacity").
const OVERPASS = [
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const oq = s => String(s).replace(/[\\"]/g, c => "\\" + c);

async function overpass(query) {
  let lastErr; const t0 = Date.now();
  for (const url of OVERPASS) {
    if (Date.now() - t0 > 120000) break; // stay well inside the function time limit
    try {
      const r = await fetchWithTimeout(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(query),
      }, 45000);
      if (!r.ok) { lastErr = new Error(`map server ${new URL(url).hostname} answered ${r.status}`); continue; }
      const j = await r.json().catch(() => null);
      if (j && Array.isArray(j.elements)) return j.elements;
      lastErr = new Error("map server sent an unreadable answer");
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("Map servers unavailable");
}

// County / town outline from OpenStreetMap's Nominatim, looked up once and kept in Redis.
// Searching a bounding box and then keeping points inside the outline is ~10x faster on the
// public Overpass servers than asking them to compute the area themselves.
const MD_BOX = [37.88, -79.49, 39.73, -75.04];
async function placeShape(kind, name) {
  const key = `au:geo:${kind}:${name.toLowerCase()}`;
  const [cached] = await redis(["GET", key]);
  if (cached) return JSON.parse(cached);
  const q = kind === "county" ? (name === "Baltimore City" ? "Baltimore, Maryland, USA" : `${name}, Maryland, USA`) : `${name}, Maryland, USA`;
  const r = await fetchWithTimeout("https://nominatim.openstreetmap.org/search?" + new URLSearchParams({ q, format: "json", limit: "1", polygon_geojson: "1", polygon_threshold: "0.002", countrycodes: "us" }), {}, 20000);
  if (!r.ok) throw new Error("Couldn't look up the outline of " + name + " (" + r.status + ")");
  const hit = (await r.json())[0];
  if (!hit) throw new Error("Couldn't find " + name + " on the map");
  const bb = hit.boundingbox.map(Number); // [south, north, west, east]
  const shape = { box: [bb[0], bb[2], bb[1], bb[3]], geo: /Polygon/.test(hit.geojson?.type || "") ? hit.geojson : null };
  await redis(["SET", key, JSON.stringify(shape)]);
  return shape;
}
function inRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inShape(lat, lon, geo) {
  if (!geo || lat == null || lon == null) return true;
  const polys = geo.type === "Polygon" ? [geo.coordinates] : geo.coordinates;
  return polys.some(p => inRing(lon, lat, p[0]) && !p.slice(1).some(h => inRing(lon, lat, h)));
}

function osmToBiz(el, category, county) {
  const t = el.tags || {};
  if (!t.name || t.brand || t["brand:wikidata"]) return null;
  if (t["addr:state"] && !/^(MD|Maryland)$/i.test(t["addr:state"])) return null;
  const website = normUrl(t.website || t["contact:website"] || t.url || "");
  const street = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
  const city = t["addr:city"] || "";
  const social = [t["contact:facebook"], t["contact:instagram"], t.facebook, t.instagram].filter(Boolean).map(String);
  return {
    key: `osm:${String(el.type)[0]}${el.id}`,
    name: str(t.name, 200), category, county: county || "", city: str(city, 80),
    address: [street, city, t["addr:postcode"] ? `MD ${t["addr:postcode"]}` : ""].filter(Boolean).join(", "),
    phone: str(t.phone || t["contact:phone"] || t["contact:mobile"] || "", 40),
    email: str(t.email || t["contact:email"] || "", 120),
    website: website && !isDirectoryHost(website) ? website : "",
    listedUrl: website,
    social,
    source: "OpenStreetMap",
    sourceUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    rating: null, reviews: null, status: "",
    lat: el.lat ?? el.center?.lat ?? null, lon: el.lon ?? el.center?.lon ?? null,
    chain: false,
  };
}

export async function discoverOSM({ county, city, category, limit = 50 }) {
  const cat = CATEGORIES[category];
  if (!cat) throw new Error("Unknown category for OpenStreetMap: " + category);
  const shape = city ? await placeShape("city", city) : county ? await placeShape("county", county) : await placeShape("state", "Maryland").catch(() => ({ box: MD_BOX, geo: null }));
  const bb = shape.box.map(x => x.toFixed(4)).join(",");
  const filters = cat.osm.map(([k, v]) => `nwr["${oq(k)}"="${oq(v)}"]["name"][!"brand"][!"brand:wikidata"](${bb});`).join("");
  const q = `[out:json][timeout:40];(${filters});out center tags ${Math.min(600, limit * 8)};`;
  const els = await overpass(q);
  const out = [], seen = new Set();
  let outside = 0;
  for (const el of els) {
    const b = osmToBiz(el, category, county);
    if (!b || seen.has(b.key)) continue;
    if (!inShape(b.lat, b.lon, shape.geo)) { outside++; continue; }
    if (!b.city && city) b.city = city;
    seen.add(b.key); out.push(b);
  }
  // Businesses with a website first (they can be audited), then those without.
  out.sort((a, b) => (b.website ? 1 : 0) - (a.website ? 1 : 0));
  return { items: out.slice(0, limit), note: `${els.length} map records, ${outside} outside ${city || county || "Maryland"}` };
}

/* ---------------- Google Places (New) ---------------- */

export const placesReady = () => !!process.env.GOOGLE_PLACES_API_KEY;

export async function discoverPlaces({ county, city, category, limit = 40 }) {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) throw new Error("GOOGLE_PLACES_API_KEY is not set");
  const what = CATEGORIES[category]?.q || category;
  const where = city ? `${city}, Maryland` : county ? `${county}, Maryland` : "Maryland";
  const textQuery = `${what} in ${where}`;
  const fields = ["id", "displayName", "formattedAddress", "nationalPhoneNumber", "websiteUri", "rating", "userRatingCount",
    "businessStatus", "primaryTypeDisplayName", "addressComponents", "location", "googleMapsUri"].map(f => "places." + f).join(",") + ",nextPageToken";
  const out = []; let pageToken = "", pages = 0;
  const nameCount = new Map();
  while (out.length < limit && pages < 3) {
    const r = await fetchWithTimeout("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": fields },
      body: JSON.stringify({ textQuery, pageSize: 20, ...(pageToken ? { pageToken } : {}), regionCode: "US" }),
    }, 20000);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Google Places ${r.status}: ${j.error?.message || "request failed"}`);
    for (const p of j.places || []) {
      const comp = t => (p.addressComponents || []).find(c => (c.types || []).includes(t));
      const state = comp("administrative_area_level_1")?.shortText;
      if (state && state !== "MD") continue;
      const name = p.displayName?.text || "";
      nameCount.set(name.toLowerCase(), (nameCount.get(name.toLowerCase()) || 0) + 1);
      const website = normUrl(p.websiteUri || "");
      out.push({
        key: "gp:" + p.id, name: str(name, 200), category,
        county: comp("administrative_area_level_2")?.longText || county || "",
        city: comp("locality")?.longText || comp("sublocality")?.longText || city || "",
        address: str(p.formattedAddress || "", 200), phone: str(p.nationalPhoneNumber || "", 40), email: "",
        website: website && !isDirectoryHost(website) ? website : "", listedUrl: website, social: [],
        source: "Google Places", sourceUrl: p.googleMapsUri || "",
        rating: typeof p.rating === "number" ? p.rating : null,
        reviews: typeof p.userRatingCount === "number" ? p.userRatingCount : null,
        status: p.businessStatus || "", lat: p.location?.latitude ?? null, lon: p.location?.longitude ?? null,
        chain: false,
      });
    }
    pages++; pageToken = j.nextPageToken || ""; if (!pageToken) break;
  }
  for (const b of out) if ((nameCount.get(b.name.toLowerCase()) || 0) >= 3) b.chain = true;
  return { items: out.filter(b => b.status !== "CLOSED_PERMANENTLY").slice(0, limit), note: `query "${textQuery}"` };
}

/* ---------------- Existing Call Sheet business leads ---------------- */

export function discoverCallSheet({ county, city, limit = 60 }) {
  const items = businessLeads
    .filter(l => l.website)
    .filter(l => !county || l.county === county)
    .filter(l => !city || String(l.city).toLowerCase() === city.toLowerCase())
    .sort((a, b) => (isDirectoryHost(a.website) ? 1 : 0) - (isDirectoryHost(b.website) ? 1 : 0))
    .slice(0, limit)
    .map(l => ({
      key: "cs:" + l.id, name: l.name, category: l.category, county: l.county || "", city: l.city || "",
      address: l.address || "", phone: l.phone || "", email: "",
      website: isDirectoryHost(l.website) ? "" : normUrl(l.website), listedUrl: l.website,
      social: [l.facebook, l.instagram].filter(Boolean), source: "Maryland Call Sheet (Business leads)",
      sourceUrl: "", rating: l.google_rating ?? null, reviews: l.google_reviews ?? null, status: "", lat: null, lon: null,
      chain: false, callSheetId: l.id,
    }));
  return { items, note: `${items.length} existing leads with a listed website` };
}

/* ---------------- dispatcher ---------------- */

export async function discover({ source, county, city, category, limit }) {
  const src = source === "auto" || !source ? (placesReady() ? "places" : "osm") : source;
  let res;
  if (src === "places") res = await discoverPlaces({ county, city, category, limit });
  else if (src === "callsheet") res = discoverCallSheet({ county, city, limit });
  else res = await discoverOSM({ county, city, category, limit });
  for (const b of res.items) {
    if (!b.chain) b.chain = isChain(b.name);
    b.phone10 = phone10(b.phone);
  }
  return { source: src, ...res };
}

export function manualBusiness({ name, url, category, county, city, phone }) {
  const website = normUrl(url);
  return {
    key: "manual:" + uid(), name: str(name, 200) || (website ? new URL(website).hostname.replace(/^www\./, "") : "Unnamed"),
    category: str(category, 80) || "Uncategorized", county: str(county, 60), city: str(city, 80), address: "",
    phone: str(phone, 40), email: "", website: website && !isDirectoryHost(website) ? website : "", listedUrl: website,
    social: [], source: "Added by hand", sourceUrl: "", rating: null, reviews: null, status: "", lat: null, lon: null,
    chain: isChain(name),
  };
}

export { errText };
