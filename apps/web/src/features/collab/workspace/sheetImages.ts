/**
 * Pictures inserted into a group spreadsheet travel inside the shared change
 * list as text (base64), and the collab service refuses any single change
 * over 256 KB (it closes the connection, so the change would never save). A
 * picture is therefore made smaller before the grid reads it: at most 1000 px
 * on its longer side, as JPEG, and smaller again until it fits.
 */

/** Largest picture kept as text (base64 grows a file by a third). */
export const MAX_IMAGE_CHARS = 140_000;

const dataUrlChars = (blob: Blob) =>
  new Promise<number>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).length);
    r.onerror = () => resolve(Number.POSITIVE_INFINITY);
    r.readAsDataURL(blob);
  });

/** The picture itself when already small, else a smaller JPEG; null if it cannot be made small enough. */
export async function shrinkImage(file: File): Promise<File | null> {
  if ((await dataUrlChars(file)) <= MAX_IMAGE_CHARS) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    for (const [side, quality] of [
      [1000, 0.82],
      [800, 0.75],
      [600, 0.7],
      [400, 0.65],
    ] as const) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff'; // JPEG has no transparency
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
      if (blob && (await dataUrlChars(blob)) <= MAX_IMAGE_CHARS) {
        return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
      }
    }
    return null;
  } finally {
    bitmap.close();
  }
}
