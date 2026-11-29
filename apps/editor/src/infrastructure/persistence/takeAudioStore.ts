// Scratch audio of camera takes, keyed by the SHA-256 of its bytes. Same shape as geometryStore.
const databaseName = "sceneforge-take-audio";
const storeName = "audio";

const withAudioStore = async <T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Couldn't open the take audio store in this browser."));
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = action(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(new Error("Couldn't read or save take audio in this browser."));
    });
  } finally {
    database.close();
  }
};

export const takeAudioSha256 = async (bytes: ArrayBuffer): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

export const writeTakeAudio = (hash: string, bytes: ArrayBuffer): Promise<IDBValidKey> =>
  withAudioStore("readwrite", (store) => store.put(bytes, hash));

export const readTakeAudio = async (hash: string): Promise<ArrayBuffer> => {
  const bytes: unknown = await withAudioStore("readonly", (store) => store.get(hash));
  if (!(bytes instanceof ArrayBuffer)) throw new Error("This browser doesn't have the audio for this take.");
  return bytes;
};
