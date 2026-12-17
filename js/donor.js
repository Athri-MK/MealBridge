// ==========================================================================
// MealBridge: donor dashboard
// Auth guard, listing creation, live feed, stats and WhatsApp links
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
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

const LISTINGS = 'food_listings';
const HOME = './index.html';

// Tailwind classes for each status badge
const BADGES = {
  'Available': 'bg-amber-100 text-amber-800',
  'Claimed': 'bg-[#C2410C]/10 text-[#9A3412]',
  'Picked Up': 'bg-[#115E59]/10 text-[#115E59]'
};

// ---------- DOM references ----------

const $ = (id) => document.getElementById(id);

const form = $('postFoodForm');
const submitButton = form.querySelector('button[type="submit"]');
const formAlert = $('formAlert');
const feedAlert = $('feedAlert');
const container = $('listingsContainer');

// ---------- State ----------

let currentUid = null;
let profile = null;
let listings = [];
let unsubscribe = null;

// ---------- Small helpers ----------

function showAlert(box, type, message) {
  box.textContent = message;
  box.classList.remove('hidden', 'alert-error', 'alert-success', 'alert-warning');
  box.classList.add(`alert-${type}`);
}

function clearAlert(box) {
  box.textContent = '';
  box.classList.add('hidden');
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

/** Value for the datetime-local "min" attribute, in the user's local time. */
function localInputValue(date) {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return shifted.toISOString().slice(0, 16);
}

// ---------- WhatsApp deep links ----------

/**
 * Builds a wa.me link. With a phone number the chat opens directly;
 * without one, WhatsApp asks the user to choose a contact or group.
 */
function whatsappLink(message, phone) {
  const number = normalisePhone(phone);
  const target = number ? `91${number}` : '';
  return `https://wa.me/${target}?text=${encodeURIComponent(message)}`;
}

function broadcastMessage(item) {
  return [
    '*Surplus food available (MealBridge)*',
    `From: ${item.donorName}`,
    `Food: ${item.foodDescription} (${item.foodType})`,
    `Servings: about ${item.servings}`,
    `Pick up before: ${formatDeadline(item.pickupDeadline)}`,
    `Address: ${item.donorAddress}`,
    `Contact: ${item.donorPhone}`
  ].join('\n');
}

function chatMessage(item) {
  return [
    `Hello ${item.claimedByNgoName || 'there'}, this is ${item.donorName} (MealBridge).`,
    `You claimed: ${item.foodDescription} (about ${item.servings} servings).`,
    `Please pick it up before ${formatDeadline(item.pickupDeadline)}.`,
    `Address: ${item.donorAddress}`
  ].join('\n');
}

// ---------- Auth and role guard ----------

function redirectHome() {
  if (unsubscribe) unsubscribe();
  unsubscribe = null;
  window.location.replace(HOME);
}

onAuthStateChanged(auth, async (user) => {
  if (!user) return redirectHome();

  try {
    const snapshot = await getDoc(doc(db, 'users', user.uid));
    const data = snapshot.exists() ? snapshot.data() : null;

    if (!data || data.role !== 'donor' || data.isVerified !== true) {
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
  $('donorNameDisplay').textContent = profile.name;
  $('donorPhone').value = profile.phone || '';
  $('donorAddress').value = profile.address || '';
  $('pickupDeadline').min = localInputValue(new Date());

  $('guardMessage').classList.add('hidden');
  $('dashboard').classList.remove('hidden');
  submitButton.disabled = false;

  listenToListings();
}

// ---------- Sign out ----------

$('logoutBtn').addEventListener('click', async () => {
  try {
    await signOut(auth);
    redirectHome();
  } catch (error) {
    console.error(error);
    showAlert(feedAlert, 'error', 'Could not sign out. Please try again.');
  }
});

// ---------- Create listing ----------

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearAlert(formAlert);

  const foodDescription = $('foodDescription').value.trim();
  const foodType = $('foodType').value;
  const servings = Number($('servings').value);
  const deadline = new Date($('pickupDeadline').value);
  const donorPhone = normalisePhone($('donorPhone').value);
  const donorAddress = $('donorAddress').value.trim();

  if (!foodDescription || !donorAddress) {
    return showAlert(formAlert, 'error', 'Please describe the food and give a pickup address.');
  }
  if (!Number.isInteger(servings) || servings < 5) {
    return showAlert(formAlert, 'error', 'Servings must be a whole number, at least 5.');
  }
  if (Number.isNaN(deadline.getTime()) || deadline <= new Date()) {
    return showAlert(formAlert, 'error', 'The pickup deadline must be in the future.');
  }
  if (!donorPhone) {
    return showAlert(formAlert, 'error', 'Enter a valid 10-digit Indian mobile number.');
  }

  submitButton.disabled = true;
  submitButton.classList.add('is-loading');
  submitButton.textContent = 'Publishing…';

  try {
    await addDoc(collection(db, LISTINGS), {
      donorId: currentUid,
      donorName: profile.name,
      donorPhone,
      donorAddress,
      foodDescription,
      foodType,
      servings,
      pickupDeadline: deadline, // stored as a Firestore Timestamp
      status: 'Available',
      claimedByNgoId: null,
      claimedByNgoName: null,
      claimedByNgoPhone: null,
      createdAt: serverTimestamp()
    });

    // Clear the food details but keep the pickup contact for next time
    $('foodDescription').value = '';
    $('servings').value = '';
    $('pickupDeadline').value = '';
    showAlert(formAlert, 'success', 'Listing published. Use "Broadcast on WhatsApp" to tell receivers.');
  } catch (error) {
    console.error(error);
    showAlert(formAlert, 'error', 'Could not publish the listing. Please try again.');
  } finally {
    submitButton.disabled = false;
    submitButton.classList.remove('is-loading');
    submitButton.textContent = 'Publish Surplus Listing';
  }
});

// ---------- Real-time feed ----------

function listenToListings() {
  if (unsubscribe) return; // already listening

  const ownListings = query(collection(db, LISTINGS), where('donorId', '==', currentUid));

  unsubscribe = onSnapshot(
    ownListings,
    (snapshot) => {
      listings = snapshot.docs.map((d) => ({
        id: d.id,
        // "estimate" fills createdAt locally before the server confirms it
        ...d.data({ serverTimestamps: 'estimate' })
      }));

      // Newest first, sorted here so no composite index is needed
      listings.sort((a, b) => (toDate(b.createdAt) ?? 0) - (toDate(a.createdAt) ?? 0));

      renderStats();
      renderListings();
    },
    (error) => {
      console.error(error);
      unsubscribe = null;
      container.replaceChildren();
      showAlert(feedAlert, 'error', 'Could not load your listings. Check your connection and reload.');
    }
  );

  // Re-render each minute so passed deadlines are flagged without a reload
  setInterval(() => {
    $('pickupDeadline').min = localInputValue(new Date());
    if (listings.length) renderListings();
  }, 60000);
}

function renderStats() {
  const active = listings.filter((i) => i.status === 'Available' || i.status === 'Claimed');
  const rescued = listings
    .filter((i) => i.status === 'Picked Up')
    .reduce((sum, i) => sum + (Number(i.servings) || 0), 0);

  $('statTotalPosts').textContent = listings.length;
  $('statActivePosts').textContent = active.length;
  $('statTotalServings').textContent = rescued;
}

function renderListings() {
  if (!listings.length) {
    container.replaceChildren(
      el('p', 'card p-5 text-sm text-[#57534E]', 'No listings yet. Your first post will appear here.')
    );
    return;
  }
  container.replaceChildren(...listings.map(listingCard));
}

function listingCard(item) {
  const card = el('article', 'card p-5');

  const header = el('div', 'flex items-start justify-between gap-3');
  header.append(
    el('h3', 'font-bold leading-snug break-words min-w-0', item.foodDescription),
    el('span', `shrink-0 px-3 py-1 rounded-full text-xs font-bold ${BADGES[item.status] || 'bg-stone-100'}`, item.status)
  );

  const details = el('div', 'mt-2 text-sm text-[#57534E] space-y-1 break-words');
  details.append(
    el('p', '', `${item.foodType} · ${item.servings} servings`),
    el('p', '', `Pick up before ${formatDeadline(item.pickupDeadline)}`),
    el('p', '', item.donorAddress)
  );

  const actions = el('div', 'mt-4 flex flex-wrap gap-2');
  card.append(header, details);

  if (item.status === 'Available') {
    const expired = toDate(item.pickupDeadline) <= new Date();
    if (expired) {
      // Do not invite anyone to collect food past its safe time
      card.append(el('p', 'alert alert-warning mt-3', 'The safe pickup deadline has passed. Please cancel this listing.'));
    } else {
      actions.append(linkButton('Broadcast on WhatsApp', whatsappLink(broadcastMessage(item))));
    }
    actions.append(actionButton('Cancel Listing', () => cancelListing(item)));
  } else if (item.status === 'Claimed') {
    const claimedBy = el('p', 'mt-3 text-sm', 'Claimed by ');
    claimedBy.append(el('strong', '', item.claimedByNgoName || 'a verified NGO'));
    card.append(claimedBy);

    actions.append(
      linkButton('Chat with NGO on WhatsApp', whatsappLink(chatMessage(item), item.claimedByNgoPhone)),
      actionButton('Mark as Picked Up', () => markPickedUp(item))
    );
  } else if (item.status === 'Picked Up') {
    actions.append(el('p', 'text-sm font-bold text-[#115E59]', '✓ Completed & Rescued'));
  }

  card.append(actions);
  return card;
}

function linkButton(label, href) {
  const link = el('a', 'btn btn-primary !text-sm', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function actionButton(label, handler) {
  const button = el('button', 'btn btn-secondary !text-sm', label);
  button.type = 'button';
  button.addEventListener('click', handler);
  return button;
}

// ---------- Listing actions ----------

async function cancelListing(item) {
  if (!window.confirm(`Cancel the listing "${item.foodDescription}"? This cannot be undone.`)) return;
  clearAlert(feedAlert);
  try {
    await deleteDoc(doc(db, LISTINGS, item.id));
  } catch (error) {
    console.error(error);
    showAlert(feedAlert, 'error', 'Could not cancel. An NGO may have just claimed this listing.');
  }
}

async function markPickedUp(item) {
  clearAlert(feedAlert);
  try {
    await updateDoc(doc(db, LISTINGS, item.id), { status: 'Picked Up' });
  } catch (error) {
    console.error(error);
    showAlert(feedAlert, 'error', 'Could not update the listing. Please try again.');
  }
}