const CUISINES = ['Pizza','Burgers','Mexican','Chinese','Thai','Japanese','Italian','Indian','BBQ','Sushi','Mediterranean','Vietnamese','Korean','American','Breakfast','Seafood','Dessert','Boba','Bars','Smoothies/Juice','Coffee'];
const CUISINES_SHOWN = 8; // chips on Pick for me (rest behind "More") and the group mood step
const SOLO_SPOTS = 3;
const SOLO_PRICES = ['$', '$$', '$$$'].map(p => ({ label: p, value: p }));
const SOLO_DISTANCES = [ // miles
  { label: 'Walkable', value: 1 },
  { label: 'Short drive', value: 5 },
  { label: 'Anywhere', value: 25 },
];
const PRICES = ['$','$$','$$$','$$$$'];
function icon(name, sizeClass = 'icon-md') { return `<svg class="icon ${sizeClass}"><use href="#i-${name}"></use></svg>`; }
const DIETARY_OPTIONS = ['Gluten-Free', 'Vegetarian'];
function foodIcon(sizeClass = 'icon-md') { return icon('ramen', sizeClass); }

// Real Places photo when we have one (proxied server-side so the API key
// never reaches the browser), falling back to the ramen placeholder icon —
// Places doesn't guarantee every listing has a photo.
function placePhotoUrl(spot, width = 500) {
  return spot.photoRef ? `/api/restaurants?photo=${encodeURIComponent(spot.photoRef)}&w=${width}` : null;
}

// One-tap Been There / Wish List buttons, reused on every card that shows a
// restaurant (solo results, detail, swipe cards, match, session-end).
function quickSaveButtonsHTML() {
  return `
    <div class="quick-save-row">
      <button type="button" class="quick-save-btn" data-quick-save="been">
        <svg class="icon icon-xs"><use href="#i-bookmark"></use></svg><span>Been There</span>
      </button>
      <button type="button" class="quick-save-btn" data-quick-save="wish">
        <svg class="icon icon-xs"><use href="#i-clipboard-heart"></use></svg><span>Wish List</span>
      </button>
    </div>
  `;
}

function wireQuickSaveButtons(root, spot) {
  const beenBtn = root.querySelector('[data-quick-save="been"]');
  const wishBtn = root.querySelector('[data-quick-save="wish"]');
  const stopSwipe = (e) => e.stopPropagation();

  const wire = (btn, addFn, savedLabel) => {
    if (!btn) return;
    // Swipe cards bind drag gestures on pointerdown at the card
    // level — stop those from reaching the card so tapping the button
    // doesn't also start a swipe.
    btn.addEventListener('pointerdown', stopSwipe);
    btn.onclick = async (e) => {
      e.stopPropagation();
      if (!state.currentUser) { toast('Log in to save places'); return; }
      if (btn.classList.contains('saved')) return;
      btn.disabled = true;
      try {
        const r = await addFn(spot);
        if (r.ok) {
          btn.classList.add('saved');
          toast(savedLabel);
        } else {
          toast('Could not save');
        }
      } catch (err) {
        toast('Could not save');
      } finally {
        btn.disabled = false;
      }
    };
  };
  wire(beenBtn, addBeenThere, 'Marked as visited');
  wire(wishBtn, addWishList, 'Added to wish list');
}

const TOPBAR_SCREENS = new Set(['home', 'lobby', 'room', 'match']);
// Sub-pages reached from Profile keep the Profile tab lit.
const NAV_TAB_FOR = { wishlist: 'profile', friends: 'profile', settings: 'profile' };
const BOTTOM_NAV_SCREENS = new Set(['home', 'saved', 'wishlist', 'friends', 'profile', 'settings']);

let PUSHER_CONFIG = null;
async function getPusherConfig() {
  if (PUSHER_CONFIG !== null) return PUSHER_CONFIG;
  try {
    const r = await fetch('/api/config');
    if (!r.ok) { PUSHER_CONFIG = false; return false; }
    PUSHER_CONFIG = await r.json();
    return PUSHER_CONFIG;
  } catch (e) { PUSHER_CONFIG = false; return false; }
}

function getOrCreateVoterId() {
  let id = localStorage.getItem('forknife:voterId');
  if (!id) {
    id = 'v_' + Math.random().toString(36).slice(2, 12);
    localStorage.setItem('forknife:voterId', id);
  }
  return id;
}

// Fallback display name for anonymous group-room participants (no account
// needed to join a swipe room via a shared link).
function getOrCreateAnonName() {
  let name = localStorage.getItem('forknife:anonName');
  if (!name) {
    const adjectives = ['Hungry', 'Picky', 'Curious', 'Easy', 'Snacky', 'Choosy', 'Ready', 'Patient'];
    const nouns = ['Diner', 'Friend', 'Guest', 'Pal', 'Eater', 'Voter'];
    name = `${adjectives[Math.floor(Math.random() * adjectives.length)]} ${nouns[Math.floor(Math.random() * nouns.length)]}`;
    localStorage.setItem('forknife:anonName', name);
  }
  return name;
}

const state = {
  solo: {
    location: '',
    cuisines: new Set(),
    vetoes: new Set(),
    price: '$$',
    distance: 5,
    results: [],
    seenIds: new Set(),
    radiusBoost: 0,
  },
  group: {
    roomCode: null,
    isHost: false,
    location: '',
    price: '$$',
    distance: 5,
    answers: null, // { cravings: Set, text, dietary: Set, sent } for the current room
    candidates: [],
    swipeIndex: 0,
    myVotes: {},
    matchedSpots: [],
    voterId: getOrCreateVoterId(),
    pusherClient: null,
    channel: null,
    avatars: {}, // public id -> photo, for this room
    stillSwiping: [], // first names of people the room is waiting on
    round: 1, // goes up each time the room swipes "6 more"
    roundStart: 0, // where this round begins in candidates
    chosenShown: false,
    lastSwipe: null, // { spotId, vote }, what Undo takes back
    seenMatches: new Set(), // so "Next Match" doesn't reopen the same one
    pollInterval: null,
    tallyBySpot: {},
  },
  lastMatch: null,
  recents: JSON.parse(localStorage.getItem('forknife:recents') || '[]'),
  currentUser: null,
  dietaryPreferences: new Set(),
  beenThereCount: 0,
  wishlistCount: 0,
  authMode: 'login',
  viewingFriend: null,
};

function $(sel) { return document.querySelector(sel); }
function $$(sel) { return document.querySelectorAll(sel); }

function show(screenId) {
  $$('.screen').forEach(s => s.classList.remove('active'));
  $(`#screen-${screenId}`).classList.add('active');
  // The match screen paints the whole page Electricity (see styles.css).
  document.documentElement.dataset.screen = screenId;
  $('meta[name="theme-color"]').content = screenId === 'match' ? '#FFBB33' : '#FFFFFF';
  if (screenId === 'home') renderGreeting();
  $('#topbar').hidden = !TOPBAR_SCREENS.has(screenId);
  const showNav = BOTTOM_NAV_SCREENS.has(screenId);
  const navWasShown = !$('#bottom-nav').hidden;
  $('#bottom-nav').hidden = !showNav;
  document.body.classList.toggle('has-bottom-nav', showNav);
  $$('#bottom-nav button').forEach(b => b.classList.toggle('active', b.dataset.nav === (NAV_TAB_FOR[screenId] || screenId)));
  if (showNav) moveNavPill([...$$('#bottom-nav button')].findIndex(b => b.classList.contains('active')), navWasShown);
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function renderGreeting() {
  const first = state.currentUser?.name?.trim().split(/\s+/)[0];
  $('#home-greeting').textContent = first ? `Hi ${first}` : '';
  $('#home-greeting').hidden = !first;
}

/* ---------- Motion ---------- */
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// iOS only shows :active styles when the page listens for touches
document.addEventListener('touchstart', () => {}, { passive: true });

// Chips are redrawn on every tap, so find the new one by its label and pop it
const CHIP_ROWS = '.pill-row, .dietary-row, .price-pills, .segmented';
let tappedChip = null;
document.addEventListener('click', (e) => {
  const chip = e.target.closest?.('button');
  const row = chip?.closest(CHIP_ROWS);
  tappedChip = row && !chip.classList.contains('selected') ? { row, label: chip.textContent } : null;
}, true);
document.addEventListener('click', () => {
  if (!tappedChip) return;
  const { row, label } = tappedChip;
  tappedChip = null;
  const chip = [...row.children].find(b => b.textContent === label && b.classList.contains('selected'));
  if (chip) chip.classList.add('pop');
});

function setLoading(on) { $('#loading').hidden = !on; }

function moveNavPill(tab, wasShown) {
  const nav = $('#bottom-nav');
  const pill = $('#nav-pill');
  const from = nav.style.getPropertyValue('--tab');
  // Appearing with the bar: start in place instead of sliding across
  pill.style.transition = wasShown ? '' : 'none';
  nav.style.setProperty('--tab', tab);
  if (!wasShown) { pill.getBoundingClientRect(); pill.style.transition = ''; }
  else if (from !== String(tab) && !reducedMotion.matches) {
    pill.animate([{ scale: '1 1' }, { scale: '1.25 0.84' }, { scale: '1 1' }], { duration: 280, easing: 'ease-out' });
  }
}

function confettiBurst() {
  if (reducedMotion.matches) return;
  const layer = document.createElement('div');
  layer.className = 'confetti';
  layer.setAttribute('aria-hidden', 'true');
  const originX = window.innerWidth / 2;
  const originY = window.innerHeight * 0.32;
  for (let i = 0; i < 48; i++) {
    const piece = document.createElement('i');
    piece.style.cssText = `left:${originX}px;top:${originY}px;background:${i % 2 ? '#D8631F' : '#FFBB33'}`;
    layer.appendChild(piece);
    const angle = Math.random() * Math.PI * 2;
    const reach = 90 + Math.random() * 170;
    const x = Math.cos(angle) * reach;
    const y = Math.sin(angle) * reach - 60;
    const spin = Math.random() * 720 - 360;
    piece.animate([
      { transform: 'translate(0, 0) scale(0.4)', opacity: 1, easing: 'cubic-bezier(0.1, 0.8, 0.4, 1)' },
      { transform: `translate(${x}px, ${y}px) rotate(${spin}deg)`, opacity: 1, offset: 0.45, easing: 'ease-in' },
      { transform: `translate(${x * 1.15}px, ${y + 240}px) rotate(${spin * 1.6}deg)`, opacity: 0 },
    ], { duration: 1000, delay: 180, fill: 'both' });
  }
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 1300);
}

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.hidden = true, ms);
}

