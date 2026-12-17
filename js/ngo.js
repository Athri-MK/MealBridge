// ==========================================================================
// MealBridge: receiver (NGO) dashboard
// Auth guard, live feeds, atomic claiming, pickup completion
// ==========================================================================

import { auth, db } from './firebase-config.js';
import {
  onAuthStateChanged,
  signOut
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import {
  doc,
  getDoc,
  collection,
  query,
  where,
  onSnapshot,
  runTransaction,
  updateDoc,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

const LISTINGS = 'food_listings';
const HOME = './index.html';
const ALREADY_CLAIMED = 'Sorry, another NGO just claimed this meal.';

// ---------- DOM references ----------

const $ = (id) => document.getElementById(id);

const pageAlert = $('pageAlert');
const availableFeed = $('availableFeed');
const myClaimsFeed = $('myClaimsFeed');
const filterButtons = [...$('foodFilter').querySelectorAll('button')];

// ---------- State ----------

let currentUid = null;
let profile = null;
let available = null;   // null until the first snapshot arrives
let myClaims = null;
let activeFilter = 'All';
let unsubscribers = [];
let refreshTimer = null;
const claiming = new Set(); // listing ids with a claim in progress

// ---------- Small helpers ----------

/** An error whose message is safe and useful to show to the user. */
class ClaimError extends Error {}

function showAlert(type, message) {
  pageAlert.textContent = message;
  pageAlert.classList.remove('hidden', 'alert-error', 'alert-success', 'alert-warning');
  pageAlert.classList.add(`alert-${type}`);
  pageAlert.scrollIntoView({ block: 'nearest' });
}

function clearAlert() {
  pageAlert.textContent = '';
  pageAlert.classList.add('hidden');
}

/** Creates an element. Text goes in via textContent, so user data is never parsed as HTML. */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Returns a 10-digit Indian mobile number, or null. */
function normalisePhone(raw) {
  let digits = String(raw ?? '').replace(/[\s-]/g, '');
  digits = digits.replace(/^(\+91|91(?=\d{10}$)|0(?=\d{10}$))/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

/** Firestore Timestamp (or Date) to Date. */
function toDate(value) {
  if (!value) return null;
  return typeof value.toDate === 'function' ? value.toDate() : new Date(value);
}

function formatDeadline(value) {
  const date = toDate(value);
  return date
    ? date.toLocaleString('en-IN', {
        day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true
      })
    : 'Not set';
}

function isExpired(item) {
  const deadline = toDate(item.pickupDeadline);
  return !deadline || deadline <= new Date();
}

/** Converts a query snapshot to a list, newest first (no composite index needed). */
function toSortedList(snapshot) {
  return snapshot.docs
    .map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
    .sort((a, b) => (toDate(b.createdAt) ?? 0) - (toDate(a.createdAt) ?? 0));
}

/** WhatsApp chat link to the donor, or null if the stored number is unusable. */
function donorChatLink(item) {
  const cleanPhone = normalisePhone(item.donorPhone);
  if (!cleanPhone) return null;

  const url = new URL('https://' + 'wa.me/91' + cleanPhone);
  url.searchParams.set('text', [
    `Hello ${item.donorName}, this is ${profile.name} (MealBridge).`,
    `We have claimed: ${item.foodDescription} (about ${item.servings} servings).`,
    `We will collect it before ${formatDeadline(item.pickupDeadline)}.`
  ].join('\n'));
  return url.toString();
}

// ---------- Auth and role guard ----------

function stopListening() {
  unsubscribers.forEach((unsubscribe) => unsubscribe());
  unsubscribers = [];
  clearInterval(refreshTimer);
}

function redirectHome() {
  stopListening();
  window.location.replace(HOME);
}

onAuthStateChanged(auth, async (user) => {
  if (!user) return redirectHome();

  try {
    const snapshot = await getDoc(doc(db, 'users', user.uid));
    const data = snapshot.exists() ? snapshot.data() : null;

    if (!data || data.role !== 'ngo' || data.isVerified !== true) {
      return redirectHome();
    }

    currentUid = user.uid;
    profile = data;
    startDashboard();
  } catch (error) {
    // The check could not run, so keep the dashboard hidden and say why
    console.error(error);
    $('guardMessage').textContent =
      'We could not verify your account. Check your connection and reload the page.';
  }
});

function startDashboard() {
  if (unsubscribers.length) return; // already running

  $('ngoNameDisplay').textContent = profile.name;
  $('guardMessage').classList.add('hidden');
  $('dashboard').classList.remove('hidden');

  paintFilters();
  listenToListings();
}

$('logoutBtn').addEventListener('click', async () => {
  try {
    await signOut(auth);
    redirectHome();
  } catch (error) {
    console.error(error);
    showAlert('error', 'Could not sign out. Please try again.');
  }
});

// ---------- Real-time feeds ----------

function listenToListings() {
  // Two narrow queries, so an NGO never downloads other NGOs' claimed pickups
  const listings = collection(db, LISTINGS);

  const watch = (filter, feed, onData) =>
    onSnapshot(
      filter,
      (snapshot) => {
        onData(toSortedList(snapshot));
        render();
      },
      (error) => {
        console.error(error);
        feed.replaceChildren();
        showAlert('error', 'Could not load listings. Check your connection and reload the page.');
      }
    );

  unsubscribers = [
    watch(query(listings, where('status', '==', 'Available')), availableFeed, (list) => { available = list; }),
    watch(query(listings, where('claimedByNgoId', '==', currentUid)), myClaimsFeed, (list) => { myClaims = list; })
  ];

  // Drop listings from the feed as their pickup deadlines pass
  refreshTimer = setInterval(render, 30000);
}

// ---------- Rendering ----------

function render() {
  if (available) renderAvailable();
  if (myClaims) renderMyClaims();
}

function emptyState(message) {
  return el('p', 'card p-5 text-sm text-[#57534E]', message);
}

function renderAvailable() {
  const live = available.filter((item) => !isExpired(item)); // never offer unsafe food
  $('statAvailableCount').textContent = live.length;

  const shown = live.filter((item) => activeFilter === 'All' || item.foodType === activeFilter);
  const emptyText = activeFilter === 'All'
    ? 'No surplus food is listed right now. New posts appear here automatically.'
    : `No ${activeFilter} food is listed right now.`;

  availableFeed.replaceChildren(
    ...(shown.length ? shown.map(availableCard) : [emptyState(emptyText)])
  );
}

function renderMyClaims() {
  $('statMyClaimsCount').textContent = myClaims.filter((i) => i.status === 'Claimed').length;
  $('statRescuedServings').textContent = myClaims
    .filter((i) => i.status === 'Picked Up')
    .reduce((sum, i) => sum + (Number(i.servings) || 0), 0);

  myClaimsFeed.replaceChildren(
    ...(myClaims.length ? myClaims.map(claimCard) : [emptyState('Food you claim will appear here.')])
  );
}

/** Donor name, description and a badge: shared by both card types. */
function cardHeader(item, badge) {
  const header = el('div', 'flex items-start justify-between gap-3');
  const titles = el('div', 'min-w-0 break-words');
  titles.append(
    el('p', 'text-xs font-bold text-[#57534E]', item.donorName),
    el('h3', 'mt-1 font-bold leading-snug', item.foodDescription)
  );
  header.append(titles, badge);
  return header;
}

function pill(text, colours) {
  return el('span', `shrink-0 px-3 py-1 rounded-full text-xs font-bold ${colours}`, text);
}

function availableCard(item) {
  const card = el('article', 'card p-5');
  const typeColours = item.foodType === 'Veg' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800';

  const details = el('div', 'mt-3 text-sm text-[#57534E] space-y-1 break-words');
  details.append(
    el('p', '', `About ${item.servings} servings`),
    el('p', 'font-bold text-[#1C1917]', `Pick up before ${formatDeadline(item.pickupDeadline)}`),
    el('p', '', item.donorAddress)
  );

  const busy = claiming.has(item.id);
  const button = el('button', 'btn btn-primary w-full mt-4', busy ? 'Claiming…' : 'Claim This Food');
  button.type = 'button';
  button.disabled = busy;
  button.classList.toggle('is-loading', busy);
  button.addEventListener('click', () => claimListing(item.id));

  card.append(cardHeader(item, pill(item.foodType, typeColours)), details, button);
  return card;
}

function claimCard(item) {
  const card = el('article', 'card p-5');
  const done = item.status === 'Picked Up';
  const badge = done
    ? pill('Pickup Completed', 'bg-[#115E59] text-white')
    : pill('Claimed', 'bg-[#C2410C]/10 text-[#9A3412]');

  card.append(
    cardHeader(item, badge),
    el('p', 'mt-3 text-sm text-[#57534E]', `${item.foodType} · ${item.servings} servings`)
  );
  if (done) return card;

  // Contact details are what the driver needs, so make them prominent
  const contact = el('div', 'mt-3 rounded-lg bg-[#F7F5F0] p-3 break-words');
  const phone = el('a', 'block text-lg font-extrabold text-[#115E59]', item.donorPhone);
  phone.href = `tel:${normalisePhone(item.donorPhone) ?? ''}`;
  contact.append(phone, el('p', 'mt-1 text-sm font-bold', item.donorAddress));

  card.append(
    contact,
    el('p', 'mt-3 text-sm', `Pick up before ${formatDeadline(item.pickupDeadline)}`)
  );
  if (isExpired(item)) {
    card.append(el('p', 'alert alert-warning mt-3', 'The safe pickup deadline has passed. Check the food with the donor before using it.'));
  }

  const actions = el('div', 'mt-4 flex flex-col gap-2');
  const chatUrl = donorChatLink(item);
  if (chatUrl) {
    const link = el('a', 'btn btn-primary !text-sm', 'Chat with Donor on WhatsApp');
    link.href = chatUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    actions.append(link);
  }

  const complete = el('button', 'btn btn-secondary !text-sm', 'Confirm Pickup Completed');
  complete.type = 'button';
  complete.addEventListener('click', () => completePickup(item));
  actions.append(complete);

  card.append(actions);
  return card;
}

// ---------- Filter pills ----------

function paintFilters() {
  filterButtons.forEach((button) => {
    const active = button.dataset.filter === activeFilter;
    button.setAttribute('aria-pressed', String(active));
    ['bg-[#115E59]', 'text-white', 'border-[#115E59]'].forEach((c) => button.classList.toggle(c, active));
    ['bg-white', 'text-[#57534E]', 'border-[#E6E1D6]'].forEach((c) => button.classList.toggle(c, !active));
  });
}

filterButtons.forEach((button) => {
  button.addEventListener('click', () => {
    activeFilter = button.dataset.filter;
    paintFilters();
    render();
  });
});

// ---------- Actions ----------

async function claimListing(listingId) {
  if (claiming.has(listingId)) return;
  claiming.add(listingId);
  clearAlert();
  render();

  try {
    // Firestore re-runs this if the document changes before the commit,
    // so only one NGO can move it out of "Available".
    await runTransaction(db, async (transaction) => {
      const ref = doc(db, LISTINGS, listingId);
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists()) throw new ClaimError('Sorry, the donor has cancelled this listing.');
      if (snapshot.data().status !== 'Available') throw new ClaimError(ALREADY_CLAIMED);
      if (isExpired(snapshot.data())) throw new ClaimError('Sorry, the safe pickup deadline has passed.');

      transaction.update(ref, {
        status: 'Claimed',
        claimedByNgoId: currentUid,
        claimedByNgoName: profile.name,
        claimedByNgoPhone: profile.phone,
        claimedAt: serverTimestamp()
      });
    });
    showAlert('success', 'Claimed. The donor’s contact details are under "Our Claimed & Completed Pickups".');
  } catch (error) {
    console.error(error);
    showAlert(
      error instanceof ClaimError ? 'warning' : 'error',
      error instanceof ClaimError ? error.message : 'Could not claim this food. Please try again.'
    );
  } finally {
    claiming.delete(listingId);
    render();
  }
}

async function completePickup(item) {
  if (!window.confirm(`Confirm that "${item.foodDescription}" has been collected?`)) return;
  clearAlert();
  try {
    await updateDoc(doc(db, LISTINGS, item.id), { status: 'Picked Up' });
  } catch (error) {
    console.error(error);
    showAlert('error', 'Could not update the pickup. Please try again.');
  }
}