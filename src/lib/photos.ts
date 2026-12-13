import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Platform } from 'react-native';
import { cutOut, cutOutAvailable, detectPlates, plateRedactorAvailable, redact, type PlateBox } from '../../modules/plate-redactor';
import { isWholeImage, sourceRect, type Box, type Rotation } from './crop';
import { isStoredName, nameFromPath, newPhotoName, PHOTO_DIR } from './photoRefs';

/**
 * Every photo goes through here before it's kept.
 *
 * On iPhone builds the PlateRedactor native module finds UK plates on the phone
 * and pixelates them, then writes a JPEG with no metadata. Elsewhere (web
 * preview, Expo Go) the photo is just re-encoded, which drops GPS and EXIF.
 * expo-image-picker can hand back the original file with GPS, so never keep
 * a picker URI directly.
 *
 * Both write to temp or cache folders that iOS clears, so the finished file is
 * copied into the documents folder and only its name is stored (photoRefs.ts).
 */
const MAX_EDGE = 2048;
/** The web preview keeps photos inside its saved state, so smaller. */
const WEB_MAX_EDGE = 1024;
const native = Platform.OS !== 'web';

export { cutOutAvailable, plateRedactorAvailable };

export async function findPlates(uri: string): Promise<{ width: number; height: number; boxes: PlateBox[] } | null> {
  try {
    return await detectPlates(uri);
  } catch {
    // No sizes on failure: callers fall back to the picker's own width and height.
    return null;
  }
}

/** Blur the given boxes, save without metadata, and keep it. Returns what to store. */
export async function finishPhoto(uri: string, boxes: PlateBox[], width?: number, height?: number): Promise<string> {
  // Web preview: a picked file is a blob: URL that dies on reload (REVIEW-7 bug 5). Keep a small
  // JPEG data URI instead, so the photo is still there after a reload (and fits in browser storage).
  if (!native) return reencode(uri, width, height, WEB_MAX_EDGE, true);
  const redacted = await redact(uri, boxes, 'pixelate', MAX_EDGE);
  const done = redacted ? redacted.uri : await reencode(uri, width, height);
  return keep(done);
}

/**
 * Take the background off a stored photo: the car alone on transparent PNG, kept as a new photo. The
 * original is left as it is. Plates are blurred in the cut-out: the stored photo already has them blurred, and any still
 * readable are covered before the cut. Null when this phone can't do it or finds no car.
 */
export async function cutOutPhoto(ref: string): Promise<string | null> {
  if (!native) return null;
  try {
    // Plates are blurred before the car is lifted out: any the detector still finds in the stored
    // photo is covered first, so the cut-out can never show a readable one.
    let src = photoUri(ref);
    const found = await findPlates(src);
    if (found?.boxes.length) {
      const covered = await redact(src, found.boxes, 'pixelate', MAX_EDGE);
      if (covered) src = covered.uri;
    }
    const out = await cutOut(src, 1024);
    if (src !== photoUri(ref)) discardTemp(src);
    return out ? keep(out.uri, 'png') : null;
  } catch {
    return null;
  }
}

/**
 * Crop and turn a photo (box drawn on the rotated view, which is viewW x viewH;
 * see crop.ts). Writes a temporary JPEG: it still has to go through
 * finishPhoto before it's kept. The real pixel size is read from the decoded
 * image, so the view's units only need the right shape.
 */
export async function cropPhoto(
  uri: string,
  box: Box,
  rot: Rotation,
  viewW: number,
  viewH: number,
): Promise<{ uri: string; width: number; height: number }> {
  const src = await ImageManipulator.manipulate(uri).renderAsync();
  const ctx = ImageManipulator.manipulate(src);
  if (!isWholeImage(box, viewW, viewH)) ctx.crop(sourceRect(box, rot, viewW, viewH, src.width, src.height));
  if (rot) ctx.rotate(rot);
  const image = await ctx.renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.95 });
  return { uri: saved.uri, width: saved.width, height: saved.height };
}

/** Delete a temporary file we made along the way (never a stored photo). Best effort. */
export function discardTemp(uri: string | undefined): void {
  if (!native || !uri || !uri.startsWith('file://') || nameFromPath(uri)) return;
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // iOS clears temp and cache folders anyway.
  }
}

function photoDir(): Directory {
  const dir = new Directory(Paths.document, PHOTO_DIR);
  if (!dir.exists) dir.create({ idempotent: true, intermediates: true });
  return dir;
}

/** Copy a finished photo into documents/photos and return its file name. Web keeps the URI. */
export function keep(uri: string, ext: 'jpg' | 'png' = 'jpg'): string {
  if (!native) return uri;
  const name = newPhotoName(undefined, undefined, ext);
  const source = new File(uri);
  const target = new File(photoDir(), name);
  source.copySync(target);
  try {
    source.delete();
  } catch {
    // The temp copy goes when iOS clears tmp anyway.
  }
  return name;
}

/** Delete stored photos (file names in our photos folder). Best effort; anything else is left alone. */
export function deletePhotos(refs: string[]): void {
  if (!native) return;
  for (const ref of refs) {
    if (!isStoredName(ref)) continue;
    try {
      const f = new File(Paths.document, PHOTO_DIR, ref);
      if (f.exists) f.delete();
    } catch {
      // A file we can't delete just stays; it isn't shown anywhere.
    }
  }
}

/** The URI to show for a stored photo. */
export function photoUri(ref: string): string {
  if (!native || !isStoredName(ref)) return ref;
  return new File(Paths.document, PHOTO_DIR, ref).uri;
}

/**
 * Older saves kept full file paths, some in temp folders. Best effort: a path
 * into our photos folder becomes its name; a temp file that still exists is
 * rescued into the photos folder. Anything else is left as it was.
 */
export function migratePhotoRef(ref: string): string {
  if (!native) return ref;
  const name = nameFromPath(ref);
  if (name) return name;
  if (!ref.startsWith('file://')) return ref;
  try {
    const source = new File(ref);
    if (!source.exists) return ref;
    const saved = newPhotoName();
    source.copySync(new File(photoDir(), saved));
    return saved;
  } catch {
    return ref;
  }
}

async function reencode(uri: string, width?: number, height?: number, maxEdge = MAX_EDGE, asDataUri = false): Promise<string> {
  const ctx = ImageManipulator.manipulate(uri);
  if (width && height && Math.max(width, height) > maxEdge) {
    if (width >= height) ctx.resize({ width: maxEdge });
    else ctx.resize({ height: maxEdge });
  } else if (asDataUri && !(width && height)) {
    // Size unknown: cap the width so a phone-camera photo doesn't fill browser storage.
    ctx.resize({ width: maxEdge });
  }
  const image = await ctx.renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: asDataUri ? 0.7 : 0.85, base64: asDataUri });
  if (asDataUri && saved.base64) return saved.base64.startsWith('data:') ? saved.base64 : `data:image/jpeg;base64,${saved.base64}`;
  return saved.uri;
}