function renderPills(containerId, items, selectedSet, modifier, oppositeSet) {
  const c = $(containerId);
  c.innerHTML = '';
  items.forEach(item => {
    const b = document.createElement('button');
    b.className = 'pill' + (selectedSet.has(item) ? (modifier === 'veto' ? ' veto' : ' selected') : '');
    b.textContent = item;
    b.type = 'button';
    b.onclick = () => {
      if (selectedSet.has(item)) selectedSet.delete(item);
      else {
        selectedSet.add(item);
        if (oppositeSet) oppositeSet.delete(item);
      }
      renderPills(containerId, items, selectedSet, modifier, oppositeSet);
      if (oppositeSet) {
        const oppId = containerId === '#solo-cuisines' ? '#solo-vetoes' : '#solo-cuisines';
        const oppMod = oppId.includes('veto') ? 'veto' : null;
        renderPills(oppId, items, oppositeSet, oppMod, selectedSet);
      }
      if (containerId === '#solo-cuisines') {
        $('#solo-cuisine-count').textContent = selectedSet.size ? `${selectedSet.size} picked` : 'tap any that fit';
      }
    };
    c.appendChild(b);
  });
}

function renderDietary(containerId, selectedSet, onToggle) {
  const c = $(containerId);
  c.innerHTML = '';
  DIETARY_OPTIONS.forEach(opt => {
    const b = document.createElement('button');
    b.className = 'dietary-chip' + (selectedSet.has(opt) ? ' selected' : '');
    b.type = 'button';
    b.textContent = opt;
    b.onclick = () => onToggle(opt);
    c.appendChild(b);
  });
}

function wirePreferencesSearch(inputId, pillRowId) {
  const input = $(inputId);
  if (!input || input._wired) return;
  input._wired = true;
  input.oninput = () => {
    const q = input.value.trim().toLowerCase();
    $$(`${pillRowId} .pill`).forEach(pill => {
      pill.hidden = q.length > 0 && !pill.textContent.toLowerCase().includes(q);
    });
  };
}

function renderPrice(containerId, selected, onChange) {
  const c = $(containerId);
  c.innerHTML = '';
  PRICES.forEach(p => {
    const b = document.createElement('button');
    b.className = 'price-pill' + (selected === p ? ' selected' : '');
    b.textContent = p;
    b.type = 'button';
    b.onclick = () => onChange(p);
    c.appendChild(b);
  });
}

function renderSegmented(containerId, options, selected, onChange) {
  const c = $(containerId);
  c.innerHTML = '';
  options.forEach(({ label, value }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.className = value === selected ? 'selected' : '';
    b.setAttribute('aria-pressed', value === selected);
    b.onclick = () => onChange(value);
    c.appendChild(b);
  });
}

// Eight chips plus "More". Anything already picked stays visible when collapsed.
function renderSoloCuisines() {
  const { cuisines, vetoes, showAllCuisines } = state.solo;
  const items = CUISINES.filter((c, i) => showAllCuisines || i < CUISINES_SHOWN || cuisines.has(c));
  const row = $('#solo-cuisines');
  row.innerHTML = '';
  const addChip = (label, className, onclick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.textContent = label;
    b.onclick = onclick;
    row.appendChild(b);
    return b;
  };
  items.forEach(item => {
    const picked = cuisines.has(item);
    addChip(item, 'pill' + (picked ? ' selected' : ''), () => {
      if (picked) cuisines.delete(item);
      else { cuisines.add(item); vetoes.delete(item); }
      buildSoloScreen();
    }).setAttribute('aria-pressed', picked);
  });
  addChip(showAllCuisines ? 'Less' : 'More', 'pill-more', () => {
    state.solo.showAllCuisines = !showAllCuisines;
    $('#solo-preferences-search').value = '';
    buildSoloScreen();
  }).setAttribute('aria-expanded', !!showAllCuisines);

  const search = $('#solo-preferences-search');
  search.hidden = !showAllCuisines;
  if (search.oninput) search.oninput(); // keep an active filter applied
  $('#solo-cuisine-count').textContent = cuisines.size ? `${cuisines.size} picked` : 'tap any that fit';
}

function renderDietaryLine() {
  const prefs = DIETARY_OPTIONS.filter(o => getDietaryPrefs().has(o)).reverse();
  const text = prefs.join(' and ').toLowerCase();
  const line = $('#solo-dietary-line');
  line.hidden = !prefs.length;
  line.textContent = `${text.charAt(0).toUpperCase()}${text.slice(1)}, from your profile`;
}

// The API adds dietary preferences to every craving's search.
function soloSearchTerms() {
  return [...getDietaryPrefs(), ...state.solo.cuisines];
}

function buildSoloScreen() {
  wirePreferencesSearch('#solo-preferences-search', '#solo-cuisines');
  renderSoloCuisines();
  renderPills('#solo-vetoes', CUISINES, state.solo.vetoes, 'veto', state.solo.cuisines);
  renderDietaryLine();
  renderSegmented('#solo-price', SOLO_PRICES, state.solo.price, (p) => { state.solo.price = p; buildSoloScreen(); });
  renderSegmented('#solo-distance', SOLO_DISTANCES, state.solo.distance, (d) => { state.solo.distance = d; buildSoloScreen(); });
}

function buildGroupSetupScreen() {
  renderPrice('#group-price', state.group.price, (p) => { state.group.price = p; buildGroupSetupScreen(); });
}

function paintSlider(el) {
  el.style.setProperty('--fill', `${((el.value - el.min) / (el.max - el.min)) * 100}%`);
}
$$('input[type="range"]').forEach(paintSlider);

$('#group-distance').oninput = (e) => {
  paintSlider(e.target);
  state.group.distance = parseInt(e.target.value);
  $('#group-dist-out').textContent = `${state.group.distance} mi`;
};

$('#home-pick').onclick = () => { buildSoloScreen(); show('solo'); };
$('#home-start-room').onclick = () => $('#create-room-btn').click();
$('#home-join-room').onclick = () => { show('group-start'); $('#room-code-input').focus(); };

$$('.back-btn').forEach(b => {
  b.onclick = () => {
    disconnectRoom();
    show(b.dataset.back);
  };
});

$('#info-btn').onclick = () => $('#info-modal').showModal();
$('#close-info').onclick = () => $('#info-modal').close();

function wireUseMyLocationButton(buttonId, inputId, { reverseGeocode = true } = {}) {
  const btn = $(buttonId);
  if (!btn) return;
  const idleLabel = btn.textContent;
  btn.onclick = () => {
    if (!navigator.geolocation) { toast('Geolocation not available'); return; }
    btn.textContent = 'Locating…';
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        const input = $(inputId);
        input.dataset.coords = `${latitude},${longitude}`;
        if (reverseGeocode) {
          try {
            const r = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${latitude}&lon=${longitude}&format=json`);
            const data = await r.json();
            const addr = data.address;
            input.value = addr.neighbourhood || addr.suburb || addr.city_district || addr.city || addr.town || `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
          } catch {
            input.value = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
          }
        } else {
          input.value = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
        }
        btn.textContent = 'Location set ✓';
      },
      (err) => {
        btn.textContent = idleLabel;
        toast(err.message ? `Location error: ${err.message}` : 'Could not get location');
      }
    );
  };
  // A manual edit after "Use My Location" must force a fresh geocode of the
  // typed text next search, not silently keep searching around the old fix.
  const input = $(inputId);
  input.addEventListener('input', () => {
    delete input.dataset.coords;
    btn.textContent = idleLabel;
  });
}

wireUseMyLocationButton('#use-my-location', '#solo-location');
wireUseMyLocationButton('#use-my-location-group', '#group-location', { reverseGeocode: false });

$('#solo-find').onclick = async () => {
  const loc = $('#solo-location').value.trim();
  if (!loc) { toast('Where are you?'); return; }
  state.solo.location = loc;
  state.solo.seenIds = new Set();
  state.solo.radiusBoost = 0;
  await runSoloSearch();
};

async function runSoloSearch() {
  const btn = $('#solo-find');
  btn.disabled = true;
  btn.querySelector('span').textContent = 'Thinking…';
  setLoading(true);

  try {
    const effectiveDistance = Math.min(50, state.solo.distance + state.solo.radiusBoost);
    const data = await fetchRestaurants({
      location: state.solo.location,
      coords: $('#solo-location').dataset.coords,
      cuisines: soloSearchTerms(),
      vetoes: Array.from(state.solo.vetoes),
      price: state.solo.price,
      distance: effectiveDistance,
      count: SOLO_SPOTS,
      explain: true, // ask Claude why each one fits
      excludeIds: Array.from(state.solo.seenIds),
    });
    if (!data.restaurants.length) {
      toast('Nothing matched. Try going further or changing the craving.', 3500);
      return;
    }
    state.solo.results = data.restaurants;
    data.restaurants.forEach(r => state.solo.seenIds.add(r.id));
    renderResults();
    show('results');
  } catch (e) {
    console.error(e);
    toast(e.message || 'Something glitched');
  } finally {
    setLoading(false);
    btn.disabled = false;
    btn.querySelector('span').textContent = 'Find My Pick';
  }
}

async function reshuffleResults() {
  const reshuffleButtons = [$('#reroll-btn'), $('#reroll-top')];
  reshuffleButtons.forEach(b => { if (b) b.disabled = true; });
  setLoading(true);
  try {
    const effectiveDistance = Math.min(50, state.solo.distance + state.solo.radiusBoost);
    const data = await fetchRestaurants({
      location: state.solo.location,
      coords: $('#solo-location').dataset.coords,
      cuisines: soloSearchTerms(),
      vetoes: Array.from(state.solo.vetoes),
      price: state.solo.price,
      distance: effectiveDistance,
      count: SOLO_SPOTS,
      explain: true, // ask Claude why each one fits
      excludeIds: Array.from(state.solo.seenIds),
    });
    if (!data.restaurants || data.restaurants.length === 0) {
      if (state.solo.radiusBoost < 10) {
        state.solo.radiusBoost += 5;
        toast(`Expanding search to ${state.solo.distance + state.solo.radiusBoost} mi`);
        await reshuffleResults();
        return;
      } else {
        toast("That's all I've got. Try different cuisines?");
        return;
      }
    }
    state.solo.results = data.restaurants;
    data.restaurants.forEach(r => state.solo.seenIds.add(r.id));
    renderResults();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) {
    console.error(e);
    toast(e.message || 'Reshuffle failed');
  } finally {
    setLoading(false);
    reshuffleButtons.forEach(b => { if (b) b.disabled = false; });
  }
}

async function fetchRestaurants(params) {
  const r = await fetch('/api/restaurants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${r.status}`);
  }
  return r.json();
}

