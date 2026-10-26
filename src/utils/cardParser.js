// Turns the raw OCR text of a business (visiting) card into lead fields.
// Used by the offline scanner; the AI scanner returns fields directly.
// Heuristics are tuned for Indian business cards; the user always reviews the result.

const EMAIL_REGEX = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const WEBSITE_REGEX = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|in|co\.in|net|org|biz|io|co|info|org\.in|net\.in)\b(?:\/[^\s,;]*)?/i;
const PHONE_REGEX = /\+?\d[\d\s\-().\/]{6,}\d/g;
const PIN_REGEX = /\b\d{3}\s?\d{3}\b/;
const FAX_REGEX = /\bfax\b/i;
// "Tel:", "Mob:", "Ph.", "M:", "Cell" ... at the start of a line or after a space
const PHONE_LABEL_REGEX = /(^|\s)(tel|telephone|mob|mobile|ph|phone|cell|fax|m|t|p)\s*[:.]/i;
// Certifications and other text that is never part of an address
const NOISE_REGEX = /\b(iso|ohsas|gst(in)?|cin|pan)\b\s*[:\-]?\s*[\w\-:]*/gi;

const COMPANY_WORDS =
  /\b(pvt|private|ltd|limited|llp|inc|corp|corporation|company|industries|industry|technologies|technology|tech|solutions|engineering|engineers|enterprises|systems|group|automation|international|works|manufacturing|logistics|infra|infrastructure|associates|traders|trading|exports|motors|robotics|safety)\b/i;

const DESIGNATION_WORDS =
  /\b(manager|director|engineer|head|ceo|cto|coo|cfo|founder|co-founder|owner|proprietor|partner|president|executive|officer|consultant|lead|chairman|md|gm|agm|dgm|vp|vice|sales|purchase|purchasing|procurement|marketing|operations?|business|plant|supervisor|in-?charge|specialist|analyst|associate|administrator|coordinator|chief|business development|hr|ehs|hse|maintenance|production|quality)\b/i;

const ADDRESS_WORDS =
  /\b(road|rd|street|st|nagar|floor|flr|plot|sector|midc|gidc|estate|park|building|bldg|near|opp|opposite|marg|lane|area|phase|block|tower|village|dist|district|taluka|tal|chowk|complex|society|highway|hwy|unit|shop|office no|no\.)\b/i;
// States/country: part of an address line, but also common in company names ("... India Pvt. Ltd.")
const REGION_WORDS =
  /\b(india|maharashtra|gujarat|karnataka|tamil nadu|telangana|haryana|uttar pradesh|rajasthan|madhya pradesh|west bengal|punjab|kerala|andhra pradesh|odisha)\b/i;

const CITIES = [
  'Navi Mumbai', 'New Delhi', 'Mumbai', 'Pune', 'Delhi', 'Bengaluru', 'Bangalore', 'Chennai', 'Hyderabad', 'Secunderabad',
  'Kolkata', 'Ahmedabad', 'Surat', 'Vadodara', 'Baroda', 'Rajkot', 'Nashik', 'Nagpur', 'Aurangabad', 'Thane', 'Bhiwandi',
  'Kalyan', 'Vasai', 'Palghar', 'Gurugram', 'Gurgaon', 'Noida', 'Greater Noida', 'Faridabad', 'Ghaziabad', 'Manesar',
  'Chandigarh', 'Mohali', 'Ludhiana', 'Jalandhar', 'Jaipur', 'Indore', 'Bhopal', 'Pithampur', 'Coimbatore', 'Hosur',
  'Sriperumbudur', 'Kochi', 'Cochin', 'Visakhapatnam', 'Vizag', 'Lucknow', 'Kanpur', 'Goa', 'Vapi', 'Silvassa', 'Daman',
  'Ankleshwar', 'Bharuch', 'Chakan', 'Pimpri', 'Chinchwad', 'Ranjangaon', 'Kolhapur', 'Satara', 'Sangli', 'Belgaum',
  'Belagavi', 'Mysuru', 'Mysore', 'Madurai', 'Trichy', 'Tiruchirappalli', 'Raipur', 'Bhilai', 'Jamshedpur', 'Ranchi',
  'Bhubaneswar', 'Guwahati', 'Patna', 'Dehradun', 'Haridwar', 'Rudrapur', 'Baddi', 'Sanand', 'Halol', 'Dahej', 'Mundra',
];

