/* SAPL milk testing — shared readings storage (localStorage only — no backend/database).
   The admin panel (milk-admin.html) writes readings here; the live display
   (milk-live.html) listens for changes and re-renders instantly. */

const SAPL_MILK_KEY = 'sapl_milk_readings';
const SAPL_MILK_DISPLAY_KEY = 'sapl_milk_displayed_id';
const SAPL_MILK_CHANNEL = 'sapl_milk_live';
const SAPL_MILK_HISTORY_LIMIT = 50;
const SAPL_TIMEZONE = 'Asia/Kolkata';

// Display order, units and indicative reference ranges for each parameter.
// "max only" parameters (Acidity upper bound, Added Water) use min: 0.
const SAPL_MILK_PARAMS = [
  { key: 'fat',        label: 'Fat',         unit: '%',      decimals: 2, min: 3.5,  max: 7.0,  scaleMax: 10 },
  { key: 'snf',        label: 'SNF',         unit: '%',      decimals: 2, min: 8.5,  max: 9.5,  scaleMax: 12, sub: 'Solids-Not-Fat' },
  { key: 'protein',    label: 'Protein',     unit: '%',      decimals: 2, min: 3.0,  max: 4.0,  scaleMax: 6 },
  { key: 'lactose',    label: 'Lactose',     unit: '%',      decimals: 2, min: 4.4,  max: 5.0,  scaleMax: 7 },
  { key: 'acidity',    label: 'Acidity',     unit: '% LA',   decimals: 3, min: 0.12, max: 0.16, scaleMax: 0.30, sub: 'as lactic acid' },
  { key: 'addedWater', label: 'Added Water', unit: '%',      decimals: 1, min: 0,    max: 0,    scaleMax: 20 }
];

function saplMilkGetReadings(){
  try{ return JSON.parse(localStorage.getItem(SAPL_MILK_KEY)) || []; }
  catch(e){ return []; }
}

function saplMilkGetLatest(){
  const readings = saplMilkGetReadings();
  return readings.length ? readings[0] : null;
}

/* The live display shows the latest result unless an earlier sample has been
   picked in the admin panel ("Show on display"). Publishing a new result
   clears that choice, so fresh results always go live. History order is never
   changed by this. */
function saplMilkGetDisplayed(){
  const readings = saplMilkGetReadings();
  const pinned = localStorage.getItem(SAPL_MILK_DISPLAY_KEY);
  return (pinned && readings.find(r => r.id === pinned)) || readings[0] || null;
}

function saplMilkShowOnDisplay(id){
  localStorage.setItem(SAPL_MILK_DISPLAY_KEY, id);
  saplMilkBroadcast();
}

function saplMilkFindBySampleId(sampleId){
  const wanted = String(sampleId || '').trim().toUpperCase();
  return wanted ? saplMilkGetReadings().find(r => (r.sampleId || '').toUpperCase() === wanted) || null : null;
}

function saplMilkSaveReadings(readings){
  localStorage.setItem(SAPL_MILK_KEY, JSON.stringify(readings.slice(0, SAPL_MILK_HISTORY_LIMIT)));
  saplMilkBroadcast();
}

function saplMilkPublish(reading){
  const readings = saplMilkGetReadings();
  readings.unshift(reading);
  localStorage.removeItem(SAPL_MILK_DISPLAY_KEY);
  saplMilkSaveReadings(readings);
  return reading;
}

function saplMilkDelete(id){
  if(localStorage.getItem(SAPL_MILK_DISPLAY_KEY) === id) localStorage.removeItem(SAPL_MILK_DISPLAY_KEY);
  saplMilkSaveReadings(saplMilkGetReadings().filter(r => r.id !== id));
}

function saplMilkGenerateSampleId(){
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: SAPL_TIMEZONE }).format(new Date()).replace(/-/g, '');
  const prefix = 'MT-' + ymd + '-';
  let max = 0;
  saplMilkGetReadings().forEach(r => {
    if((r.sampleId || '').startsWith(prefix)) max = Math.max(max, parseInt(r.sampleId.slice(prefix.length), 10) || 0);
  });
  return prefix + String(max + 1).padStart(3, '0');
}

// 'normal' | 'low' | 'high' | null (no value)
function saplMilkStatus(param, value){
  if(value === null || value === undefined || isNaN(value)) return null;
  if(value < param.min) return 'low';
  if(value > param.max) return 'high';
  return 'normal';
}

/* Live sync: BroadcastChannel for same-browser tabs, the `storage` event as a
   fallback, and a light poll for environments where neither fires (file://). */
let saplMilkBc = null;
try{ saplMilkBc = new BroadcastChannel(SAPL_MILK_CHANNEL); }catch(e){}

function saplMilkBroadcast(){
  if(saplMilkBc) saplMilkBc.postMessage('updated');
}

// Calls onChange(displayedReading) whenever the results or the displayed sample change.
function saplMilkSubscribe(onChange){
  const snapshot = () => localStorage.getItem(SAPL_MILK_KEY) + '|' + localStorage.getItem(SAPL_MILK_DISPLAY_KEY);
  let lastRaw = snapshot();
  const check = () => {
    const raw = snapshot();
    if(raw !== lastRaw){ lastRaw = raw; onChange(saplMilkGetDisplayed()); }
  };
  if(saplMilkBc) saplMilkBc.addEventListener('message', check);
  window.addEventListener('storage', e => { if(e.key === SAPL_MILK_KEY || e.key === SAPL_MILK_DISPLAY_KEY || e.key === null) check(); });
  setInterval(check, 2000);
}

/* Date/time helpers — always rendered in Indian Standard Time. */
// { hms: '04:05:09', ampm: 'PM' }
function saplTimeParts(d){
  const parts = new Intl.DateTimeFormat('en-IN', { timeZone: SAPL_TIMEZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }).formatToParts(d);
  const get = type => (parts.find(p => p.type === type) || {}).value || '';
  return { hms: get('hour') + ':' + get('minute') + ':' + get('second'), ampm: get('dayPeriod').toUpperCase() };
}

function saplFormatDate(d){
  return new Intl.DateTimeFormat('en-IN', { timeZone: SAPL_TIMEZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}

function saplFormatDateTime(d){
  return new Intl.DateTimeFormat('en-IN', { timeZone: SAPL_TIMEZONE, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).format(d);
}

function saplRelativeTime(d){
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if(s < 10) return 'just now';
  if(s < 60) return s + ' sec ago';
  const m = Math.floor(s / 60);
  if(m < 60) return m + ' min ago';
  const h = Math.floor(m / 60);
  if(h < 24) return h + ' hr ago';
  const days = Math.floor(h / 24);
  return days + (days === 1 ? ' day ago' : ' days ago');
}