function renderResults() {
  const list = $('#results-list');
  list.innerHTML = '';
  const titleEl = $('#results-title');
  if (titleEl) titleEl.textContent = `${['Zero', 'One', 'Two', 'Three'][state.solo.results.length]} spot${state.solo.results.length === 1 ? '' : 's'}.`;
  const sub = state.solo.cuisines.size
    ? `In the mood for ${Array.from(state.solo.cuisines).slice(0, 3).join(', ')}${state.solo.cuisines.size > 3 ? '…' : ''}`
    : `Within ${state.solo.distance + state.solo.radiusBoost} miles of ${state.solo.location}`;
  $('#results-sub').textContent = sub;

  state.solo.results.forEach((spot, i) => {
    const card = document.createElement('div');
    card.className = 'result-card';
    const photo = placePhotoUrl(spot);
    const hours = hoursInfo(spot);
    card.innerHTML = `
      <div class="rc-photo">${photo ? `<img class="place-photo" src="${photo}" alt="" loading="lazy" />` : foodIcon('icon-xl')}</div>
      <div class="rc-name">${escapeHtml(spot.name)}</div>
      <div class="rc-price">${escapeHtml(spot.priceLevel || '$$')}</div>
      <div class="rc-meta">
        <span>${escapeHtml(spot.cuisine)}</span>
        <span class="rc-meta-dot"></span>
        <span>${escapeHtml(spot.neighborhood || '')}</span>
        ${spot.distance ? `<span class="rc-meta-dot"></span><span>${spot.distance} mi</span>` : ''}
      </div>
      ${hours ? `<div class="rc-hours${hours.open ? ' open' : ''}">${hours.text}</div>` : ''}
      <div class="rc-vibe"><span class="rc-fit-label">Why it fits</span>${escapeHtml(spot.fit || spot.why || '')}</div>
      ${spot.rating ? `<div class="rc-rating"><span class="rc-stars">${starString(spot.rating)}</span><span>${spot.rating.toFixed(1)} · ${spot.reviewCount || 0} reviews</span></div>` : ''}
      ${quickSaveButtonsHTML()}
    `;
    card.onclick = () => showDetail(spot);
    const img = card.querySelector('.rc-photo img');
    if (img) img.onerror = () => { img.parentElement.innerHTML = foodIcon('icon-xl'); };
    wireQuickSaveButtons(card, spot);
    list.appendChild(card);
  });
}

function starString(rating) {
  const full = Math.floor(rating);
  const half = rating - full >= 0.5;
  return '★'.repeat(full) + (half ? '<span class="star-half">☆</span>' : '') + '☆'.repeat(5 - full - (half ? 1 : 0));
}

// Straight-line distance, padded for real streets, at about 3 mph
const WALKABLE_MILES = 1;
function distanceText(spot) {
  if (typeof spot.distance !== 'number') return '';
  if (spot.distance > WALKABLE_MILES) return `${spot.distance} mi`;
  return `~${Math.max(1, Math.round(spot.distance * 25))} min walk`;
}

// Worked out when shown, not when searched, because a room can stay open past
// closing time. Times are in the restaurant's own time zone.
function hoursInfo(spot) {
  if (typeof spot.openNow !== 'boolean') return null;
  const now = Date.now();
  const at = (iso) => {
    const shifted = typeof spot.utcOffsetMinutes === 'number';
    const day = (ms) => new Date(ms + (shifted ? spot.utcOffsetMinutes * 60000 : 0));
    const opts = shifted ? { timeZone: 'UTC' } : {};
    const when = day(Date.parse(iso));
    const time = when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...opts }).replace(':00', '');
    const weekday = (d) => d.toLocaleDateString('en-US', { weekday: 'short', ...opts });
    return { time, dayName: weekday(when), sameDay: weekday(when) === weekday(day(now)) };
  };
  const closes = Date.parse(spot.closesAt);
  const opens = Date.parse(spot.opensAt);
  if (spot.openNow) {
    if (closes <= now) return { open: false, text: 'Closed' };
    // No closing time within a day means it's effectively always open
    return { open: true, text: closes - now < 864e5 ? `Open now · closes at ${at(spot.closesAt).time}` : 'Open now' };
  }
  if (opens <= now) return { open: true, text: 'Open now' };
  if (!opens) return { open: false, text: 'Closed' };
  const { time, dayName, sameDay } = at(spot.opensAt);
  return { open: false, text: `Closed · opens ${sameDay ? '' : `${dayName} `}at ${time}` };
}

function escapeHtml(s) {
  if (!s) return '';
  return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

$('#reroll-btn').onclick = () => reshuffleResults();
const rerollTop = $('#reroll-top');
if (rerollTop) rerollTop.onclick = () => reshuffleResults();

function showDetail(spot) {
  state.lastMatch = spot;
  const c = $('#detail-content');
  const hours = hoursInfo(spot);
  c.innerHTML = `
    <div class="detail-hero">
      <div class="detail-cuisine">${escapeHtml(spot.cuisine)}</div>
      <h1 class="detail-name">${escapeHtml(spot.name)}</h1>
      <div class="detail-meta-row">
        <span>${escapeHtml(spot.priceLevel || '$$')}</span>
        <span class="rc-meta-dot"></span>
        <span>${escapeHtml(spot.neighborhood || '')}</span>
        ${spot.rating ? `<span class="rc-meta-dot"></span><span class="rc-stars">${starString(spot.rating)}</span> <span>${spot.rating.toFixed(1)}</span>` : ''}
      </div>
      ${quickSaveButtonsHTML()}
    </div>
    ${spot.vibe ? `<div class="detail-section"><h4>The vibe</h4><p>${escapeHtml(spot.vibe)}</p></div>` : ''}
    <div class="detail-section">
      <h4>Why it fits</h4>
      <p>${escapeHtml(spot.fit || spot.why || '—')}</p>
    </div>
    ${spot.address ? `<div class="detail-section"><h4>Address</h4><p>${escapeHtml(spot.address)}</p></div>` : ''}
    ${hours ? `<div class="detail-section"><h4>Hours</h4><p>${hours.open ? `<span class="status-open">${hours.text}</span>` : hours.text}</p></div>` : ''}
    <div class="detail-action-row">
      <button class="primary-btn" id="detail-directions">Directions</button>
      ${spot.phone ? `<button class="ghost-btn" id="detail-call">Call</button>` : `<button class="ghost-btn" id="detail-website">Website</button>`}
    </div>
  `;
  wireQuickSaveButtons(c, spot);
  $('#detail-directions').onclick = () => {
    const q = encodeURIComponent(`${spot.name} ${spot.address || state.solo.location}`);
    window.open(`https://www.google.com/maps/search/?api=1&query=${q}`, '_blank');
  };
  if (spot.phone && $('#detail-call')) {
    $('#detail-call').onclick = () => window.location.href = `tel:${spot.phone}`;
  } else if ($('#detail-website')) {
    $('#detail-website').onclick = () => {
      if (spot.website) window.open(spot.website, '_blank');
      else {
        const q = encodeURIComponent(`${spot.name} ${state.solo.location}`);
        window.open(`https://www.google.com/search?q=${q}`, '_blank');
      }
    };
  }
  show('detail');
}

$('#create-room-btn').onclick = () => {
  state.group.isHost = true;
  buildGroupSetupScreen();
  show('group-setup');
};

$('#join-room-btn').onclick = () => {
  $('#room-code-input').focus();
};

$('#room-code-input').oninput = (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  if (e.target.value.length === 4) $('#join-confirm').click();
};

$('#join-confirm').onclick = () => {
  const code = $('#room-code-input').value.trim();
  if (code.length !== 4) { toast('Need a 4-character code'); return; }
  if (state.currentUser) joinRoom(code);
  else openGuest(code, 'group-start');
};

async function joinRoom(code) {
  try {
    const lobby = await roomPost('join', { name: myName() }, code);
    startNewRoom(code);
    if (lobby.started) {
      // Too late to shape the search, so go straight to swiping
      await loadStack();
      return;
    }
    openMood();
    connectToRoom();
  } catch (e) {
    toast(e.message);
  }
}

/* ---------- Joining without an account ---------- */
const GUEST_NAME_KEY = 'fedup:guestName';
const PENDING_ROOM_KEY = 'fedup:pendingRoom'; // survives the Google redirect

async function openGuest(code, back = 'login') {
  try {
    const r = await fetch(`/api/room/${code}/state`);
    if (!r.ok) throw new Error(r.status === 404 ? 'That room has ended or the code is wrong' : 'Could not open that room');
    const host = (await r.json()).people.find(p => p.isHost);
    $('#guest-title').textContent = host ? `Join ${host.name.split(' ')[0]}'s room` : "You're invited";
    $('#guest-sub').textContent = `Room ${code}. No account needed.`;
    $('#guest-name').value = localStorage.getItem(GUEST_NAME_KEY) || '';
    $('#guest-back').dataset.back = back;
    $('#guest-join').onclick = () => {
      const name = $('#guest-name').value.trim();
      if (!name) { toast('Add your name so friends know it\'s you'); $('#guest-name').focus(); return; }
      localStorage.setItem(GUEST_NAME_KEY, name);
      joinRoom(code);
    };
    $('#guest-login').onclick = () => {
      sessionStorage.setItem(PENDING_ROOM_KEY, code);
      localStorage.setItem('forknife:onboarded', '1');
      show('login');
    };
    show('guest');
    return true;
  } catch (e) {
    toast(e.message, 3500);
    return false;
  }
}
$('#guest-name').onkeydown = (e) => { if (e.key === 'Enter') $('#guest-join').click(); };

// After login: home, then on into the room they were invited to, if any
function enterApp() {
  show('home');
  buildProfileScreen();
  const code = sessionStorage.getItem(PENDING_ROOM_KEY);
  sessionStorage.removeItem(PENDING_ROOM_KEY);
  if (code) joinRoom(code);
}

$('#create-confirm').onclick = async () => {
  const loc = $('#group-location').value.trim();
  if (!loc) { toast('Where are you?'); return; }
  state.group.location = loc;
  const btn = $('#create-confirm');
  btn.disabled = true;
  btn.querySelector('span').textContent = 'Building room…';

  try {
    const r = await fetch('/api/room', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        location: loc,
        coords: $('#group-location').dataset.coords,
        price: state.group.price,
        distance: state.group.distance,
        hostVoterId: state.group.voterId,
        hostName: myName(),
      }),
    });
    const room = await r.json();
    if (!r.ok) throw new Error(room.error || 'Failed to create room');
    startNewRoom(room.code);
    openMood();
    connectToRoom();
  } catch (e) {
    toast(e.message || 'Failed to create room');
  } finally {
    btn.disabled = false;
    btn.querySelector('span').textContent = 'Generate Room';
  }
};

/* ---------- Group: mood step and lobby ---------- */
function myName() {
  return state.currentUser ? state.currentUser.name : localStorage.getItem(GUEST_NAME_KEY) || getOrCreateAnonName();
}

