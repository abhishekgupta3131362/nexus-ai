import { apiClient } from '@/services/apiClient';
import type { GeneratedImagePayload } from '@/types/chat';

export type ImageProviderId =
  | 'auto'
  | 'nvidia_sd35'
  | 'nvidia_kontext'
  | 'replicate'
  | 'zhipu'
  | 'aihorde'
  | 'cloudflare'
  | 'openrouter'
  | 'openai'
  | 'gemini'
  | 'huggingface'
  | 'pollinations';
export type ImageAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4';

const ASPECT_DIMS: Record<ImageAspectRatio, [number, number]> = {
  '1:1': [1024, 1024],
  '16:9': [1024, 576],
  '9:16': [576, 1024],
  '4:3': [1024, 768],
  '3:4': [768, 1024],
};

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image data'));
    reader.readAsDataURL(blob);
  });
}

async function tryBrowserDirectPollinations(
  prompt: string,
  aspectRatio: ImageAspectRatio,
): Promise<GeneratedImagePayload> {
  const [width, height] = ASPECT_DIMS[aspectRatio] ?? [1024, 1024];
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.trim())}?width=${width}&height=${height}&nologo=true`;
  const started = performance.now();
  const resp = await fetch(url, {
    method: 'GET',
    mode: 'cors',
    signal: AbortSignal.timeout(22_000),
  });
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (!resp.ok || !ct.startsWith('image/')) {
    throw new Error(
      resp.status === 402
        ? 'Pollinations free rate limit reached (~1 image / 45s).'
        : `Pollinations returned HTTP ${resp.status}`,
    );
  }
  const blob = await resp.blob();
  const mimeType: 'image/png' | 'image/jpeg' | 'image/webp' = ct.includes('png')
    ? 'image/png'
    : ct.includes('webp')
      ? 'image/webp'
      : 'image/jpeg';
  const rawDataUrl = await blobToDataUrl(blob);
  const imageDataUrl = rawDataUrl.replace(/^data:[^;]+;base64,/, `data:${mimeType};base64,`);
  const latencyMs = Math.round(performance.now() - started);

  // Persist into Neon PostgreSQL Gallery so browser-generated images stay saved too
  try {
    const { data: saved } = await apiClient.post<GeneratedImagePayload>('/images/save', {
      prompt,
      aspectRatio,
      provider: 'pollinations',
      model: 'image.pollinations.ai (direct)',
      mimeType,
      width,
      height,
      latencyMs,
      imageDataUrl,
    });
    return saved;
  } catch {
    return {
      imageDataUrl,
      mimeType,
      provider: 'pollinations',
      model: 'image.pollinations.ai (direct)',
      prompt,
      aspectRatio,
      width,
      height,
      latencyMs,
    };
  }
}

export interface ImageProviderOption {
  id: Exclude<ImageProviderId, 'auto'>;
  label: string;
  model: string;
  available: boolean;
  note?: string;
}

export async function listImageProviders(): Promise<ImageProviderOption[]> {
  const { data } = await apiClient.get<{ data: ImageProviderOption[] }>('/images/providers');
  return data.data;
}

export interface GalleryPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface GalleryListResponse {
  data: GeneratedImagePayload[];
  pagination: GalleryPagination;
}

export async function listGalleryImages(params?: {
  page?: number;
  limit?: number;
  search?: string;
  provider?: Exclude<ImageProviderId, 'auto'> | '';
  favoritesOnly?: boolean;
}): Promise<GalleryListResponse> {
  const { data } = await apiClient.get<GalleryListResponse>('/images', {
    params: {
      page: params?.page ?? 1,
      limit: params?.limit ?? 12,
      ...(params?.search?.trim() ? { search: params.search.trim() } : {}),
      ...(params?.provider ? { provider: params.provider } : {}),
      ...(params?.favoritesOnly ? { favoritesOnly: 'true' } : {}),
    },
  });
  return data;
}

export async function toggleGalleryFavorite(id: string, isFavorite: boolean): Promise<GeneratedImagePayload> {
  const { data } = await apiClient.patch<GeneratedImagePayload>(`/images/${id}/favorite`, { isFavorite });
  return data;
}

export async function deleteGalleryImage(id: string): Promise<void> {
  await apiClient.delete(`/images/${id}`);
}

export async function generateImage(input: {
  prompt: string;
  aspectRatio?: ImageAspectRatio;
  provider?: ImageProviderId;
  model?: string;
  imageDataUrl?: string;
}): Promise<GeneratedImagePayload> {
  const aspectRatio = input.aspectRatio ?? '1:1';
  const provider = input.provider ?? 'auto';
  try {
    const { data } = await apiClient.post<GeneratedImagePayload>(
      '/images/generate',
      {
        prompt: input.prompt,
        aspectRatio,
        provider,
        ...(input.model ? { model: input.model } : {}),
        ...(input.imageDataUrl ? { imageDataUrl: input.imageDataUrl } : {}),
      },
      { timeout: 95_000 },
    );
    return data;
  } catch (err) {
    // Render's shared cloud IP frequently hits Pollinations' per-IP 45s limit.
    // Retry once directly from the user's browser IP and persist into Gallery.
    if (provider === 'auto' || provider === 'pollinations') {
      try {
        return await tryBrowserDirectPollinations(input.prompt, aspectRatio);
      } catch {
        throw err;
      }
    }
    throw err;
  }
}

const NON_IMAGE_DRAW_WORDS = /\b(conclusions?|attention|parallels?|comparison|comparisons|distinction|line|interest|salary|money|breath|flowchart|flow\s+chart|diagram|sequence\s+diagram|er\s+diagram|architecture\s+diagram|mindmap|mind\s+map|class\s+diagram|state\s+diagram|chart|graph)\b/i;

/**
 * Detects natural-language English & Hinglish image generation requests directly inside chat.
 * Returns the cleaned visual prompt string, or null for regular chat questions.
 */
export function detectImagePrompt(rawText: string): string | null {
  const text = rawText.trim();
  if (!text) return null;

  // Never hijack flowchart / Mermaid diagram requests into raster image generation
  if (/\b(mermaid|flowchart|flow\s+chart|sequence\s+diagram|er\s+diagram|state\s+diagram|class\s+diagram|architecture\s+diagram|mindmap|mind\s+map|gantt|xy\s*chart)\b/i.test(text)) {
    return null;
  }

  // Slash command: /image ... or /img ...
  const slashMatch = /^\/(?:image|img)\s+(.+)$/i.exec(text);
  if (slashMatch?.[1]) {
    return slashMatch[1].trim();
  }

  // English explicit noun phrasing: "generate an image of ...", "create a logo for ..."
  const explicitEn =
    /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:generate|create|make|render|design|produce|paint|draw|sketch)\s+(?:me\s+)?(?:an?\s+)?(?:(ai|hd|4k|realistic)\s+)?(image|picture|photo|pic|illustration|artwork|poster|logo|avatar|icon|wallpaper)(?:\s+(of|for|showing|with|about|featuring|depicting))?\s+(.+)$/i.exec(
      text,
    );
  if (explicitEn?.[4] && explicitEn[4].trim().length >= 3) {
    const noun = (explicitEn[2] ?? '').toLowerCase();
    const prep = (explicitEn[3] ?? '').trim();
    const subject = explicitEn[4].trim();
    if (['poster', 'logo', 'avatar', 'icon', 'wallpaper'].includes(noun)) {
      return `${noun}${prep ? ` ${prep}` : ''} ${subject}`.trim();
    }
    return subject;
  }

  // English short verb phrasing: "draw a cyberpunk cat", "paint sunset mountains"
  const shortVerbEn = /^(?:please\s+|can\s+you\s+)?(?:draw|paint|sketch)\s+(?:me\s+)?(.+)$/i.exec(text);
  if (shortVerbEn?.[1] && !NON_IMAGE_DRAW_WORDS.test(shortVerbEn[1]) && shortVerbEn[1].trim().length >= 3) {
    return shortVerbEn[1].trim();
  }

  // Hinglish prefix subject: "ek cute billi ki photo banao", "futuristic car ki image bana do"
  const hinglishPrefix =
    /^(.+?)\s+(?:ki|ka|ke)\s+(?:ek\s+)?(?:ai\s+|hd\s+|realistic\s+)?(?:image|photo|pic|picture|tasveer|tasvir|chitra|wallpaper|logo|poster)\s+(?:banao|bana\s+do|banade|bana\s+de|bna\s+do|generate\s+karo|create\s+karo|dikhao)\b/i.exec(
      text,
    );
  if (hinglishPrefix?.[1] && hinglishPrefix[1].trim().length >= 2) {
    return hinglishPrefix[1].trim();
  }

  // Hinglish command-first: "image banao of astronaut on mars", "photo bana do ek mountain sunset"
  const hinglishStart =
    /^(?:ek\s+)?(?:image|photo|pic|picture|tasveer|tasvir|chitra|wallpaper|logo|poster)\s+(?:banao|bana\s+do|banade|bana\s+de|bna\s+do|generate\s+karo|create\s+karo)(?:\s+(?:of|for|about|ki|ka|jisme))?\s+(.+)$/i.exec(
      text,
    );
  if (hinglishStart?.[1] && hinglishStart[1].trim().length >= 2) {
    return hinglishStart[1].trim();
  }

  return null;
}
