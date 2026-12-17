// ==========================================================================
// MealBridge: tabbed auth card, Google Sign-In, registration and login
// ==========================================================================

import { auth, db } from './firebase-config.js';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  deleteUser
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import {
  doc,
  setDoc,
  getDoc,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

// ---------- Constants ----------

const PENDING_MESSAGE =
  'Your organization is currently under verification by the MealBridge team.';

const GOOGLE_PENDING_MESSAGE =
  'Your Google account is registered and awaiting Admin verification before dashboard access.';

// Relative paths only, so GitHub Pages subfolders work
const DASHBOARDS = {
  donor: './donor.html',
  ngo: './ngo.html'
};

const ERROR_MESSAGES = {
  'auth/email-already-in-use': 'An account with this email already exists. Try logging in instead.',
  'auth/invalid-credential': 'Incorrect email or password.',
  'auth/invalid-email': 'Please enter a valid email address.',
  'auth/weak-password': 'Password is too weak. Use at least 6 characters.',
  'auth/user-disabled': 'This account has been disabled. Please contact the MealBridge team.',
  'auth/too-many-requests': 'Too many attempts. Please wait a few minutes and try again.',
  'auth/network-request-failed': 'Network problem. Check your internet connection and try again.',
  'auth/operation-not-allowed': 'This sign-in method is not enabled for this Firebase project.',
  'auth/popup-closed-by-user': 'Google sign-in popup was closed before completing sign-in.',
  'auth/cancelled-popup-request': 'Sign-in request was cancelled. Please try again.',
  'auth/popup-blocked': 'Sign-in popup was blocked by your browser. Please allow popups and try again.',
  'auth/account-exists-with-different-credential': 'An account already exists with this email using a different sign-in method.',
  'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'Firebase is not configured yet. Add your project keys in js/firebase-config.js.',
  'permission-denied': 'Permission denied by the database. Check your Firestore Security Rules.',
  'unavailable': 'The database is unreachable right now. Please try again shortly.'
};

// ---------- DOM references ----------

const authMainPanel = document.getElementById('auth-main-panel');
const googleSignInBtn = document.getElementById('google-signin-btn');
const googleProfileForm = document.getElementById('google-profile-form');
const googleProfileCancelBtn = document.getElementById('google-profile-cancel');

const tabs = {
  login: document.getElementById('tab-login'),
  register: document.getElementById('tab-register')
};
const panels = {
  login: document.getElementById('login-form'),
  register: document.getElementById('register-form')
};
const alerts = {
  login: document.getElementById('login-alert'),
  register: document.getElementById('register-alert'),
  google: document.getElementById('google-auth-alert'),
  googleProfile: document.getElementById('google-profile-alert')
};

// ---------- UI helpers ----------

function showTab(name) {
  Object.keys(tabs).forEach((key) => {
    const active = key === name;
    tabs[key].setAttribute('aria-selected', String(active));
    panels[key].classList.toggle('hidden', !active);
  });
}

function showGoogleProfileForm(visible) {
  authMainPanel.classList.toggle('hidden', visible);
  googleProfileForm.classList.toggle('hidden', !visible);
}

function showAlert(box, type, message) {
  box.textContent = message; // textContent avoids HTML injection
  box.className = `alert alert-${type}`;
}

function clearAlert(box) {
  box.textContent = '';
  box.className = 'alert hidden';
}

function clearAllAlerts() {
  Object.values(alerts).forEach(clearAlert);
}

function setLoading(button, isLoading, loadingText) {
  if (isLoading) {
    button.dataset.html = button.innerHTML;
    button.textContent = loadingText;
  } else if (button.dataset.html !== undefined) {
    button.innerHTML = button.dataset.html;
  }
  button.disabled = isLoading;
  button.classList.toggle('is-loading', isLoading);
}

function friendlyError(error) {
  console.error(error);
  return ERROR_MESSAGES[error.code] || 'Something went wrong. Please try again.';
}

/** Accepts "98765 43210", "+91-9876543210" etc. Returns 10 digits or null. */
function normalisePhone(raw) {
  let digits = raw.replace(/[\s-]/g, '');
  digits = digits.replace(/^(\+91|91(?=\d{10}$)|0(?=\d{10}$))/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

// ---------- Registration ----------

async function handleRegister(event) {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const box = alerts.register;
  clearAlert(box);
  clearAlert(alerts.google);

  const name = form.elements.name.value.trim();
  const role = form.elements.role.value;
  const phone = normalisePhone(form.elements.phone.value);
  const address = form.elements.address.value.trim();
  const email = form.elements.email.value.trim().toLowerCase();
  const password = form.elements.password.value;

  if (!name || !address) {
    return showAlert(box, 'error', 'Please fill in your organization name and address.');
  }
  if (!Object.hasOwn(DASHBOARDS, role)) {
    return showAlert(box, 'error', 'Please select your role.');
  }
  if (!phone) {
    return showAlert(box, 'error', 'Enter a valid 10-digit Indian mobile number (starting 6 to 9).');
  }

  setLoading(button, true, 'Creating account…');

  try {
    const { user } = await createUserWithEmailAndPassword(auth, email, password);

    try {
      await setDoc(doc(db, 'users', user.uid), {
        name,
        email,
        role,
        phone,
        address,
        isVerified: false,
        createdAt: serverTimestamp()
      });
    } catch (writeError) {
      // Roll back, so the email is not stuck on an account with no profile
      await deleteUser(user).catch(console.error);
      throw writeError;
    }

    // New accounts are signed in automatically; end that session right away
    await signOut(auth);

    form.reset();
    showAlert(
      box,
      'success',
      'Registration received. Your account is pending admin verification. ' +
      'You can access your dashboard once the MealBridge team approves it.'
    );
  } catch (error) {
    await signOut(auth).catch(console.error);
    showAlert(box, 'error', friendlyError(error));
  } finally {
    setLoading(button, false);
  }
}

// ---------- Login ----------

async function handleLogin(event) {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const box = alerts.login;
  clearAlert(box);
  clearAlert(alerts.google);

  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;

  setLoading(button, true, 'Signing in…');

  try {
    const { user } = await signInWithEmailAndPassword(auth, email, password);
    const snapshot = await getDoc(doc(db, 'users', user.uid));

    // Anything other than a literal true counts as unverified
    if (!snapshot.exists() || snapshot.data().isVerified !== true) {
      await signOut(auth);
      showAlert(box, 'warning', PENDING_MESSAGE);
      return;
    }

    const { role } = snapshot.data();
    if (!Object.hasOwn(DASHBOARDS, role)) {
      await signOut(auth);
      showAlert(box, 'error', 'Your account has no valid role. Please contact the MealBridge team.');
      return;
    }

    showAlert(box, 'success', 'Verified. Opening your dashboard…');
    window.location.assign(DASHBOARDS[role]);
  } catch (error) {
    // Never leave a half-checked session signed in
    await signOut(auth).catch(console.error);
    showAlert(box, 'error', friendlyError(error));
  } finally {
    setLoading(button, false);
  }
}

// ---------- Google Sign-In ----------

async function handleGoogleSignIn() {
  clearAllAlerts();
  setLoading(googleSignInBtn, true, 'Connecting to Google…');

  try {
    const provider = new GoogleAuthProvider();
    const { user } = await signInWithPopup(auth, provider);
    const snapshot = await getDoc(doc(db, 'users', user.uid));

    if (snapshot.exists()) {
      // Case A: Existing user profile
      const data = snapshot.data();
      if (data.isVerified !== true) {
        await signOut(auth);
        showAlert(alerts.google, 'warning', GOOGLE_PENDING_MESSAGE);
        return;
      }

      if (!Object.hasOwn(DASHBOARDS, data.role)) {
        await signOut(auth);
        showAlert(alerts.google, 'error', 'Your account has no valid role. Please contact the MealBridge team.');
        return;
      }

      showAlert(alerts.google, 'success', 'Verified. Opening your dashboard…');
      window.location.assign(DASHBOARDS[data.role]);
      return;
    }

    // Case B: First-time Google user — show inline profile completion form
    googleProfileForm.reset();
    googleProfileForm.elements.name.value = user.displayName || '';
    googleProfileForm.elements.email.value = (user.email || '').toLowerCase();
    clearAlert(alerts.googleProfile);
    showGoogleProfileForm(true);
  } catch (error) {
    await signOut(auth).catch(console.error);
    showAlert(alerts.google, 'error', friendlyError(error));
  } finally {
    setLoading(googleSignInBtn, false);
  }
}

async function handleGoogleProfileSubmit(event) {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const box = alerts.googleProfile;
  clearAlert(box);

  const user = auth.currentUser;
  if (!user) {
    showGoogleProfileForm(false);
    showAlert(alerts.google, 'error', 'Your Google session expired. Please click "Continue with Google" again.');
    return;
  }

  const name = form.elements.name.value.trim();
  const email = (user.email || form.elements.email.value).trim().toLowerCase();
  const role = form.elements.role.value;
  const phone = normalisePhone(form.elements.phone.value);
  const address = form.elements.address.value.trim();

  if (!name || !address) {
    return showAlert(box, 'error', 'Please fill in your organization name and address in Shivamogga.');
  }
  if (!Object.hasOwn(DASHBOARDS, role)) {
    return showAlert(box, 'error', 'Please select your role.');
  }
  if (!phone) {
    return showAlert(box, 'error', 'Enter a valid 10-digit Indian mobile number (starting 6 to 9).');
  }

  setLoading(button, true, 'Submitting profile…');

  try {
    await setDoc(doc(db, 'users', user.uid), {
      name,
      email,
      role,
      phone,
      address,
      isVerified: false,
      createdAt: serverTimestamp()
    });

    await signOut(auth);
    form.reset();
    showGoogleProfileForm(false);
    showTab('login');
    showAlert(
      alerts.google,
      'success',
      'Profile submitted for Admin verification. You can sign in once the MealBridge team approves your organization.'
    );
  } catch (error) {
    showAlert(box, 'error', friendlyError(error));
  } finally {
    setLoading(button, false);
  }
}

async function handleGoogleProfileCancel() {
  await signOut(auth).catch(console.error);
  googleProfileForm.reset();
  clearAllAlerts();
  showGoogleProfileForm(false);
}

// ---------- Event wiring ----------

tabs.login.addEventListener('click', () => {
  clearAlert(alerts.google);
  showTab('login');
});
tabs.register.addEventListener('click', () => {
  clearAlert(alerts.google);
  showTab('register');
});

panels.login.addEventListener('submit', handleLogin);
panels.register.addEventListener('submit', handleRegister);
googleSignInBtn.addEventListener('click', handleGoogleSignIn);
googleProfileForm.addEventListener('submit', handleGoogleProfileSubmit);
googleProfileCancelBtn.addEventListener('click', handleGoogleProfileCancel);

// Action buttons start disabled in the HTML. Enabling them here means a form
// or auth trigger can never act natively if this script (or Firebase CDN) fails to load.
document.querySelectorAll('button[type="submit"]').forEach((button) => {
  button.disabled = false;
});
googleSignInBtn.disabled = false;