async function roomPost(action, body = {}, code = state.group.roomCode) {
  const r = await fetch(`/api/room/${code}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voterId: state.group.voterId, ...body }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

function startNewRoom(code) {
  disconnectRoom();
  Object.assign(state.group, {
    roomCode: code,
    candidates: [],
    swipeIndex: 0,
    myVotes: {},
    matchedSpots: [],
    tallyBySpot: {},
    avatars: {},
    lastSwipe: null,
    stillSwiping: [],
    round: 1,
    roundStart: 0,
    chosenShown: false,
    seenMatches: new Set(),
    searching: false,
    answers: { cravings: new Set(), text: '', dietary: new Set(getDietaryPrefs()), sent: false },
  });
  state.lastMatch = null;
  renderMatchesCount(0);
}

function beforeSwiping() {
  return ['mood', 'lobby'].includes(document.documentElement.dataset.screen);
}

function openMood() {
  const { answers } = state.group;
  renderPills('#mood-cravings', CUISINES.slice(0, CUISINES_SHOWN), answers.cravings, null, null);
  $('#mood-text').value = answers.text;
  renderMoodDietary();
  show('mood');
}

function renderMoodDietary() {
  const { dietary } = state.group.answers;
  $('#mood-dietary-hint').hidden = getDietaryPrefs().size === 0;
  // Only changes this room, not the saved profile
  renderDietary('#mood-dietary', dietary, (opt) => {
    if (dietary.has(opt)) dietary.delete(opt); else dietary.add(opt);
    renderMoodDietary();
  });
}

$('#mood-submit').onclick = async () => {
  const { answers } = state.group;
  answers.text = $('#mood-text').value.trim();
  const btn = $('#mood-submit');
  btn.disabled = true;
  try {
    const lobby = await roomPost('answer', {
      name: myName(),
      cravings: [...answers.cravings],
      text: answers.text,
      dietary: [...answers.dietary],
    });
    answers.sent = true;
    if (lobby.started) { await loadStack(); return; }
    openLobby(lobby);
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
  }
};

function openLobby(lobby) {
  $('#lobby-code').textContent = state.group.roomCode;
  renderLobby(lobby);
  show('lobby');
}

let lobbyShown = {}; // what the lobby last drew: { code, html, ready: pid -> ready }

function renderLobby({ people, isHost }) {
  const waiting = people.filter(p => !p.ready).length;
  state.group.notReady = people.filter(p => !p.ready).map(p => p.name.split(' ')[0]);
  const { searching } = state.group;
  const html = people.map(p => {
    const note = [p.isYou && 'you', p.isHost && 'host'].filter(Boolean).join(', ');
    return `
    <div class="friend-row">
      <span class="friend-name">${escapeHtml(p.name)}${note ? ` <span class="lobby-note">${note}</span>` : ''}</span>
      <span class="lobby-badge${p.ready ? ' ready' : ''}">${p.ready ? 'Ready' : 'Choosing…'}</span>
    </div>
  `;
  }).join('');
  // Redraw only on a real change, so a refresh can't cut an animation short
  const list = $('#lobby-people');
  if (lobbyShown.html !== html || lobbyShown.code !== state.group.roomCode) {
    const before = lobbyShown.code === state.group.roomCode ? lobbyShown.ready : null;
    list.innerHTML = html;
    people.forEach((p, i) => {
      if (!before) return; // first look at this room: everyone is just there
      if (!before.has(p.pid)) list.children[i].classList.add('row-in');
      else if (p.ready && !before.get(p.pid)) list.children[i].querySelector('.lobby-badge').classList.add('pop');
    });
    lobbyShown = { code: state.group.roomCode, html, ready: new Map(people.map(p => [p.pid, p.ready])) };
  }
  list.hidden = searching;
  $('#lobby-loader').hidden = !searching;
  let status;
  if (searching) status = 'Finding spots for everyone…';
  else if (people.length < 2) status = isHost ? 'Share the code. You can start once a friend joins.' : 'Waiting for friends to join.';
  else if (waiting) status = `Waiting on ${waiting} ${waiting === 1 ? 'person' : 'people'}.`;
  else status = isHost ? "Everyone's ready." : "Everyone's ready. Waiting for the host to start.";
  $('#lobby-status').textContent = status;
  $('#lobby-edit').hidden = searching;
  const start = $('#lobby-start');
  start.hidden = !isHost;
  start.disabled = searching || people.length < 2;
  start.textContent = searching ? 'Searching…' : 'Start swiping';
  if (!waiting && $('#start-modal').open) $('#start-modal').close(); // the last person just answered
}

// Pulls the room from the server and updates whichever screen is showing. Runs
// on room events, on the polling fallback, and when a phone wakes up.
async function refreshRoom() {
  const code = state.group.roomCode;
  const inRoom = () => code && code === state.group.roomCode && (beforeSwiping() || ['room', 'match', 'session-end'].includes(document.documentElement.dataset.screen));
  if (!inRoom()) return;
  try {
    const r = await fetch(`/api/room/${code}/state?voterId=${encodeURIComponent(state.group.voterId)}`);
    if (!r.ok) return;
    const data = await r.json();
    if (!inRoom()) return;
    if (!beforeSwiping()) {
      renderFriends(data.people);
      renderWaiting(data.people);
      loadAvatars(data.people);
      if (data.chosen) { showChosen(data.chosen); return; }
      if (data.round > state.group.round) { await loadMoreSpots(); return; }
      if (data.everyoneDone && state.group.markedFinished) {
        // Covers polling, and phones that were asleep when the event went out
        // or a result that changed because someone we finished without came back.
        const onEnd = document.documentElement.dataset.screen === 'session-end';
        const changed = state.group.endResult !== JSON.stringify([data.matches, data.closest]);
        if (!state.group.sessionEndedShown || (onEnd && changed)) showSessionEnd(data.matches, data.closest);
        return;
      }
      applyMatches(data.matches);
    } else if (data.started) await loadStack();
    else renderLobby(data);
  } catch (e) { console.error(e); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshRoom(); });

let loadingStack = false;
async function loadStack() {
  if (loadingStack) return;
  loadingStack = true;
  try {
    const code = state.group.roomCode;
    // Anyone the host started without was dropped; being here puts them back
    await roomPost('join', { name: myName() }, code);
    const r = await fetch(`/api/room/${code}`);
    if (!r.ok) throw new Error('Could not load the spots');
    const room = await r.json();
    if (code !== state.group.roomCode) return;
    state.group.candidates = room.candidates;
    state.group.location = room.location;
    state.group.swipeIndex = 0;
    state.group.round = room.round;
    enterRoom();
    if (room.widenedTo) toast(`Not much nearby, so we looked up to ${room.widenedTo} mi`, 3500);
  } catch (e) {
    toast(e.message);
  } finally {
    loadingStack = false;
  }
}

// Someone tapped "Swipe 6 more": carry on from the first new card
async function loadMoreSpots() {
  if (loadingStack) return;
  loadingStack = true;
  try {
    const code = state.group.roomCode;
    const r = await fetch(`/api/room/${code}`);
    if (!r.ok || code !== state.group.roomCode) return;
    const room = await r.json();
    if (room.round <= state.group.round) return;
    const start = state.group.candidates.length;
    Object.assign(state.group, {
      candidates: room.candidates, round: room.round, roundStart: start, swipeIndex: start,
      searching: false, markedFinished: false, sessionEndedShown: false, lastSwipe: null,
    });
    state.lastMatch = null;
    $('#swipe-controls').hidden = false;
    show('room');
    buildSwipeStack();
    refreshRoom();
    if (room.widenedTo) toast(`Looked up to ${room.widenedTo} mi for these`, 3500);
  } catch (e) { console.error(e); } finally {
    loadingStack = false;
  }
}

function showChosen(chosen) {
  if (state.group.chosenShown) return;
  const spot = state.group.candidates.find(c => (c.id || c.name) === chosen.spotId);
  if (!spot) { loadMoreSpots(); return; }
  state.group.chosenShown = true;
  showMatch(spot, chosen);
}

function setSearching(on) {
  state.group.searching = on;
  renderNoMatchActions();
  return refreshRoom();
}

$('#lobby-start').onclick = () => {
  const names = state.group.notReady;
  if (!names.length) { startSwiping(); return; }
  const who = names.length > 2 ? `${names.length} people haven't` : names.length === 2 ? `${names.join(' and ')} haven't` : `${names[0]} hasn't`;
  $('#start-modal-text').textContent = `${who} said what they're in the mood for yet. The search won't include their cravings or dietary needs.`;
  $('#start-modal').showModal();
};
$('#start-wait').onclick = () => $('#start-modal').close();
$('#start-anyway').onclick = () => { $('#start-modal').close(); startSwiping(); };

async function startSwiping() {
  state.group.searching = true;
  $('#lobby-start').disabled = true;
  $('#lobby-start').textContent = 'Searching…';
  $('#lobby-status').textContent = 'Finding spots for everyone…';
  $('#lobby-people').hidden = true;
  $('#lobby-loader').hidden = false;
  try {
    await roomPost('start');
    await refreshRoom();
  } catch (e) {
    toast(e.message, 4000);
    await setSearching(false);
  }
}

$('#lobby-edit').onclick = () => openMood();
$('#share-lobby-btn').onclick = () => shareRoom();

function exitRoom() {
  disconnectRoom();
  state.lastMatch = null;
  Object.assign(state.group, {
    roomCode: null, candidates: [], swipeIndex: 0, myVotes: {}, matchedSpots: [], markedFinished: false, sessionEndedShown: false,
  });
  // Drop ?room= so a refresh doesn't reopen the invite
  window.history.replaceState({}, '', window.location.pathname);
  show('home');
  renderRecents();
}

function leaveLobby() {
  roomPost('leave').catch(e => console.error(e));
  exitRoom();
}

function enterRoom() {
  state.group.markedFinished = false;
  state.group.sessionEndedShown = false;
  state.group.lastSwipe = null;
  state.lastMatch = null;
  $('#rc-code').textContent = state.group.roomCode;
  $('#swipe-controls').hidden = false;
  show('room');
  $('#swipe-area').innerHTML = '';
  buildSwipeStack();
  refreshRoom();
  // Already connected when coming from the lobby
  if (!state.group.channel && !state.group.pollInterval) connectToRoom();
}

function buildSwipeStack() {
  const area = $('#swipe-area');
  const remaining = state.group.candidates.slice(state.group.swipeIndex);
  $('#rs-progress').textContent = `${state.group.swipeIndex - state.group.roundStart}/${state.group.candidates.length - state.group.roundStart}`;
  renderSwipeProgress();
  if (remaining.length === 0) {
    area.innerHTML = `<div class="swipe-loading"><p id="waiting-text"></p><button type="button" class="ghost-btn" id="finish-without">Finish without them</button>${state.group.lastSwipe ? '<button type="button" class="text-btn">Undo last swipe</button>' : ''}</div>`;
    renderWaiting();
    $('#finish-without').onclick = () => $('#finish-modal').showModal();
    const undo = area.querySelector('.text-btn');
    if (undo) undo.onclick = undoSwipe;
    $('#swipe-controls').hidden = true;
    // Tell the server this voter is done with their stack
    if (!state.group.markedFinished) {
      state.group.markedFinished = true;
      postFinish();
    }
    return;
  }
  $('#swipe-controls').hidden = false;
  $('#swipe-undo').disabled = !state.group.lastSwipe;
  // Keep the cards already on screen, so their photos don't reload mid-animation
  const onScreen = new Map([...area.querySelectorAll('.swipe-card:not(.gone-left):not(.gone-right)')].map(c => [c.dataset.spot, c]));
  const cards = remaining.slice(0, 3).map((spot, pos) => {
    const card = onScreen.get(spot.id || spot.name) || createSwipeCard(spot);
    card.className = `swipe-card${pos ? ` stacked-${pos}` : ''}`;
    card.style.transform = '';
    return card;
  });
  area.replaceChildren(...cards.reverse());
}

function renderSwipeProgress() {
  const bar = $('#swipe-progress');
  const total = state.group.candidates.length - state.group.roundStart;
  const done = state.group.swipeIndex - state.group.roundStart;
  bar.hidden = !total;
  if (!total) return;
  bar.setAttribute('aria-valuemax', total);
  bar.setAttribute('aria-valuenow', done);
  bar.firstElementChild.style.width = `${(done / total) * 100}%`;
}

// Votes, undos and finishes go out one at a time and in order, so an undo can
// never reach the server before the vote it takes back.
let roomQueue = Promise.resolve();
function queueRoomPost(action, body) {
  const code = state.group.roomCode;
  const sent = roomQueue.then(() => roomPost(action, { name: myName(), ...body }, code));
  roomQueue = sent.catch(e => console.error(e));
  return sent;
}

// Who the room is still waiting on, once you've swiped everything
function renderWaiting(people) {
  if (people) state.group.stillSwiping = people.filter(p => !p.isYou && !p.finished && !p.skipped).map(p => p.name.split(' ')[0]);
  const names = state.group.stillSwiping;
  const modal = $('#finish-modal');
  if (!names.length && modal.open) modal.close();
  const text = $('#waiting-text');
  if (!text) return;
  const who = names.length > 2 ? `${names.length} people` : names.join(' and ') || 'the others';
  text.textContent = `You've swiped them all. Waiting on ${who}…`;
  $('#finish-without').hidden = !names.length;
  $('#finish-modal-text').textContent = `${who} ${names.length > 1 ? 'are' : 'is'} still swiping. Any votes they've made still count.`;
}
$('#finish-wait').onclick = () => $('#finish-modal').close();
$('#finish-anyway').onclick = async () => {
  $('#finish-modal').close();
  try {
    await queueRoomPost('finish-without', { round: state.group.round });
    await refreshRoom();
  } catch (e) {
    toast(e.message, 3500);
  }
};

async function postFinish() {
  const { round } = state.group;
  try {
    const data = await queueRoomPost('finish');
    // If we're the last one done, the server will publish a session-ended event
    // and the channel listener will handle it. But also handle it locally just in case.
    if (data.everyoneDone && data.finalMatches) {
      // Small delay so the server event arrives first if it's going to
      setTimeout(() => {
        if (!state.group.sessionEndedShown && round === state.group.round && !state.group.chosenShown) {
          showSessionEnd(data.finalMatches, data.closest);
        }
      }, 800);
    }
  } catch (e) { console.error(e); }
}

function createSwipeCard(spot) {
  const card = document.createElement('div');
  card.dataset.spot = spot.id || spot.name;
  const curatedLabel = state.group.roomCode ? 'Curated for the Group' : 'Curated for You';
  const dietaryTag = getDietaryPrefs().values().next().value;
  const friend = spot.sourceFriend;
  const hours = hoursInfo(spot);
  const facts = [
    spot.rating ? `<span class="sc-score"><span class="sc-star" aria-hidden="true">★</span> ${spot.rating.toFixed(1)} <span class="sc-reviews">(${spot.reviewCount || 0})</span></span>` : '',
    distanceText(spot),
    escapeHtml(spot.neighborhood || ''),
  ].filter(Boolean);
  card.innerHTML = `
    <div class="sc-curated">${curatedLabel}</div>
    <div class="sc-name">${escapeHtml(spot.name)}</div>
    <div class="sc-meta">${facts.map(f => `<span>${f}</span>`).join('<span class="sc-meta-dot"></span>')}</div>
    ${hours ? `<div class="sc-hours${hours.open ? ' open' : ''}">${hours.text}</div>` : ''}
    <div class="sc-vibe">${escapeHtml(spot.vibe || spot.why || '')}</div>
    <div class="sc-tags">
      <span class="sc-tag">${escapeHtml(spot.priceLevel || '$$')}</span>
      ${dietaryTag ? `<span class="sc-tag">${escapeHtml(dietaryTag)}</span>` : ''}
    </div>
    ${friend ? `<div class="sc-via">Via ${escapeHtml(friend.name.split(' ')[0])}'s List</div>` : ''}
    <div class="sc-image">${placePhotoUrl(spot) ? `<img class="place-photo" src="${placePhotoUrl(spot)}" alt="${escapeHtml(spot.name)}" loading="lazy" />` : `${foodIcon('icon-xl')}<span class="sc-image-caption">Insert Image</span>`}</div>
    ${quickSaveButtonsHTML()}
    <div class="swipe-overlay yes">YES</div>
    <div class="swipe-overlay no">NOPE</div>
  `;
  wireQuickSaveButtons(card, spot);
  attachSwipe(card, spot);
  return card;
}

const SWIPE_PAST = 100; // px
const MAX_TILT = 12; // degrees
const FLY_MS = 240; // matches the .swipe-card transition

function attachSwipe(card, spot) {
  let drag = null; // { id, x, y, dx, dy, moved }
  const yes = card.querySelector('.swipe-overlay.yes');
  const no = card.querySelector('.swipe-overlay.no');

  const settle = () => {
    drag = null;
    card.classList.remove('dragging');
    card.style.transform = '';
    yes.style.opacity = no.style.opacity = '';
  };

  card.addEventListener('pointerdown', (e) => {
    if (drag || !e.isPrimary || e.button !== 0 || card !== topCard()) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0, moved: false };
  });
  card.addEventListener('pointermove', (e) => {
    if (e.pointerId !== drag?.id) return;
    drag.dx = e.clientX - drag.x;
    drag.dy = e.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(drag.dx, drag.dy) < 6) return; // still a tap
      drag.moved = true;
      card.setPointerCapture(e.pointerId);
      card.classList.add('dragging');
    }
    const tilt = reducedMotion.matches ? 0 : Math.max(-MAX_TILT, Math.min(MAX_TILT, drag.dx / 12));
    card.style.transform = `translate(${drag.dx}px, ${drag.dy}px) rotate(${tilt}deg)`;
    yes.style.opacity = Math.max(0, Math.min(1, (drag.dx - 20) / (SWIPE_PAST - 20)));
    no.style.opacity = Math.max(0, Math.min(1, (-drag.dx - 20) / (SWIPE_PAST - 20)));
  });
  card.addEventListener('pointerup', (e) => {
    if (e.pointerId !== drag?.id) return;
    const { dx, dy } = drag;
    // The Like or Pass button may have sent this card off mid-drag
    const swiped = Math.abs(dx) > SWIPE_PAST && card === topCard();
    settle();
    if (swiped) {
      card.style.setProperty('--dy', `${dy}px`);
      doSwipe(card, spot, dx > 0 ? 'right' : 'left');
    }
  });
  // The browser took over, e.g. to scroll the page. Never counts as a vote.
  card.addEventListener('pointercancel', (e) => { if (e.pointerId === drag?.id) settle(); });
  card.addEventListener('dragstart', (e) => e.preventDefault()); // photos and links
}

// The card you can swipe, or null while the last one is still flying off
function topCard() {
  const area = $('#swipe-area');
  if (area.querySelector('.gone-left, .gone-right')) return null;
  return area.querySelector('.swipe-card:not(.stacked-1):not(.stacked-2)');
}

function doSwipe(card, spot, direction) {
  card.classList.add(direction === 'right' ? 'gone-right' : 'gone-left');
  // The cards behind step up while this one leaves
  const next = $('#swipe-area .stacked-1');
  const afterNext = $('#swipe-area .stacked-2');
  if (next) next.classList.remove('stacked-1');
  if (afterNext) afterNext.classList.replace('stacked-2', 'stacked-1');
  const vote = direction === 'right' ? 'yes' : 'no';
  const spotId = spot.id || spot.name;
  state.group.myVotes[spotId] = vote;
  // Undo waits until the card has left, so it can't land mid-swipe
  state.group.lastSwipe = null;
  $('#swipe-undo').disabled = true;
  queueRoomPost('vote', { spotId, vote }).catch(() => {});
  setTimeout(() => {
    state.group.swipeIndex++;
    state.group.lastSwipe = { spotId, vote };
    buildSwipeStack();
  }, reducedMotion.matches ? 0 : FLY_MS);
}

function undoSwipe() {
  const last = state.group.lastSwipe;
  if (!last || state.group.sessionEndedShown) return;
  state.group.lastSwipe = null;
  delete state.group.myVotes[last.spotId];
  state.group.swipeIndex--;
  state.group.markedFinished = false;
  buildSwipeStack();
  $('#swipe-area').lastElementChild.classList.add(last.vote === 'yes' ? 'back-from-right' : 'back-from-left');
  queueRoomPost('undo', { spotId: last.spotId }).catch(() => toast('Could not undo. Check your connection.'));
}
$('#swipe-undo').onclick = undoSwipe;

$('#swipe-yes').onclick = () => {
  const card = topCard();
  if (!card) return;
  const spot = state.group.candidates[state.group.swipeIndex];
  if (spot) doSwipe(card, spot, 'right');
};
$('#swipe-no').onclick = () => {
  const card = topCard();
  if (!card) return;
  const spot = state.group.candidates[state.group.swipeIndex];
  if (spot) doSwipe(card, spot, 'left');
};

async function connectToRoom() {
  const config = await getPusherConfig();

  if (!config || !config.pusherKey) {
    console.warn('Pusher not configured, falling back to polling');
    startPollingFallback();
    return;
  }

  const Pusher = window.Pusher;
  if (!Pusher) {
    console.warn('Pusher SDK not loaded, falling back to polling');
    startPollingFallback();
    return;
  }

  if (state.group.pusherClient) {
    state.group.pusherClient.disconnect();
  }

  const pusher = new Pusher(config.pusherKey, {
    cluster: config.pusherCluster,
    channelAuthorization: {
      endpoint: '/api/pusher-auth',
      transport: 'ajax',
      params: { user_name: myName() },
    },
  });
  state.group.pusherClient = pusher;

  const channelName = `presence-room-${state.group.roomCode}`;
  const channel = pusher.subscribe(channelName);
  state.group.channel = channel;

  channel.bind('pusher:subscription_succeeded', () => {
    refreshRoom(); // catch anything that happened before we were connected
  });

  channel.bind('pusher:member_added', (member) => {
    showVoteFlash(`${member.info.name} joined`);
  });

  channel.bind('lobby-updated', refreshRoom);
  channel.bind('searching', () => setSearching(true));
  channel.bind('search-failed', () => setSearching(false));
  channel.bind('started', refreshRoom);
  channel.bind('participants', refreshRoom);
  channel.bind('voter-finished', refreshRoom);

  channel.bind('vote', (data) => {
    if (data.tally) state.group.tallyBySpot[data.spotId] = data.tally.yes;
    if (data.vote === 'yes' && data.voterId !== state.group.voterId) {
      const tallyText = data.tally.yes > 1 ? ` (${data.tally.yes} now)` : '';
      showVoteFlash(`Someone said yes${tallyText}`);
    }
    if (Array.isArray(data.allMatches)) applyMatches(data.allMatches);
  });

  channel.bind('match', (data) => {
    if (Array.isArray(data.allMatches)) applyMatches(data.allMatches);
  });

  channel.bind('session-ended', (data) => {
    // Finished without us: keep swiping, our votes still count
    if (state.group.sessionEndedShown || !state.group.markedFinished) return;
    showSessionEnd(data.matches || [], data.closest);
  });

  channel.bind('chosen', refreshRoom);
  channel.bind('more-spots', refreshRoom);

  channel.bind('pusher:subscription_error', (err) => {
    console.error('Pusher subscription error:', err);
    startPollingFallback();
  });
}

// Undo can remove a match, so this always replaces the list
function applyMatches(ids) {
  const { group } = state;
  group.matchedSpots = ids;
  group.seenMatches.forEach(id => { if (!ids.includes(id)) group.seenMatches.delete(id); });
  renderMatchesCount(ids.length);
  if (state.lastMatch || document.documentElement.dataset.screen !== 'room') return;
  const spot = group.candidates.find(c => ids.includes(c.id || c.name) && !group.seenMatches.has(c.id || c.name));
  if (spot) showMatch(spot);
}

function renderMatchesCount(count) {
  $('#rs-matches').textContent = count;
  $('#rs-matches-label').textContent = count === 1 ? 'match' : 'matches';
  const btn = $('#rs-matches-btn');
  if (btn) {
    if (count > 0) btn.classList.add('has-matches');
    else btn.classList.remove('has-matches');
  }
}

function openMatchesDialog() {
  const dialog = $('#matches-modal');
  const list = $('#matches-list');
  const empty = $('#matches-empty');
  list.innerHTML = '';

  const matchSpots = state.group.matchedSpots
    .map(id => state.group.candidates.find(c => (c.id || c.name) === id))
    .filter(Boolean);

  if (matchSpots.length === 0) {
    empty.hidden = false;
  } else {
    empty.hidden = true;
    matchSpots.forEach(spot => {
      const item = document.createElement('div');
      item.className = 'match-item';
      item.innerHTML = `
        <div class="match-item-name">${escapeHtml(spot.name)}</div>
        <div class="match-item-meta">${escapeHtml(spot.cuisine)} · ${escapeHtml(spot.priceLevel || '$$')} · ${escapeHtml(spot.neighborhood || '')}</div>
      `;
      item.onclick = () => {
        dialog.close();
        showMatch(spot);
      };
      list.appendChild(item);
    });
  }
  dialog.showModal();
}

$('#rs-matches-btn').onclick = openMatchesDialog;
$('#close-matches').onclick = () => $('#matches-modal').close();

// Friends in the room header: photo or initial, with a check once they're done
const MAX_FRIENDS_SHOWN = 5;
function renderFriends(people) {
  const friends = people.filter(p => !p.isYou);
  const shown = friends.slice(0, MAX_FRIENDS_SHOWN);
  const extra = friends.length - shown.length;
  $('#room-friends').innerHTML = shown.map(p => {
    const photo = state.group.avatars[p.pid];
    const label = `${p.name}${p.finished ? ', finished swiping' : ', still swiping'}`;
    return `<span class="room-friend" role="listitem" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
      <span class="room-friend-face">${photo ? `<img class="avatar-photo" src="${escapeHtml(photo)}" alt="" />` : escapeHtml((p.name.trim()[0] || '?').toUpperCase())}</span>
      ${p.finished ? '<span class="room-friend-check"><svg class="icon"><use href="#i-check"></use></svg></span>' : ''}
    </span>`;
  }).join('') + (extra > 0 ? `<span class="room-friend-more">+${extra}</span>` : '');
}

// Photos are fetched only when someone new shows up
let knownPids = '';
async function loadAvatars(people) {
  const code = state.group.roomCode;
  const pids = code + people.map(p => p.pid).join();
  if (pids === knownPids) return;
  knownPids = pids;
  try {
    const r = await fetch(`/api/room/${code}/avatars`);
    if (!r.ok || code !== state.group.roomCode) return;
    state.group.avatars = (await r.json()).avatars || {};
    renderFriends(people);
  } catch (e) { console.error(e); }
}

function showVoteFlash(msg) {
  const el = document.createElement('div');
  el.className = 'vote-flash';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1400);
}

function startPollingFallback() {
  if (state.group.pollInterval) clearInterval(state.group.pollInterval);
  state.group.pollInterval = setInterval(refreshRoom, 2000);
}

function disconnectRoom() {
  if (state.group.pusherClient) {
    state.group.pusherClient.disconnect();
    state.group.pusherClient = null;
    state.group.channel = null;
  }
  if (state.group.pollInterval) {
    clearInterval(state.group.pollInterval);
    state.group.pollInterval = null;
  }
}

function showSessionEnd(matchIds, closest) {
  state.group.sessionEndedShown = true;
  state.group.endResult = JSON.stringify([matchIds || [], closest || null]);
  state.group.searching = false;
  if ($('#finish-modal').open) $('#finish-modal').close();
  const matchSpots = (matchIds || [])
    .map(id => state.group.candidates.find(c => (c.id || c.name) === id))
    .filter(Boolean);

  const title = $('#se-title');
  const sub = $('#se-sub');
  const list = $('#session-matches-list');
  list.innerHTML = '';

  if (matchSpots.length === 0) {
    const spot = closest && state.group.candidates.find(c => (c.id || c.name) === closest.spotId);
    title.textContent = 'No perfect match';
    sub.textContent = spot ? 'But this one came closest.' : 'Nobody liked any of these. Try a few more?';
    state.group.closestId = spot ? closest.spotId : null;
    if (spot) {
      const photo = placePhotoUrl(spot);
      const hours = hoursInfo(spot);
      const facts = [spot.cuisine, spot.priceLevel || '$$', distanceText(spot)].filter(Boolean).map(escapeHtml).join(' · ');
      list.innerHTML = `
        <div class="closest-card">
          <div class="closest-image">${photo ? `<img class="place-photo" src="${photo}" alt="${escapeHtml(spot.name)}" />` : foodIcon('icon-xl')}</div>
          <span class="closest-votes">${closest.yes} of ${closest.total} liked it</span>
          <div class="sc-name">${escapeHtml(spot.name)}</div>
          <div class="smc-meta">${facts}</div>
          ${hours ? `<div class="smc-meta">${hours.text}</div>` : ''}
        </div>`;
    } else {
      list.innerHTML = `<div class="no-matches-state"><div class="icon">${foodIcon('icon-xl')}</div></div>`;
    }
  } else {
    if (matchSpots.length === 1) {
      title.textContent = 'One match.';
      sub.textContent = "Looks like the only place you all agreed on.";
    } else {
      title.textContent = `${matchSpots.length} matches.`;
      sub.textContent = "Places you all agreed on. Pick one together.";
    }
    matchSpots.forEach(spot => {
      const card = document.createElement('div');
      card.className = 'session-match-card';
      card.innerHTML = `
        <div class="smc-name">${escapeHtml(spot.name)}</div>
        <div class="smc-meta">${escapeHtml(spot.cuisine)} · ${escapeHtml(spot.priceLevel || '$$')} · ${escapeHtml(spot.neighborhood || '')}</div>
        <div class="smc-vibe">${escapeHtml(spot.vibe || spot.why || '')}</div>
        ${quickSaveButtonsHTML()}
        <div class="smc-actions">
          <button class="smc-btn primary" data-action="directions">Directions</button>
          <button class="smc-btn" data-action="details">Details</button>
        </div>
      `;
      wireQuickSaveButtons(card, spot);
      card.querySelector('[data-action="directions"]').onclick = (e) => {
        e.stopPropagation();
        window.open(directionsUrl(spot), '_blank');
      };
      card.querySelector('[data-action="details"]').onclick = (e) => {
        e.stopPropagation();
        showMatch(spot);
      };
      list.appendChild(card);
    });
  }
  $('#no-match-actions').hidden = matchSpots.length > 0;
  renderNoMatchActions();
  show('session-end');
}

function renderNoMatchActions() {
  const { searching, closestId } = state.group;
  $('#more-loader').hidden = !searching;
  $('#go-with-it').hidden = !closestId;
  $('#go-with-it').disabled = searching;
  $('#swipe-more').disabled = searching;
  $('#swipe-more').textContent = searching ? 'Finding more…' : 'Swipe 6 more';
}

// Either choice applies to the whole room
async function settleNoMatch(action, body) {
  const { round } = state.group;
  state.group.searching = action === 'more';
  renderNoMatchActions();
  $('#go-with-it').disabled = $('#swipe-more').disabled = true;
  try {
    const result = await roomPost(action, { round, ...body });
    await refreshRoom();
    // Someone else's search is already running; don't stay stuck if it fails
    if (result.searching) setTimeout(() => { if (round === state.group.round) setSearching(false); }, 10000);
  } catch (e) {
    toast(e.message, 3500);
    setSearching(false);
  }
}
$('#go-with-it').onclick = () => settleNoMatch('choose', { spotId: state.group.closestId });
$('#swipe-more').onclick = () => settleNoMatch('more');

$('#se-restart').onclick = exitRoom;

// Opens Google Maps directions. The place id pins the exact branch.
function directionsUrl(spot) {
  const params = new URLSearchParams({ api: '1', destination: `${spot.name}, ${spot.address || state.group.location}` });
  if (spot.id) params.set('destination_place_id', spot.id);
  return `https://www.google.com/maps/dir/?${params}`;
}

async function sendToGroupChat(spot) {
  const url = directionsUrl(spot);
  const text = [`We're going to ${spot.name}!`, spot.address].filter(Boolean).join('\n');
  if (navigator.share) {
    try {
      await navigator.share({ title: spot.name, text, url });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return; // closed the share sheet
    }
  }
  try {
    await navigator.clipboard.writeText(`${text}\n${url}`);
    toast('Copied. Paste it in your group chat.');
  } catch (e) {
    toast('Could not share from this browser');
  }
}

// chosen is set when the room went with a spot that wasn't a full match
function showMatch(spot, chosen = null) {
  const ended = state.group.sessionEndedShown;
  $('#match-heading').textContent = chosen ? "It's decided!" : "It's a Match!";
  $('#match-back').hidden = !!chosen;
  $('#match-keep-swiping').hidden = !!chosen || ended;
  state.lastMatch = spot;
  state.group.seenMatches.add(spot.id || spot.name);
  // Don't disconnect — user might want to keep swiping for more matches
  const photoUrl = placePhotoUrl(spot);
  $('#match-image').innerHTML = photoUrl ? `<img class="place-photo" src="${photoUrl}" alt="${escapeHtml(spot.name)}" loading="lazy" />` : foodIcon('icon-xl');
  $('#match-name').textContent = spot.name;
  $('#match-meta').textContent = `${spot.cuisine} · ${spot.priceLevel || '$$'} · ${spot.neighborhood || ''}`;
  $('#match-why').textContent = spot.why || spot.vibe || '';
  const dietaryTag = getDietaryPrefs().values().next().value;
  const friend = spot.sourceFriend;
  $('#match-tags').innerHTML = `
    <span class="match-tag">${escapeHtml(dietaryTag || spot.cuisine)}</span>
    ${friend ? `<span class="match-tag">${escapeHtml(friend.name.split(' ')[0])}'s list</span>` : ''}
  `;
  const matchQuickSave = $('#match-quick-save');
  matchQuickSave.innerHTML = quickSaveButtonsHTML();
  wireQuickSaveButtons(matchQuickSave, spot);
  const tally = state.group.tallyBySpot && state.group.tallyBySpot[spot.id || spot.name];
  const votesEl = $('#match-votes');
  if (chosen) {
    votesEl.hidden = false;
    votesEl.textContent = `${chosen.yes} of ${chosen.total} liked it`;
  } else if (typeof tally === 'number' && tally > 0) {
    votesEl.hidden = false;
    votesEl.textContent = `${tally} Vote${tally === 1 ? '' : 's'}`;
  } else {
    votesEl.hidden = true;
  }
  $('#match-room-code').innerHTML = state.group.roomCode ? `Room <span>${escapeHtml(state.group.roomCode)}</span>` : '';
  $('#match-directions').onclick = () => window.open(directionsUrl(spot), '_blank');
  $('#match-share').onclick = () => sendToGroupChat(spot);
  $('#match-call').onclick = () => {
    if (spot.phone) window.location.href = `tel:${spot.phone}`;
    else toast('No phone number on file');
  };
  const recents = state.recents.filter(r => r.name !== spot.name).slice(0, 4);
  recents.unshift({ name: spot.name, cuisine: spot.cuisine, when: Date.now() });
  state.recents = recents;
  localStorage.setItem('forknife:recents', JSON.stringify(recents));
  // Details opened from the final list aren't a new match
  const celebrate = !!chosen || !ended;
  $('#screen-match').classList.toggle('celebrate', celebrate);
  show('match');
  if (celebrate) confettiBurst();
}

$('#match-keep-swiping').onclick = () => {
  state.lastMatch = null; // Allow showing future matches
  show('room');
};

$('#match-reset').onclick = exitRoom;

$('#share-room-btn').onclick = () => shareRoom();
async function shareRoom() {
  const url = `${window.location.origin}/?room=${state.group.roomCode}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Fed Up', text: `Help us decide where to eat. Room code: ${state.group.roomCode}`, url });
    } catch (e) {}
  } else {
    await navigator.clipboard.writeText(url);
    toast('Link copied');
  }
}

