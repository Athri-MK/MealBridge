// ==========================================================================
// MealBridge: Firebase initialisation (v10.12.0 modular SDK via CDN)
// Replace the placeholders with the values from:
// Firebase Console > Project settings > General > Your apps > Web app
// ==========================================================================

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

// A Firebase web API key identifies the project; it is not a secret.
// Your data is protected by Firestore Security Rules (see firestore.rules).
const firebaseConfig = {
  apiKey: "AIzaSyCaLbagLyavYBLKipmYAQkxVjVlMjT2hzM",
  authDomain: "mealbridge-d995d.firebaseapp.com",
  projectId: "mealbridge-d995d",
  storageBucket: "mealbridge-d995d.firebasestorage.app",
  messagingSenderId: "1050162749583",
  appId: "1:1050162749583:web:58d1bb57e6fc84b29d50fa",
  measurementId: "G-SJZXT87TSK"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);