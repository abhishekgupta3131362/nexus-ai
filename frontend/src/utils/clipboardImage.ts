export interface PastedScreenshot {
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataUrl: string;
  sizeBytes: number;
}

export function extractImageFilesFromDataTransfer(
  items: DataTransferItemList | undefined | null,
  fileList?: FileList | null,
): File[] {
  const files: File[] = [];
  if (items) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  if (files.length === 0 && fileList) {
    for (let i = 0; i < fileList.length; i += 1) {
      const file = fileList[i];
      if (file && file.type.startsWith('image/')) {
        files.push(file);
      }
    }
  }
  return files;
}

/**
 * Compresses large pasted PNG screenshots on a browser canvas (max 1600px) so
 * uploads & Vision AI replies stay super fast (~120–280 KB typical).
 */
export async function compressImageFile(
  file: File,
  maxDimension = 1600,
  quality = 0.84,
): Promise<PastedScreenshot> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read pasted image.'));
      el.src = objectUrl;
    });

    const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');

    // Fill white background so transparent PNG screenshots convert cleanly to JPEG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const mimeType = 'image/jpeg' as const;
    const dataUrl = canvas.toDataURL(mimeType, quality);
    const approxBytes = Math.round((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75);
    const baseName = file.name && file.name !== 'image.png'
      ? file.name
      : `screenshot-${new Date().toISOString().slice(11, 19).replace(/:/g, '-')}.jpg`;

    return {
      name: baseName,
      mimeType,
      dataUrl,
      sizeBytes: approxBytes,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Copies any image data URL as a real PNG onto the OS clipboard via ClipboardItem
 * so it can be pasted straight into Docs, WhatsApp, Slides, or chat.
 */
export async function copyImageDataUrlToClipboard(dataUrl: string): Promise<boolean> {
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
    return false;
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to load image for copy'));
    el.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || 512;
  canvas.height = img.naturalHeight || 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.drawImage(img, 0, 0);
  const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!pngBlob) return false;
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
  return true;
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