function renderRecents() {
  if (state.recents.length === 0) return;
  $('#recents-section').hidden = false;
  const list = $('#recents-list');
  list.innerHTML = state.recents.map(r => `<div class="recent-item">${escapeHtml(r.name)} <span>— ${escapeHtml(r.cuisine)}</span></div>`).join('');
}

$('#mood-back').onclick = () => {
  if (state.group.answers?.sent) { show('lobby'); refreshRoom(); }
  else leaveLobby();
};
$('#lobby-back').onclick = leaveLobby;

// Overrides the generic `.back-btn` disconnect-and-navigate behavior —
// leaving the match screen shouldn't drop the live room connection.
$('#match-back').onclick = () => {
  state.lastMatch = null;
  show(state.group.sessionEndedShown ? 'session-end' : 'room');
};

/* ---------- Onboarding / Login ----------
   Real accounts backed by Postgres — see api/auth/*. The Google button is a
   plain link (full-page redirect, no JS needed); email/password go through
   fetch below. Either path lands on the auth-loading screen while the
   request is in flight, then on home once the session is confirmed. */
$('#onboarding-start').onclick = () => {
  localStorage.setItem('forknife:onboarded', '1');
  show('login');
};

function setAuthMode(mode) {
  state.authMode = mode;
  $('#login-name-field').hidden = mode !== 'signup';
  $('#login-submit').querySelector('span').textContent = mode === 'signup' ? 'Sign Up' : 'Log In';
  $('#login-switch-label').textContent = mode === 'signup' ? 'Already have an account? ' : 'New here? ';
  $('#login-signup-toggle').textContent = mode === 'signup' ? 'Log In' : 'Sign Up';
  $('#login-error').hidden = true;
}
$('#login-signup-toggle').onclick = () => setAuthMode(state.authMode === 'signup' ? 'login' : 'signup');

