/** Where a lab file (a clip, its proxy, its master) is read from. The demo keeps its own copies. */
let placeOf = (uri: string): string => uri;
export const labFile = (uri: string): string => placeOf(uri);
export const serveLabFilesFrom = (place: (uri: string) => string): void => { placeOf = place; };
