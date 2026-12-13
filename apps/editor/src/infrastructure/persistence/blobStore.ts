/** Bytes kept in this browser's IndexedDB, one database with one object store, keyed by the SHA-256 of the bytes. */
export const createBlobStore = (databaseName: string, storeName: string, errors: { open: string; access: string; missing: string }) => {
  const withStore = async <T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(storeName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error(errors.open));
    });
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = database.transaction(storeName, mode);
        const request = action(transaction.objectStore(storeName));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(new Error(errors.access));
      });
    } finally {
      database.close();
    }
  };
  return {
    write: (hash: string, bytes: ArrayBuffer): Promise<IDBValidKey> => withStore("readwrite", (store) => store.put(bytes, hash)),
    read: async (hash: string): Promise<ArrayBuffer> => {
      const bytes: unknown = await withStore("readonly", (store) => store.get(hash));
      if (!(bytes instanceof ArrayBuffer)) throw new Error(errors.missing);
      return bytes;
    },
  };
};

export const sha256Hex = async (bytes: ArrayBuffer): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};