async function hydrateCurrentUser() {
  try {
    const r = await fetch('/api/me');
    if (!r.ok) { state.currentUser = null; state.dietaryPreferences = new Set(); return false; }
    const data = await r.json();
    state.currentUser = data.user;
    state.dietaryPreferences = new Set(data.dietaryPreferences || []);
    state.beenThereCount = data.beenThereCount || 0;
    state.wishlistCount = data.wishlistCount || 0;
    return true;
  } catch (e) {
    state.currentUser = null;
    state.dietaryPreferences = new Set();
    return false;
  }
}

$('#login-submit').onclick = async () => {
  const email = $('#login-email').value.trim();
  const password = $('#login-password').value;
  const name = $('#login-name').value.trim();
  const errorEl = $('#login-error');
  errorEl.hidden = true;

  if (!email || !password) { errorEl.textContent = 'Enter your email and password'; errorEl.hidden = false; return; }
  if (state.authMode === 'signup' && !name) { errorEl.textContent = 'Enter your name'; errorEl.hidden = false; return; }

  $('#auth-loading-title').textContent = state.authMode === 'signup' ? 'Setting your table…' : 'Pulling up your seat…';
  show('auth-loading');
  try {
    const endpoint = state.authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
    const body = state.authMode === 'signup' ? { email, password, name } : { email, password };
    const r = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Something went wrong');
    await hydrateCurrentUser();
    enterApp();
    renderRecents();
  } catch (e) {
    show('login');
    errorEl.textContent = e.message;
    errorEl.hidden = false;
  }
};

