import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Heart,
  Image as ImageIcon,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  deleteGalleryImage,
  generateImage,
  listGalleryImages,
  listImageProviders,
  toggleGalleryFavorite,
  type ImageAspectRatio,
  type ImageProviderId,
} from '@/services/imageService';
import type { GeneratedImagePayload } from '@/types/chat';
import {
  compressImageFile,
  copyImageDataUrlToClipboard,
  extractImageFilesFromDataTransfer,
  type PastedScreenshot,
} from '@/utils/clipboardImage';

function downloadImage(image: GeneratedImagePayload) {
  const ext = image.mimeType.includes('png') ? 'png' : image.mimeType.includes('webp') ? 'webp' : 'jpg';
  const slug =
    image.prompt
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 42) || 'rockai-image';
  const a = document.createElement('a');
  a.href = image.imageDataUrl;
  a.download = `${slug}.${ext}`;
  a.click();
}

export function GalleryPage() {
  const qc = useQueryClient();

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState<Exclude<ImageProviderId, 'auto'> | ''>('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);

  const [showGenerator, setShowGenerator] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [aspectRatio, setAspectRatio] = useState<ImageAspectRatio>('1:1');
  const [selectedProvider, setSelectedProvider] = useState<ImageProviderId>('auto');
  const [refImage, setRefImage] = useState<PastedScreenshot | null>(null);
  const [genError, setGenError] = useState('');
  const refInputRef = useRef<HTMLInputElement | null>(null);

  const [activeImage, setActiveImage] = useState<GeneratedImagePayload | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedImgState, setCopiedImgState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const galleryQuery = useQuery({
    queryKey: ['image-gallery', page, search, providerFilter, favoritesOnly],
    queryFn: () =>
      listGalleryImages({
        page,
        limit: 12,
        search,
        provider: providerFilter,
        favoritesOnly,
      }),
  });

  const providersQuery = useQuery({
    queryKey: ['image-providers'],
    queryFn: listImageProviders,
    staleTime: 60_000,
  });

  const generateMutation = useMutation({
    mutationFn: () =>
      generateImage({
        prompt: prompt.trim(),
        aspectRatio,
        provider: selectedProvider,
        ...(refImage ? { imageDataUrl: refImage.dataUrl } : {}),
      }),
    onSuccess: (created) => {
      setGenError('');
      setPrompt('');
      setRefImage(null);
      setShowGenerator(false);
      setPage(1);
      setActiveImage(created);
      void qc.invalidateQueries({ queryKey: ['image-gallery'] });
    },
    onError: (err: unknown) => {
      const axErr = err as { response?: { data?: { error?: { message?: string } } }; message?: string };
      setGenError(axErr.response?.data?.error?.message || axErr.message || 'Image generation failed.');
    },
  });

  const favoriteMutation = useMutation({
    mutationFn: ({ id, isFavorite }: { id: string; isFavorite: boolean }) =>
      toggleGalleryFavorite(id, isFavorite),
    onSuccess: (updated) => {
      if (activeImage?.id === updated.id) {
        setActiveImage((prev) => (prev ? { ...prev, isFavorite: updated.isFavorite } : null));
      }
      void qc.invalidateQueries({ queryKey: ['image-gallery'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteGalleryImage(id),
    onSuccess: (_res, id) => {
      if (activeImage?.id === id) setActiveImage(null);
      void qc.invalidateQueries({ queryKey: ['image-gallery'] });
    },
  });

  function handleGenerateSubmit(e: FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || generateMutation.isPending) return;
    if (selectedProvider === 'nvidia_kontext' && !refImage) {
      setGenError('FLUX.1 Kontext Dev edits a reference image. Attach or paste a photo below first, or switch to NVIDIA Stable Diffusion 3.5 Large.');
      return;
    }
    setGenError('');
    generateMutation.mutate();
  }

  async function handleAttachRefFile(file: File | undefined) {
    if (!file || !file.type.startsWith('image/')) return;
    try {
      const shot = await compressImageFile(file);
      setRefImage(shot);
      setGenError('');
    } catch {
      setGenError('Could not read reference image. Try PNG, JPG, or WEBP.');
    }
  }

  function handleCopyPrompt(img: GeneratedImagePayload) {
    void navigator.clipboard?.writeText(img.prompt);
    setCopiedId(img.id ?? img.prompt);
    setTimeout(() => setCopiedId(null), 1500);
  }

  async function handleCopyImage(img: GeneratedImagePayload) {
    try {
      const ok = await copyImageDataUrlToClipboard(img.imageDataUrl);
      setCopiedImgState(ok ? 'copied' : 'failed');
    } catch {
      setCopiedImgState('failed');
    }
    setTimeout(() => setCopiedImgState('idle'), 1800);
  }

  const images = galleryQuery.data?.data ?? [];
  const pagination = galleryQuery.data?.pagination ?? { page: 1, limit: 12, total: 0, totalPages: 1 };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-zinc-900">Image Gallery</h1>
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
              {pagination.total} saved
            </span>
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Every AI image generated in RockAI chat or below is automatically saved to your workspace.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowGenerator((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-full omni-accent-btn px-4 py-2 text-xs font-semibold text-white transition"
        >
          {showGenerator ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          {showGenerator ? 'Close Studio' : 'Generate New Image'}
        </button>
      </div>

      {/* Inline Studio Generator */}
      {showGenerator && (
        <form
          onSubmit={handleGenerateSubmit}
          onPaste={(e) => {
            const imgs = extractImageFilesFromDataTransfer(e.clipboardData.items);
            if (imgs.length > 0) {
              e.preventDefault();
              void handleAttachRefFile(imgs[0]);
            }
          }}
          className="omni-card rounded-2xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900">
              <Sparkles className="h-4 w-4 text-amber-600" /> RockAI Image Studio
            </div>
            <button
              type="button"
              onClick={() => refInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#eceae6] bg-[#fafaf9] px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-stone-100"
            >
              <Upload className="h-3.5 w-3.5" /> {refImage ? 'Replace Ref Photo' : 'Attach Ref Photo'}
            </button>
            <input
              ref={refInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                void handleAttachRefFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
          {refImage && (
            <div className="flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-2">
              <img src={refImage.dataUrl} alt="Reference" className="h-12 w-12 rounded-lg object-cover border border-amber-200" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-medium text-amber-900 truncate">Reference photo ready for FLUX.1 Kontext Dev editing</p>
                <p className="text-[11px] text-amber-700">Describe what to edit or change in this photo.</p>
              </div>
              <button
                type="button"
                onClick={() => setRefImage(null)}
                className="rounded-lg p-1 text-amber-700 hover:bg-amber-100"
                aria-label="Remove reference image"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {selectedProvider === 'nvidia_kontext' && !refImage && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
              FLUX.1 Kontext Dev edits an existing photo — click <strong>Attach Ref Photo</strong> or press <strong>Ctrl+V</strong> to paste one.
            </p>
          )}
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={
              selectedProvider === 'nvidia_kontext' || refImage
                ? 'Describe how to edit the reference photo (e.g. change background to a luxury sunset rooftop)…'
                : 'Describe what you want to create (e.g. minimalist warm orange glass desk at sunset, photorealistic)…'
            }
            className="w-full rounded-xl border border-[#eceae6] bg-[#fafaf9] p-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-amber-400 focus:bg-white focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as ImageAspectRatio)}
                className="rounded-lg border border-[#eceae6] bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700"
              >
                <option value="1:1">1:1 Square</option>
                <option value="16:9">16:9 Wide</option>
                <option value="9:16">9:16 Story</option>
                <option value="4:3">4:3 Photo</option>
                <option value="3:4">3:4 Portrait</option>
              </select>
              <select
                value={selectedProvider}
                onChange={(e) => setSelectedProvider(e.target.value as ImageProviderId)}
                className="rounded-lg border border-[#eceae6] bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700"
              >
                <option value="auto">Auto (Best Free/Key)</option>
                {(providersQuery.data && providersQuery.data.length > 0
                  ? providersQuery.data
                  : [{ id: 'pollinations', label: 'Pollinations (Free)', model: 'flux / turbo', available: true }]
                ).map((p) => (
                  <option key={p.id} value={p.id} disabled={!p.available}>
                    {p.label}{!p.available ? ' (no key)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              disabled={!prompt.trim() || generateMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#c96d1b] px-4 py-2 text-xs font-semibold text-white hover:bg-[#b55e14] disabled:opacity-50 transition"
            >
              {generateMutation.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Generating…
                </>
              ) : (
                <>
                  <ImageIcon className="h-3.5 w-3.5" /> Generate &amp; Save
                </>
              )}
            </button>
          </div>
          {genError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {genError}
            </div>
          )}
        </form>
      )}

      {/* Search & Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-zinc-400 absolute left-3 top-2.5" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search saved prompts…"
            className="w-full rounded-xl border border-[#eceae6] bg-white pl-9 pr-3 py-2 text-xs text-zinc-800 placeholder:text-zinc-400 focus:border-amber-400 focus:outline-none"
          />
        </div>

        <select
          value={providerFilter}
          onChange={(e) => {
            setProviderFilter(e.target.value as Exclude<ImageProviderId, 'auto'> | '');
            setPage(1);
          }}
          className="rounded-xl border border-[#eceae6] bg-white px-3 py-2 text-xs font-medium text-zinc-700"
        >
          <option value="">All Providers</option>
          <option value="wikimedia">Wikimedia (Real Photos)</option>
          <option value="nvidia_sd35">NVIDIA SD 3.5 Large</option>
          <option value="nvidia_kontext">NVIDIA FLUX Kontext</option>
          <option value="replicate">Replicate FLUX.1 Pro</option>
          <option value="zhipu">Zhipu CogView-3-Flash</option>
          <option value="aihorde">AI Horde</option>
          <option value="cloudflare">Cloudflare</option>
          <option value="openrouter">OpenRouter</option>
          <option value="pollinations">Pollinations</option>
          <option value="huggingface">Hugging Face</option>
          <option value="openai">OpenAI</option>
          <option value="gemini">Gemini</option>
        </select>

        <button
          type="button"
          onClick={() => {
            setFavoritesOnly((v) => !v);
            setPage(1);
          }}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
            favoritesOnly
              ? 'border-rose-200 bg-rose-50 text-rose-700'
              : 'border-[#eceae6] bg-white text-zinc-600 hover:bg-stone-50'
          }`}
        >
          <Heart className={`h-3.5 w-3.5 ${favoritesOnly ? 'fill-rose-500 text-rose-500' : ''}`} />
          Favorites
        </button>
      </div>

      {/* Loading / Empty / Grid */}
      {galleryQuery.isLoading ? (
        <div className="flex items-center justify-center py-20 text-zinc-500 gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-amber-600" /> Loading your gallery…
        </div>
      ) : images.length === 0 ? (
        <div className="omni-card rounded-2xl p-12 text-center space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
            <ImageIcon className="h-6 w-6" />
          </div>
          <h2 className="text-base font-semibold text-zinc-900">
            {search || providerFilter || favoritesOnly ? 'No matching images found' : 'Your gallery is empty'}
          </h2>
          <p className="text-xs text-zinc-500 max-w-sm mx-auto">
            {search || providerFilter || favoritesOnly
              ? 'Try clearing your search or filter to view all saved creations.'
              : 'Generate an image from Home, Chat, or right here — it will appear in your gallery automatically.'}
          </p>
          {!showGenerator && (
            <button
              type="button"
              onClick={() => setShowGenerator(true)}
              className="inline-flex items-center gap-1.5 rounded-full omni-accent-btn px-4 py-2 text-xs font-semibold text-white"
            >
              <Plus className="h-3.5 w-3.5" /> Create First Image
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {images.map((img) => {
            const imgId = img.id!;
            return (
              <div
                key={imgId}
                className="group omni-card rounded-2xl overflow-hidden flex flex-col hover:border-amber-300 transition"
              >
                <div
                  className="relative aspect-square bg-stone-100 overflow-hidden cursor-zoom-in"
                  onClick={() => setActiveImage(img)}
                >
                  <img
                    src={img.imageDataUrl}
                    alt={img.prompt}
                    className="h-full w-full object-cover group-hover:scale-[1.03] transition duration-300"
                    loading="lazy"
                  />
                  <div
                    className="absolute top-2 right-2 flex items-center gap-1 opacity-95 sm:opacity-0 sm:group-hover:opacity-100 transition"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => favoriteMutation.mutate({ id: imgId, isFavorite: !img.isFavorite })}
                      className="rounded-lg bg-white/90 p-1.5 shadow-sm hover:bg-white transition"
                      title={img.isFavorite ? 'Remove favorite' : 'Favorite'}
                    >
                      <Heart
                        className={`h-3.5 w-3.5 ${img.isFavorite ? 'fill-rose-500 text-rose-500' : 'text-zinc-600'}`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadImage(img)}
                      className="rounded-lg bg-white/90 p-1.5 text-zinc-700 shadow-sm hover:bg-white transition"
                      title="Download"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteMutation.mutate(imgId)}
                      className="rounded-lg bg-white/90 p-1.5 text-rose-600 shadow-sm hover:bg-rose-50 transition"
                      title="Delete"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="p-3 flex-1 flex flex-col justify-between gap-2">
                  <p className="text-xs text-zinc-800 line-clamp-2 leading-snug">{img.prompt}</p>
                  <div className="flex items-center justify-between text-[10px] text-zinc-500">
                    <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 font-medium text-amber-800">
                      {img.provider}
                    </span>
                    <span>
                      {img.aspectRatio || `${img.width}×${img.height}`}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {pagination.totalPages > 1 && (
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 disabled:opacity-40 hover:bg-stone-50"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> Prev
          </button>
          <span className="text-xs text-zinc-500">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <button
            type="button"
            disabled={page >= pagination.totalPages}
            onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 disabled:opacity-40 hover:bg-stone-50"
          >
            Next <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Lightbox Modal */}
      {activeImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
          onClick={() => setActiveImage(null)}
        >
          <div
            className="relative max-w-4xl w-full rounded-2xl bg-white p-4 sm:p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setActiveImage(null)}
              className="absolute right-3 top-3 rounded-lg p-1.5 text-zinc-500 hover:bg-stone-100 hover:text-zinc-900"
              aria-label="Close modal"
            >
              <X className="h-4 w-4" />
            </button>

            <div className="overflow-hidden rounded-xl bg-stone-100 flex items-center justify-center">
              <img
                src={activeImage.imageDataUrl}
                alt={activeImage.prompt}
                className="max-h-[65vh] w-auto object-contain"
              />
            </div>

            <div className="space-y-3">
              <p className="text-sm text-zinc-800 leading-relaxed pr-6">{activeImage.prompt}</p>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-stone-100">
                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-medium text-amber-800">
                    {activeImage.provider} • {activeImage.model}
                  </span>
                  <span>
                    {activeImage.width}×{activeImage.height}
                  </span>
                  <span>• {(activeImage.latencyMs / 1000).toFixed(1)}s</span>
                  {activeImage.createdAt && (
                    <span>• {new Date(activeImage.createdAt).toLocaleDateString()}</span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {activeImage.id && (
                    <button
                      type="button"
                      onClick={() =>
                        favoriteMutation.mutate({
                          id: activeImage.id!,
                          isFavorite: !activeImage.isFavorite,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-50"
                    >
                      <Heart
                        className={`h-3.5 w-3.5 ${
                          activeImage.isFavorite ? 'fill-rose-500 text-rose-500' : 'text-zinc-500'
                        }`}
                      />
                      {activeImage.isFavorite ? 'Favorited' : 'Favorite'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyImage(activeImage)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-50"
                  >
                    {copiedImgState === 'copied' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <ImageIcon className="h-3.5 w-3.5" />
                    )}
                    {copiedImgState === 'copied'
                      ? 'Image copied'
                      : copiedImgState === 'failed'
                        ? 'Copy failed'
                        : 'Copy image'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopyPrompt(activeImage)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-50"
                  >
                    {copiedId === (activeImage.id ?? activeImage.prompt) ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedId === (activeImage.id ?? activeImage.prompt) ? 'Copied' : 'Copy prompt'}
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadImage(activeImage)}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#c96d1b] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#b55e14]"
                  >
                    <Download className="h-3.5 w-3.5" /> Download
                  </button>
                  {activeImage.id && (
                    <button
                      type="button"
                      onClick={() => deleteMutation.mutate(activeImage.id!)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
