const { getApps } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

/**
 * Hybrid persistence store: uses Cloud Firestore when Firebase is initialized
 * and reachable, with seamless in-memory fallback for local dev or if Firestore
 * has not been provisioned yet.
 */
class HybridStore {
  constructor() {
    this.invites = new Map();
    this.reservations = new Map();
    this.firestore = null;
    this.firestoreChecked = false;
    this.firestoreAvailable = false;
  }

  getDb() {
    if (this.firestoreChecked) {
      return this.firestoreAvailable ? this.firestore : null;
    }
    this.firestoreChecked = true;
    if (process.env.USE_FIRESTORE === 'false' || getApps().length === 0) {
      return null;
    }
    try {
      this.firestore = getFirestore();
      this.firestoreAvailable = true;
      return this.firestore;
    } catch {
      this.firestoreAvailable = false;
      return null;
    }
  }

  disableFirestoreOnError(err) {
    const msg = err?.message || '';
    if (
      msg.includes('NOT_FOUND') ||
      msg.includes('PERMISSION_DENIED') ||
      msg.includes('FAILED_PRECONDITION') ||
      msg.includes('Could not load the default credentials')
    ) {
      this.firestoreAvailable = false;
    }
  }

  async saveInvite(invite) {
    this.invites.set(invite.token, invite);
    const db = this.getDb();
    if (!db) return;
    try {
      await db.collection('parking_invites').doc(invite.token).set(invite);
    } catch (err) {
      this.disableFirestoreOnError(err);
    }
  }

  async getInvite(token) {
    const cached = this.invites.get(token);
    if (cached) return cached;
    const db = this.getDb();
    if (!db) return null;
    try {
      const snap = await db.collection('parking_invites').doc(token).get();
      if (!snap.exists) return null;
      const data = snap.data();
      this.invites.set(token, data);
      return data;
    } catch (err) {
      this.disableFirestoreOnError(err);
      return null;
    }
  }

  async listInvites() {
    const db = this.getDb();
    if (db) {
      try {
        const snap = await db
          .collection('parking_invites')
          .orderBy('createdAt', 'desc')
          .limit(100)
          .get();
        const items = snap.docs.map((d) => d.data());
        for (const item of items) {
          this.invites.set(item.token, item);
        }
        return items;
      } catch (err) {
        this.disableFirestoreOnError(err);
      }
    }
    return Array.from(this.invites.values()).sort((a, b) =>
      String(b.createdAt).localeCompare(String(a.createdAt))
    );
  }

  async saveReservation(res) {
    this.reservations.set(res.id, res);
    const db = this.getDb();
    if (!db) return;
    try {
      await db.collection('parking_reservations').doc(res.id).set(res);
    } catch (err) {
      this.disableFirestoreOnError(err);
    }
  }

  async deleteReservation(id) {
    this.reservations.delete(id);
    const db = this.getDb();
    if (!db) return;
    try {
      await db.collection('parking_reservations').doc(id).delete();
    } catch (err) {
      this.disableFirestoreOnError(err);
    }
  }

  async listReservations() {
    const db = this.getDb();
    if (db) {
      try {
        const snap = await db.collection('parking_reservations').limit(200).get();
        const items = snap.docs.map((d) => d.data());
        for (const item of items) {
          this.reservations.set(item.id, item);
        }
        return items;
      } catch (err) {
        this.disableFirestoreOnError(err);
      }
    }
    return Array.from(this.reservations.values());
  }
}

module.exports = new HybridStore();