/* ---------- Bottom nav ---------- */
$$('#bottom-nav button').forEach(b => {
  b.onclick = () => {
    const target = b.dataset.nav;
    if (target === 'saved') buildSavedScreen();
    if (target === 'profile') buildProfileScreen();
    show(target);
  };
});

/* ---------- Saved: Been There / Wish List (Postgres-backed) ---------- */
async function fetchBeenThere() {
  const r = await fetch('/api/been-there');
  if (!r.ok) return [];
  return (await r.json()).places || [];
}
async function fetchWishList() {
  const r = await fetch('/api/wish-list');
  if (!r.ok) return [];
  return (await r.json()).places || [];
}
async function addBeenThere(spot) {
  return fetch('/api/been-there', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(spot) });
}
async function addWishList(spot) {
  return fetch('/api/wish-list', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(spot) });
}
async function removeBeenThere(id) { await fetch(`/api/been-there/${id}`, { method: 'DELETE' }); }
async function removeWishList(id) { await fetch(`/api/wish-list/${id}`, { method: 'DELETE' }); }

// savedIn is 'been' or 'wish' for your own lists, which lets the server find a
// photo for places saved before we kept Google's id.
function savedPhotoUrl(place, savedIn) {
  if (place.placeId) return `/api/restaurants?place=${encodeURIComponent(place.placeId)}&w=150`;
  return place.placeId == null && savedIn ? `/api/restaurants?saved=${savedIn}&id=${place.id}&w=150` : null;
}

function renderPlaceList(containerSel, items, { emptyText, onRemove, savedIn }) {
  const list = $(containerSel);
  if (items.length === 0) {
    list.innerHTML = `<div class="empty-state"><div class="icon">${foodIcon('icon-xl')}</div><p>${emptyText}</p></div>`;
    return;
  }
  list.innerHTML = items.map((r) => {
    const photo = savedPhotoUrl(r, savedIn);
    return `
    <div class="saved-item">
      <div class="saved-item-icon">${foodIcon('icon-md')}${photo ? `<img src="${photo}" alt="" loading="lazy" />` : ''}</div>
      <div class="saved-item-body"><div class="saved-item-name">${escapeHtml(r.name)}</div></div>
      <div class="saved-item-meta">${escapeHtml(r.cuisine)} ${escapeHtml(r.priceLevel || '')}<br>${escapeHtml(r.neighborhood || '')}</div>
      ${onRemove ? `<button class="saved-item-remove" data-remove="${r.id}" aria-label="Remove">×</button>` : ''}
    </div>
  `;
  }).join('');
  // The photo covers the ramen bowl; without one, the bowl stays
  $$(`${containerSel} .saved-item-icon img`).forEach(img => { img.onerror = () => img.remove(); });
  if (onRemove) {
    $$(`${containerSel} [data-remove]`).forEach(btn => {
      btn.onclick = () => onRemove(btn.dataset.remove);
    });
  }
}

async function buildSavedScreen() {
  const places = await fetchBeenThere();
  state.beenThereCount = places.length;
  const q = $('#saved-search').value.trim().toLowerCase();
  const items = places.filter(r => !q || r.name.toLowerCase().includes(q));
  renderPlaceList('#saved-list', items, {
    savedIn: 'been',
    emptyText: "You haven't marked anywhere as visited yet — tap \"Been There\" on any restaurant card to add it here.",
    onRemove: async (id) => { await removeBeenThere(id); buildSavedScreen(); },
  });
}
$('#saved-search').oninput = () => buildSavedScreen();

async function buildWishlistScreen(friend = null) {
  state.viewingFriend = friend;
  const backBtn = $('#wishlist-back');
  const searchBar = $('#wishlist-search-bar');
  if (friend) {
    const first = friend.name.split(' ')[0];
    $('#wishlist-title').textContent = `${first}'s Wishlist`;
    $('#wishlist-sub').textContent = `Places ${first} wants to try…`;
    backBtn.hidden = false;
    searchBar.hidden = true;
    try {
      const r = await fetch(`/api/friends/${friend.id}/wishlist`);
      const data = r.ok ? await r.json() : { places: [] };
      renderPlaceList('#wishlist-list', data.places || [], { emptyText: 'Nothing on this wish list yet.' });
    } catch (e) {
      renderPlaceList('#wishlist-list', [], { emptyText: 'Could not load this wish list.' });
    }
  } else {
    $('#wishlist-title').textContent = 'Wish List';
    $('#wishlist-sub').textContent = 'Places on the bucket list….';
    backBtn.hidden = true;
    searchBar.hidden = false;
    const places = await fetchWishList();
    state.wishlistCount = places.length;
    const q = $('#wishlist-search').value.trim().toLowerCase();
    const items = places.filter(r => !q || r.name.toLowerCase().includes(q));
    renderPlaceList('#wishlist-list', items, {
      savedIn: 'wish',
      emptyText: "Nothing on your wish list yet — tap \"Wish List\" on any restaurant card to add it here.",
      onRemove: async (id) => { await removeWishList(id); buildWishlistScreen(); },
    });
  }
}
$('#wishlist-search').oninput = () => buildWishlistScreen();
$('#wishlist-back').onclick = () => { state.viewingFriend = null; buildFriendsScreen(); show('friends'); };

/* ---------- Friends (Postgres-backed) ---------- */
async function buildFriendsScreen() {
  await renderIncomingRequests();
  await renderFriendsList();
  await renderFriendSearchResults();
}