const titleCase = (text) => text.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());

/** ALL-CAPS lines are common on cards; make them readable unless they are short acronyms. */
const tidyCase = (text) => (text.length > 4 && text === text.toUpperCase() && /[A-Z]{3}/.test(text) ? titleCase(text) : text);

const stripLabel = (line) =>
  line.replace(/^\s*(name|designation|company|e-?mail|email id|mob(ile)?|m|tel|t|ph(one)?|p|cell|web(site)?|w|add(ress)?|a)\s*[:.\-]\s*/i, '');

const digitsOf = (text) => text.replace(/\D/g, '');

/** Common OCR slips: "ldemitsu" -> "Idemitsu" (l/I at the start of a capitalised word). */
const fixOcrLetters = (text) => text.replace(/\bl(?=[bcdfghjkmnpqrstvwxz][a-z])/g, 'I');

/** Removes short lowercase OCR noise before the first real word, e.g. "im Idemitsu" -> "Idemitsu". */
const trimLeadingNoise = (text) => text.replace(/^(?:[a-z]{1,4}\s+)+(?=[A-Z0-9])/, '').replace(/^[^A-Za-z0-9]+/, '');

/** Removes trailing OCR noise such as a stray letter or punctuation. */
const trimTrailingNoise = (text) => text.replace(/[\s|;:,\-_=~]+$/, '').replace(/\s+[A-Za-z]$/, '').replace(/\s+\.$/, '');

/** Normalises a phone number found on a card; returns '' if it does not look like one. */
function normalisePhone(raw) {
  const printed = raw.trim();
  let digits = digitsOf(printed);
  if (digits.length < 8 || digits.length > 13) return '';
  // Indian mobile: 10 digits starting 6-9, optionally with 91 / 0 in front
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]/.test(digits.slice(1))) digits = digits.slice(1);
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  // Landlines and other numbers: keep them as printed (the grouping carries the STD code)
  return printed.replace(/[^\d\s\-+()]/g, '').replace(/\s+/g, ' ').trim();
}

const isMobile = (phone) => /^\+91 [6-9]/.test(phone);

/** Joins an email that OCR split with spaces, e.g. "amit.patil. 1100@idemitsu.com". */
const joinEmailParts = (line) => line.replace(/\s*([.@_])\s*/g, '$1');

/** A person's name: the leading run of Title-case words / initials (drops noise after it). */
function nameFrom(line) {
  const words = tidyCase(stripLabel(line)).split(/\s+/);
  const kept = [];
  for (const word of words) {
    if (/^[A-Z][a-z]+\.?$/.test(word) || /^[A-Z]\.?$/.test(word) || /^(Dr|Mr|Ms|Mrs)\.?$/.test(word)) kept.push(word);
    else break;
  }
  return kept.length >= 2 && kept.some((w) => w.replace('.', '').length > 1) ? kept.join(' ') : '';
}

function findCity(text) {
  const lower = text.toLowerCase();
  for (const city of CITIES) {
    if (new RegExp(`\\b${city.toLowerCase()}\\b`).test(lower)) return city;
  }
  // "Something - 411001": take the word(s) right before the PIN code.
  const match = text.match(/([A-Za-z][A-Za-z ]{2,30}?)\s*[-–,]?\s*\d{3}\s?\d{3}\b/);
  return match ? titleCase(match[1].trim().split(/\s+/).slice(-2).join(' ')) : '';
}

/**
 * @param {string} rawText OCR output
 * @returns {{ name, designation, companyName, email, contactNumber, alternateNumber, website, address, companyLocation }}
 */
