import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';

export interface FirebasePublicConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId: string;
}

export interface AuthInitState {
  enabled: boolean;
  projectId?: string;
}

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let initialized = false;
let authEnabled = false;

function readEnvConfig(): FirebasePublicConfig | null {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY;
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID;
  const appId = import.meta.env.VITE_FIREBASE_APP_ID;
  if (!apiKey || !projectId || !appId) return null;

  return {
    apiKey,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`,
    projectId,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || `${projectId}.firebasestorage.app`,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
    appId,
  };
}

export async function initFirebaseAuth(): Promise<AuthInitState> {
  if (initialized) {
    return { enabled: authEnabled, projectId: app?.options.projectId };
  }

  let config: FirebasePublicConfig | null = readEnvConfig();
  if (!config) {
    try {
      const res = await fetch('/api/auth/config');
      if (res.ok) {
        const data = (await res.json()) as {
          enabled?: boolean;
          firebaseConfig?: FirebasePublicConfig;
        };
        if (data.enabled && data.firebaseConfig?.apiKey && data.firebaseConfig?.projectId) {
          config = data.firebaseConfig;
        }
      }
    } catch {
      // Fallback to unconfigured state if backend config endpoint fails
    }
  }

  if (config) {
    app = getApps().length > 0 ? getApps()[0] : initializeApp(config);
    auth = getAuth(app);
    authEnabled = true;
  }

  initialized = true;
  return { enabled: authEnabled, projectId: config?.projectId };
}

export function isFirebaseConfigured(): boolean {
  return authEnabled && auth !== null;
}

export function subscribeAuthState(callback: (user: User | null) => void): () => void {
  if (!auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}

export async function loginWithGoogle(): Promise<User> {
  if (!auth) throw new Error('Firebase Authentication is not configured.');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
}

export async function loginWithEmail(email: string, password: string): Promise<User> {
  if (!auth) throw new Error('Firebase Authentication is not configured.');
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function registerWithEmail(email: string, password: string): Promise<User> {
  if (!auth) throw new Error('Firebase Authentication is not configured.');
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function logoutFirebase(): Promise<void> {
  if (auth) {
    await signOut(auth);
  }
}

export async function getFirebaseIdToken(): Promise<string | null> {
  if (!auth?.currentUser) return null;
  return auth.currentUser.getIdToken();
}