async function renderIncomingRequests() {
  const container = $('#friends-requests');
  try {
    const r = await fetch('/api/friends?action=requests');
    const requests = r.ok ? (await r.json()).requests || [] : [];
    if (requests.length === 0) { container.innerHTML = ''; return; }
    container.innerHTML = `<div class="friends-section-label">Friend Requests</div>` + requests.map(req => `
      <div class="friend-row">
        <span class="friend-name">${escapeHtml(req.name)}</span>
        <div class="friend-request-actions">
          <button class="friend-add-btn" data-accept-id="${req.id}">Accept</button>
          <button class="friend-decline-btn" data-decline-id="${req.id}">Decline</button>
        </div>
      </div>
    `).join('');
    $$('#friends-requests [data-accept-id]').forEach(btn => {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const r = await fetch('/api/friends?action=accept', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requesterId: btn.dataset.acceptId }),
          });
          if (!r.ok) throw new Error();
          toast('Friend request accepted');
          buildFriendsScreen();
        } catch (e) {
          btn.disabled = false;
          toast('Could not accept request');
        }
      };
    });
    $$('#friends-requests [data-decline-id]').forEach(btn => {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const r = await fetch('/api/friends?action=decline', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requesterId: btn.dataset.declineId }),
          });
          if (!r.ok) throw new Error();
          buildFriendsScreen();
        } catch (e) {
          btn.disabled = false;
          toast('Could not decline request');
        }
      };
    });
  } catch (e) {
    container.innerHTML = '';
  }
}

async function renderFriendsList() {
  const list = $('#friends-list');
  try {
    const r = await fetch('/api/friends');
    const friends = r.ok ? (await r.json()).friends || [] : [];
    if (friends.length === 0) {
      list.innerHTML = `<div class="empty-state"><p>No friends yet — search above to add some.</p></div>`;
      return;
    }
    list.innerHTML = `<div class="friends-section-label">Your friends</div>` + friends.map(f => `
      <div class="friend-row">
        <span class="friend-name">${escapeHtml(f.name)}</span>
        <button class="friend-list-chip" data-friend-id="${f.id}" data-friend-name="${escapeHtml(f.name)}">${escapeHtml(f.name.split(' ')[0])}'s Wishlist</button>
      </div>
    `).join('');
    $$('#friends-list [data-friend-id]').forEach(btn => {
      btn.onclick = () => {
        buildWishlistScreen({ id: btn.dataset.friendId, name: btn.dataset.friendName });
        show('wishlist');
      };
    });
  } catch (e) {
    list.innerHTML = `<div class="empty-state"><p>Could not load friends.</p></div>`;
  }
}

function friendSearchButtonLabel(status) {
  if (status === 'accepted') return 'Friends';
  if (status === 'pending') return 'Requested';
  return '+ Add';
}

async function renderFriendSearchResults() {
  const q = $('#friends-search').value.trim();
  const resultsEl = $('#friends-search-results');
  if (q.length < 2) { resultsEl.innerHTML = ''; return; }
  try {
    const r = await fetch(`/api/users/search?q=${encodeURIComponent(q)}`);
    const users = r.ok ? (await r.json()).users || [] : [];
    if (users.length === 0) {
      resultsEl.innerHTML = `<div class="friends-section-label">Search results</div><p class="modal-fine">No one found.</p>`;
      return;
    }
    resultsEl.innerHTML = `<div class="friends-section-label">Search results</div>` + users.map(u => `
      <div class="friend-row">
        <span class="friend-name">${escapeHtml(u.name)}</span>
        <button class="friend-add-btn" data-add-id="${u.id}" ${u.friendStatus ? 'disabled' : ''}>${friendSearchButtonLabel(u.friendStatus)}</button>
      </div>
    `).join('');
    $$('#friends-search-results [data-add-id]').forEach(btn => {
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = 'Sending…';
        try {
          const r = await fetch('/api/friends/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ friendId: btn.dataset.addId }),
          });
          if (!r.ok) throw new Error();
          btn.textContent = 'Requested';
          toast('Friend request sent');
        } catch (e) {
          btn.disabled = false;
          btn.textContent = '+ Add';
          toast('Could not send request');
        }
      };
    });
  } catch (e) {
    resultsEl.innerHTML = '';
  }
}
$('#friends-search').oninput = () => renderFriendSearchResults();

/* ---------- Profile ---------- */
function getDietaryPrefs() { return state.dietaryPreferences; }

async function setDietaryPrefs(set) {
  state.dietaryPreferences = set;
  try {
    await fetch('/api/users/dietary', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferences: Array.from(set) }),
    });
  } catch (e) { console.error(e); }
}

function renderAvatarInto(el, user) {
  if (user?.avatar_url) {
    el.innerHTML = `<img class="avatar-photo" src="${user.avatar_url}" alt="" />`;
  } else {
    el.textContent = (user?.name?.trim()[0] || '?').toUpperCase();
  }
}

function resizeImageToDataUrl(file, size) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    reader.onload = () => { img.src = reader.result; };
    reader.onerror = reject;
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      const scale = Math.max(size / img.width, size / img.height);
      const w = img.width * scale, h = img.height * scale;
      ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function buildProfileScreen() {
  const user = state.currentUser;
  if (!user) return;
  $('#profile-name').textContent = user.name;
  renderAvatarInto($('#profile-avatar'), user);
  $('#profile-been-count').textContent = state.beenThereCount;
  $('#profile-wishlist-count').textContent = state.wishlistCount;
  const friendsCountEl = $('#profile-friends-count');
  if (friendsCountEl) {
    try {
      const r = await fetch('/api/friends');
      friendsCountEl.textContent = r.ok ? ((await r.json()).friends || []).length : 0;
    } catch (e) { friendsCountEl.textContent = 0; }
  }
  renderDietary('#profile-dietary', getDietaryPrefs(), (opt) => {
    const set = getDietaryPrefs();
    if (set.has(opt)) set.delete(opt); else set.add(opt);
    setDietaryPrefs(set);
    buildProfileScreen();
  });
}

state.pendingAvatarDataUrl = undefined;

$('#profile-edit-btn').onclick = () => {
  $('#profile-name-input').value = state.currentUser ? state.currentUser.name : '';
  state.pendingAvatarDataUrl = undefined;
  renderAvatarInto($('#edit-avatar-preview'), state.currentUser);
  $('#edit-profile-modal').showModal();
};

$('#edit-profile-close').onclick = () => {
  state.pendingAvatarDataUrl = undefined;
  $('#edit-profile-modal').close();
};

$('#edit-avatar-preview').onclick = () => $('#edit-avatar-input').click();
$('#edit-avatar-btn').onclick = () => $('#edit-avatar-input').click();
$('#edit-avatar-input').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const dataUrl = await resizeImageToDataUrl(file, 128);
    state.pendingAvatarDataUrl = dataUrl;
    $('#edit-avatar-preview').innerHTML = `<img class="avatar-photo" src="${dataUrl}" alt="" />`;
  } catch (err) {
    toast('Could not read that image');
  }
};

$('#profile-name-save').onclick = async () => {
  const val = $('#profile-name-input').value.trim();
  const body = {};
  if (val) body.name = val;
  if (state.pendingAvatarDataUrl !== undefined) body.avatarDataUrl = state.pendingAvatarDataUrl;

  if (Object.keys(body).length > 0) {
    try {
      const r = await fetch('/api/users/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (r.ok) state.currentUser = (await r.json()).user;
    } catch (e) { console.error(e); }
  }
  state.pendingAvatarDataUrl = undefined;
  $('#edit-profile-modal').close();
  buildProfileScreen();
};
$('#profile-been-link').onclick = () => { buildSavedScreen(); show('saved'); };
$('#profile-wishlist-link').onclick = () => { buildWishlistScreen(); show('wishlist'); };
$('#profile-friends-link').onclick = () => { buildFriendsScreen(); show('friends'); };
$('#profile-settings-link').onclick = () => { buildSettingsScreen(); show('settings'); };

async function doLogout() {
  try { await fetch('/api/auth/logout', { method: 'POST' }); } catch (e) { console.error(e); }
  state.currentUser = null;
  state.dietaryPreferences = new Set();
  show('login');
}
$('#profile-logout-btn').onclick = doLogout;

/* ---------- Settings ---------- */
function buildSettingsScreen() {
  const isLocal = state.currentUser?.auth_provider === 'local';
  $('#settings-password-section').hidden = !isLocal;
  $('#settings-google-note').hidden = isLocal;
  $('#settings-current-password').value = '';
  $('#settings-new-password').value = '';
  $('#settings-password-error').hidden = true;
  $('#settings-password-success').hidden = true;
}

$('#settings-password-save').onclick = async () => {
  const currentPassword = $('#settings-current-password').value;
  const newPassword = $('#settings-new-password').value;
  const errorEl = $('#settings-password-error');
  const successEl = $('#settings-password-success');
  errorEl.hidden = true;
  successEl.hidden = true;

  if (!currentPassword || !newPassword) {
    errorEl.textContent = 'Fill in both fields';
    errorEl.hidden = false;
    return;
  }
  const btn = $('#settings-password-save');
  btn.disabled = true;
  try {
    const r = await fetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Could not update password');
    $('#settings-current-password').value = '';
    $('#settings-new-password').value = '';
    successEl.textContent = 'Password updated.';
    successEl.hidden = false;
  } catch (e) {
    errorEl.textContent = e.message;
    errorEl.hidden = false;
  } finally {
    btn.disabled = false;
  }
};

$('#settings-logout-btn').onclick = doLogout;

$('#settings-delete-account-btn').onclick = async () => {
  const sure = confirm('Delete your account? This removes your profile, dietary preferences, Been There, Wish List, and friend connections. This cannot be undone.');
  if (!sure) return;
  try {
    const r = await fetch('/api/users/me', { method: 'DELETE' });
    if (!r.ok) throw new Error('Could not delete account');
    state.currentUser = null;
    state.dietaryPreferences = new Set();
    show('login');
    toast('Account deleted');
  } catch (e) {
    toast(e.message || 'Could not delete account');
  }
};

/* ---------- Init ---------- */
async function init() {
  const urlParams = new URLSearchParams(window.location.search);
  // ?join= is the older form of the invite link
  const joinCode = (urlParams.get('room') || urlParams.get('join') || '').trim().toUpperCase();
  const authError = urlParams.get('authError');
  const justAuthed = urlParams.get('authed') === 'google';
  if (authError) toast('Google sign-in did not go through — try again or use email.');

  if (/^[A-Z0-9]{4}$/.test(joinCode)) {
    const loggedIn = await hydrateCurrentUser();
    renderRecents();
    if (loggedIn) {
      enterApp();
      joinRoom(joinCode);
      return;
    }
    if (await openGuest(joinCode)) return;
    // Bad or expired invite: carry on as a normal visit
  }

  if (!localStorage.getItem('forknife:onboarded')) {
    show('onboarding');
    return;
  }

  if (justAuthed) {
    window.history.replaceState({}, '', window.location.pathname);
    $('#auth-loading-title').textContent = 'Setting your table…';
    show('auth-loading');
    const ok = await hydrateCurrentUser();
    if (ok) enterApp();
    else { show('login'); toast('Sign-in did not complete — try again.'); }
    renderRecents();
    return;
  }

  const ok = await hydrateCurrentUser();
  if (ok) enterApp();
  else { show('login'); }
  renderRecents();
}
init();