export function parseCardText(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/[|_~`'"“”‘’<>{}[\]®©™]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 2 && /[A-Za-z0-9]/.test(l));

  const emails = [];
  for (const line of lines) {
    if (!line.includes('@')) continue;
    for (const email of joinEmailParts(line).match(EMAIL_REGEX) || []) {
      // Drop a label glued to the address, e.g. "E-mail:amit@x.com" or "Emailamit@x.com"
      const cleaned = email.replace(/^e-?mail(id)?[:.]?/i, '').toLowerCase();
      if (!emails.includes(cleaned)) emails.push(cleaned);
    }
  }

  // Phones: skip email lines and fax numbers (often on the same line as the phone)
  const phones = [];
  for (const line of lines) {
    if (line.includes('@')) continue;
    const beforeFax = line.split(FAX_REGEX)[0];
    for (const match of beforeFax.match(PHONE_REGEX) || []) {
      const digits = digitsOf(match);
      if (digits.length === 6) continue; // PIN code
      if (/\d{4}:\d{4}/.test(match)) continue; // ISO 9001:2015
      const phone = normalisePhone(match);
      if (phone && !phones.some((p) => digitsOf(p).slice(-8) === digits.slice(-8))) phones.push(phone);
    }
  }
  phones.sort((a, b) => Number(isMobile(b)) - Number(isMobile(a)));

  const websiteLine = lines.find((l) => !l.includes('@') && WEBSITE_REGEX.test(l));
  let website = websiteLine ? websiteLine.match(WEBSITE_REGEX)[0].replace(/[.,;]+$/, '') : '';
  if (website && !/^https?:\/\//i.test(website) && !/^www\./i.test(website)) website = `www.${website}`;

  const isContactLine = (l) =>
    l.includes('@') || WEBSITE_REGEX.test(l) || PHONE_LABEL_REGEX.test(l) || digitsOf(l.replace(PIN_REGEX, '')).length >= 8;

  const companyLine = lines.find((l) => COMPANY_WORDS.test(l) && !isContactLine(l) && !ADDRESS_WORDS.test(l) && l.length <= 80);
  const designationIndex = lines.findIndex(
    (l) => DESIGNATION_WORDS.test(l) && !isContactLine(l) && !/\d/.test(l) && l.length <= 70 && l !== companyLine,
  );
  const designationLine = designationIndex >= 0 ? lines[designationIndex] : '';

  const nameCandidate = (l) =>
    l !== companyLine &&
    l !== designationLine &&
    !isContactLine(l) &&
    !/\d/.test(l) &&
    !ADDRESS_WORDS.test(l) &&
    !REGION_WORDS.test(l) &&
    !COMPANY_WORDS.test(l) &&
    !DESIGNATION_WORDS.test(l) &&
    l.length <= 50
      ? nameFrom(l)
      : '';
  // The name is usually just above the designation; otherwise the first name-like line.
  let name = designationIndex > 0 ? nameCandidate(lines[designationIndex - 1]) : '';
  let nameLine = name ? lines[designationIndex - 1] : '';
  if (!name) {
    nameLine = lines.find((l) => nameCandidate(l)) || '';
    name = nameLine ? nameCandidate(nameLine) : '';
  }

  // Address: lines with a PIN code or address words, plus a line just above them that looks like
  // the start of an address ("N-31, Additional Patalganga,"). Phone, email and web lines are never included.
  const used = new Set([nameLine, designationLine, companyLine]);
  const isAddressish = (l) =>
    !used.has(l) && !isContactLine(l) && (PIN_REGEX.test(l) || ADDRESS_WORDS.test(l) || (REGION_WORDS.test(l) && /,/.test(l)));
  const addressIdx = lines.map((l, i) => (isAddressish(l) ? i : -1)).filter((i) => i >= 0);
  if (addressIdx.length) {
    const above = addressIdx[0] - 1;
    if (above >= 0 && !used.has(lines[above]) && !isContactLine(lines[above]) && /\d/.test(lines[above]) && /,/.test(lines[above])) {
      addressIdx.unshift(above);
    }
  }
  const address = addressIdx
    .map((i) => trimTrailingNoise(stripLabel(lines[i]).replace(NOISE_REGEX, '').trim()))
    .filter(Boolean)
    .join(', ')
    .replace(/,\s*,/g, ',')
    .replace(/,(?=\S)/g, ', ')
    .replace(/\s+/g, ' ');

  const clean = (text) => (text ? trimTrailingNoise(trimLeadingNoise(fixOcrLetters(tidyCase(stripLabel(text))))) : '');

  return {
    name,
    designation: clean(designationLine),
    companyName: clean(companyLine),
    email: emails[0] || '',
    contactNumber: phones[0] || '',
    alternateNumber: phones[1] || '',
    website: website.toLowerCase(),
    address: address.slice(0, 400),
    companyLocation: findCity(address || lines.join('\n')),
  };
}
