export const ALLOWED_EXTENSIONS = [
  'pdf',
  'docx',
  'txt',
  'csv',
  'md',
  'json',
  'png',
  'jpg',
  'jpeg',
  'webp',
] as const;
export const MAX_CLIENT_UPLOAD_MB = 25;

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function validateClientFile(file: File): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!ALLOWED_EXTENSIONS.includes(ext as (typeof ALLOWED_EXTENSIONS)[number])) {
    return `Unsupported file type ".${ext}". Allowed: PDF, DOCX, TXT, CSV, MD, JSON, PNG, JPG, WEBP.`;
  }
  if (file.size === 0) {
    return 'File is empty.';
  }
  if (file.size > MAX_CLIENT_UPLOAD_MB * 1024 * 1024) {
    return `File exceeds ${MAX_CLIENT_UPLOAD_MB} MB limit.`;
  }
  return null;
}
