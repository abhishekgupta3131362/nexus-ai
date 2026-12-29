import { apiClient } from '@/services/apiClient';
import type { GeneratedImagePayload } from '@/types/chat';

export type ImageProviderId =
  | 'auto'
  | 'wikimedia'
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
const META_IMAGE_QUESTION_RE =
  /\b(?:how\s+(?:to|do|does|can)|explain|what\s+is|what\s+are|why\s+(?:is|does|do|can't|cannot)|difference\s+between|tutorial|docker\s+image|base\s+image|container\s+image|iso\s+image|disk\s+image|don'?t\s+(?:generate|create|make|draw)|do\s+not\s+(?:generate|create|make|draw)|stop\s+generating)\b/i;
const IMAGE_NOUN_SUBJECT_EXCLUDE_RE = /^(?:url|link|size|format|type|file|tag|compression|optimization|upload|recognition|processing|editing|generation|prompt|prompts|model|models|api|sdk|code|script|here|there|that|this|it)$/i;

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

  // Avoid hijacking "how to generate an image", "docker image", or "don't generate an image"
  if (META_IMAGE_QUESTION_RE.test(text)) {
    return null;
  }

  const cleanSubject = (val: string) =>
    val.trim().replace(/\s+(?:please|pls|bro|bhai|yaar|now|right\s+now)[.!?]*$/i, '').replace(/[.!?]+$/, '').trim();

  // 1) English explicit verb + image noun ANYWHERE after optional frustration/filler prefixes
  //    e.g. "stop stupid just generate image of mahatma gandhi", "bro give me a photo of sunset"
  const explicitEn =
    /\b(?:generate|create|make|render|design|produce|paint|draw|sketch|give\s+me|show\s+me|get\s+me|want|need)\s+(?:me\s+|us\s+)?(?:(?:an?|the|some|one|ek|new|another|ai|hd|4k|8k|realistic|real|photorealistic|high[- ]?quality)\s+)*(image|picture|photo|photograph|portrait|pic|illustration|artwork|poster|logo|avatar|icon|wallpaper)(?:\s+(of|for|showing|with|about|featuring|depicting))?\s+([^?.!]+?)(?:[.!?]*)$/i.exec(
      text,
    );
  if (explicitEn?.[3]) {
    const noun = (explicitEn[1] ?? '').toLowerCase();
    const prep = (explicitEn[2] ?? '').trim();
    const subject = cleanSubject(explicitEn[3]);
    if (subject.length >= 2 && !IMAGE_NOUN_SUBJECT_EXCLUDE_RE.test(subject)) {
      if (['poster', 'logo', 'avatar', 'icon', 'wallpaper', 'portrait'].includes(noun)) {
        return `${noun}${prep ? ` ${prep}` : ''} ${subject}`.trim();
      }
      return subject;
    }
  }

  // 2) Noun-first English phrasing: "image of mahatma gandhi", "portrait of apj abdul kalam", "logo for RockAI"
  const nounFirstEn =
    /^(?:please\s+|bro\s+|just\s+|an?\s+|ek\s+)?(image|picture|photo|photograph|portrait|pic|illustration|artwork|poster|logo|avatar|icon|wallpaper)\s+(of|for)\s+(.+)$/i.exec(
      text,
    );
  if (nounFirstEn?.[3]) {
    const noun = (nounFirstEn[1] ?? '').toLowerCase();
    const prep = (nounFirstEn[2] ?? '').toLowerCase();
    const subject = cleanSubject(nounFirstEn[3]);
    if (subject.length >= 2 && !IMAGE_NOUN_SUBJECT_EXCLUDE_RE.test(subject)) {
      if (['poster', 'logo', 'avatar', 'icon', 'wallpaper', 'portrait'].includes(noun)) {
        return `${noun} ${prep} ${subject}`.trim();
      }
      return subject;
    }
  }

  // 3) English short verb phrasing: "draw a cyberpunk cat", "paint sunset mountains"
  const shortVerbEn = /\b(?:draw|paint|sketch)\s+(?:me\s+)?(.+)$/i.exec(text);
  if (shortVerbEn?.[1] && !NON_IMAGE_DRAW_WORDS.test(shortVerbEn[1])) {
    const subject = cleanSubject(shortVerbEn[1]);
    if (subject.length >= 3) return subject;
  }

  // 4) Hinglish prefix subject: "ek cute billi ki photo banao", "mahatma gandhi ki photo chahiye"
  const hinglishPrefix =
    /^(.+?)\s+(?:ki|ka|ke)\s+(?:ek\s+)?(?:ai\s+|hd\s+|realistic\s+)?(?:image|photo|pic|picture|portrait|tasveer|tasvir|chitra|wallpaper|logo|poster)\s+(?:banao|bana\s+do|banade|bana\s+de|bna\s+do|generate\s+karo|create\s+karo|dikhao|chahiye|de\s+do|dedo|nikalo|la\s+do)\b/i.exec(
      text,
    );
  if (hinglishPrefix?.[1] && hinglishPrefix[1].trim().length >= 2) {
    return cleanSubject(hinglishPrefix[1]);
  }

  // 5) Hinglish command-first: "image banao of astronaut on mars", "photo de do mahatma gandhi ki"
  const hinglishStart =
    /^(?:ek\s+)?(?:image|photo|pic|picture|portrait|tasveer|tasvir|chitra|wallpaper|logo|poster)\s+(?:banao|bana\s+do|banade|bana\s+de|bna\s+do|generate\s+karo|create\s+karo|chahiye|de\s+do|dedo|dikhao)(?:\s+(?:of|for|about|ki|ka|jisme))?\s+(.+)$/i.exec(
      text,
    );
  if (hinglishStart?.[1] && hinglishStart[1].trim().length >= 2) {
    return cleanSubject(hinglishStart[1]);
  }

  return null;
}
