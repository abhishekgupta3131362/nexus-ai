import { apiClient } from '@/services/apiClient';
import type { GeneratedImagePayload } from '@/types/chat';

export type ImageProviderId = 'auto' | 'openai' | 'gemini' | 'huggingface' | 'pollinations';
export type ImageAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4';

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
}): Promise<GeneratedImagePayload> {
  const { data } = await apiClient.post<GeneratedImagePayload>(
    '/images/generate',
    {
      prompt: input.prompt,
      aspectRatio: input.aspectRatio ?? '1:1',
      provider: input.provider ?? 'auto',
      ...(input.model ? { model: input.model } : {}),
    },
    { timeout: 68_000 },
  );
  return data;
}

const NON_IMAGE_DRAW_WORDS = /\b(conclusions?|attention|parallels?|comparison|comparisons|distinction|line|interest|salary|money|breath)\b/i;

/**
 * Detects natural-language English & Hinglish image generation requests directly inside chat.
 * Returns the cleaned visual prompt string, or null for regular chat questions.
 */
export function detectImagePrompt(rawText: string): string | null {
  const text = rawText.trim();
  if (!text) return null;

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
