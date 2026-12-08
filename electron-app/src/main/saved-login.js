/**
 * saved-login.js — The owner's Shop ID and password, kept on this PC so buying a plan after
 * signing out needs no typing, and the login can be shown again after a payment.
 *
 * The password is encrypted with the operating system's own protection (Windows DPAPI, macOS
 * Keychain) through Electron safeStorage. Without that protection nothing is saved. Signing out
 * keeps it; "Use a different account" or "Forget" removes it.
 */

const KEY = 'savedLogin';

function createSavedLogin(store, safeStorage) {
  const available = () => {
    try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
  };
  return {
    save({ shopId, shopName, password }) {
      if (typeof shopId !== 'string' || !shopId || typeof password !== 'string' || !password || !available()) return false;
      try {
        const encrypted = safeStorage.encryptString(password).toString('base64');
        store.set(KEY, { shopId, shopName: typeof shopName === 'string' ? shopName : '', password: encrypted, savedAt: Date.now() });
        return true;
      } catch {
        return false;
      }
    },
    /** The Shop ID and shop name only, safe to show anywhere. */
    peek() {
      const saved = store.get(KEY);
      return saved?.shopId ? { shopId: saved.shopId, shopName: saved.shopName || '' } : null;
    },
    /** Shop ID, shop name and password, or null when there is none or it cannot be decrypted here. */
    read() {
      const saved = store.get(KEY);
      if (!saved?.shopId || !saved.password || !available()) return null;
      try {
        return { shopId: saved.shopId, shopName: saved.shopName || '', password: safeStorage.decryptString(Buffer.from(saved.password, 'base64')) };
      } catch {
        return null;
      }
    },
    forget() { store.delete(KEY); },
  };
}

module.exports = { createSavedLogin };
