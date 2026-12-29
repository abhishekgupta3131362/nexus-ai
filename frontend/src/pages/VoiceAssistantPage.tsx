import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  FileDown,
  FileText,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { listChatProviders, streamChatMessage } from '@/services/chatService';
import { listDocuments } from '@/services/documentService';
import type { MessageCitationItem } from '@/types/chat';
import { exportMarkdownWithJsPdf } from '@/utils/pdfExport';
import {
  classifyGroundingBadge,
  extractCompletedSentences,
  getSpeechRecognitionCtor,
  stripForSpeech,
  VOICE_LANGUAGES,
  type SpeechRecognitionLike,
  type VoiceLangCode,
} from '@/utils/voiceSpeech';

type VoicePhase = 'idle' | 'listening' | 'thinking' | 'speaking';

interface VoiceTurn {
  id: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  citations?: MessageCitationItem[];
  evidenceStatus?: string | null;
  provider?: string;
  model?: string;
  firstTokenMs?: number;
}

export function VoiceAssistantPage() {
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const ttsBufferRef = useRef('');
  const speechQueueRef = useRef<string[]>([]);
  const speakingActiveRef = useRef(false);
  const streamFinishedRef = useRef(true);
  const phaseRef = useRef<VoicePhase>('idle');
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const initializedStrictRef = useRef(false);

  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [manualInput, setManualInput] = useState('');
  const [turns, setTurns] = useState<VoiceTurn[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [volumeLevel, setVolumeLevel] = useState(0);

  const [lang, setLang] = useState<VoiceLangCode>('en-IN');
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedVoiceUri, setSelectedVoiceUri] = useState('');
  const [rate, setRate] = useState(1.0);
  const [muted, setMuted] = useState(false);
  const [autoListen, setAutoListen] = useState(true);
  const [strictDocsOnly, setStrictDocsOnly] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState<'auto' | 'gemini' | 'groq' | 'grok' | 'openrouter' | 'openai'>('auto');

  const mutedRef = useRef(muted);
  const autoListenRef = useRef(autoListen);
  const langRef = useRef(lang);
  const rateRef = useRef(rate);
  const selectedVoiceUriRef = useRef(selectedVoiceUri);
  const strictDocsOnlyRef = useRef(strictDocsOnly);
  const providerRef = useRef(selectedProvider);
  const convIdRef = useRef(activeConvId);

  mutedRef.current = muted;
  autoListenRef.current = autoListen;
  langRef.current = lang;
  rateRef.current = rate;
  selectedVoiceUriRef.current = selectedVoiceUri;
  strictDocsOnlyRef.current = strictDocsOnly;
  providerRef.current = selectedProvider;
  convIdRef.current = activeConvId;
  phaseRef.current = phase;

  const speechSupported = Boolean(getSpeechRecognitionCtor());

  const docsQuery = useQuery({
    queryKey: ['documents-summary'],
    queryFn: () => listDocuments({ page: 1, limit: 1 }),
  });
  const providersQuery = useQuery({
    queryKey: ['chat-providers'],
    queryFn: listChatProviders,
    staleTime: 60_000,
  });

  const hasUploadedDocs = (docsQuery.data?.pagination?.total ?? 0) > 0;

  // Automatically default to Strict Docs Only once we detect uploaded org documents
  useEffect(() => {
    if (!initializedStrictRef.current && docsQuery.isSuccess) {
      initializedStrictRef.current = true;
      if (hasUploadedDocs) setStrictDocsOnly(true);
    }
  }, [docsQuery.isSuccess, hasUploadedDocs]);

  // Load installed browser TTS voices
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const loadVoices = () => {
      const list = window.speechSynthesis.getVoices();
      setVoices(list);
      if (list.length > 0 && !selectedVoiceUriRef.current) {
        const preferred =
          list.find((v) => v.lang.toLowerCase().startsWith(langRef.current.toLowerCase().slice(0, 2))) ??
          list.find((v) => v.lang.toLowerCase().startsWith('en')) ??
          list[0];
        if (preferred) setSelectedVoiceUri(preferred.voiceURI);
      }
    };
    loadVoices();
    window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, interimTranscript]);

  const stopAudioMeter = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    setVolumeLevel(0);
  }, []);

  const stopSpeaking = useCallback(() => {
    speechQueueRef.current = [];
    ttsBufferRef.current = '';
    speakingActiveRef.current = false;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  const stopListening = useCallback(() => {
    try {
      recognitionRef.current?.abort();
    } catch {
      // Ignore abort on stopped instance
    }
    recognitionRef.current = null;
    stopAudioMeter();
  }, [stopAudioMeter]);

  // Ref for mutually recursive auto-listen callback
  const startListeningRef = useRef<() => void>(() => undefined);

  const pumpSpeechQueue = useCallback(() => {
    if (mutedRef.current || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      speechQueueRef.current = [];
      speakingActiveRef.current = false;
      if (streamFinishedRef.current && phaseRef.current === 'speaking') {
        setPhase('idle');
      }
      return;
    }

    if (speakingActiveRef.current) return;
    const nextSentence = speechQueueRef.current.shift();
    if (!nextSentence) {
      if (streamFinishedRef.current) {
        setPhase('idle');
        if (autoListenRef.current && getSpeechRecognitionCtor()) {
          window.setTimeout(() => {
            if (phaseRef.current === 'idle' && !speakingActiveRef.current) {
              startListeningRef.current();
            }
          }, 320);
        }
      }
      return;
    }

    speakingActiveRef.current = true;
    setPhase('speaking');

    const utter = new SpeechSynthesisUtterance(nextSentence);
    utter.lang = langRef.current;
    utter.rate = rateRef.current;
    const allVoices = window.speechSynthesis.getVoices();
    const chosen = allVoices.find((v) => v.voiceURI === selectedVoiceUriRef.current);
    if (chosen) utter.voice = chosen;

    utter.onend = () => {
      speakingActiveRef.current = false;
      pumpSpeechQueue();
    };
    utter.onerror = () => {
      speakingActiveRef.current = false;
      pumpSpeechQueue();
    };
    window.speechSynthesis.speak(utter);
  }, []);

  const enqueueSpeech = useCallback(
    (text: string) => {
      if (mutedRef.current) return;
      const clean = stripForSpeech(text);
      if (!clean) return;
      speechQueueRef.current.push(clean);
      pumpSpeechQueue();
    },
    [pumpSpeechQueue],
  );

  const sendVoiceQuery = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q) return;

      stopListening();
      stopSpeaking();
      abortRef.current?.abort();

      setError('');
      setInterimTranscript('');
      setManualInput('');
      setPhase('thinking');
      streamFinishedRef.current = false;
      ttsBufferRef.current = '';

      const userTurnId = `u-${Date.now()}`;
      const assistantTurnId = `a-${Date.now()}`;
      setTurns((prev) => [
        ...prev,
        { id: userTurnId, role: 'USER', content: q },
        { id: assistantTurnId, role: 'ASSISTANT', content: '', citations: [] },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        await streamChatMessage(
          {
            conversationId: convIdRef.current ?? undefined,
            content: q,
            mode: 'hybrid',
            allowGeneralKnowledge: !strictDocsOnlyRef.current,
            voiceMode: true,
            provider: providerRef.current,
          },
          controller.signal,
          {
            onConversationReady: ({ conversationId }) => {
              if (!convIdRef.current) setActiveConvId(conversationId);
            },
            onToken: (delta) => {
              setTurns((prev) =>
                prev.map((t) => (t.id === assistantTurnId ? { ...t, content: t.content + delta } : t)),
              );
              ttsBufferRef.current += delta;
              const { sentences, remainder } = extractCompletedSentences(ttsBufferRef.current);
              ttsBufferRef.current = remainder;
              sentences.forEach((s) => enqueueSpeech(s));
            },
            onCitation: (cite) => {
              setTurns((prev) =>
                prev.map((t) =>
                  t.id === assistantTurnId ? { ...t, citations: [...(t.citations ?? []), cite] } : t,
                ),
              );
            },
            onCompleted: (done) => {
              streamFinishedRef.current = true;
              setTurns((prev) =>
                prev.map((t) =>
                  t.id === assistantTurnId
                    ? {
                        ...t,
                        content: done.content,
                        citations: done.citations ?? t.citations,
                        evidenceStatus: done.evidenceStatus,
                        provider: done.provider,
                        model: done.model,
                        firstTokenMs: done.firstTokenMs,
                      }
                    : t,
                ),
              );
              const tail = ttsBufferRef.current.trim();
              ttsBufferRef.current = '';
              if (tail) {
                enqueueSpeech(tail);
              } else if (!speakingActiveRef.current) {
                setPhase('idle');
                if (autoListenRef.current && !mutedRef.current && getSpeechRecognitionCtor()) {
                  window.setTimeout(() => {
                    if (phaseRef.current === 'idle') startListeningRef.current();
                  }, 320);
                }
              }
            },
            onError: (msg) => {
              streamFinishedRef.current = true;
              setError(msg);
              setTurns((prev) =>
                prev.map((t) => (t.id === assistantTurnId ? { ...t, content: `⚠️ ${msg}` } : t)),
              );
              setPhase('idle');
            },
          },
        );
      } catch (err) {
        streamFinishedRef.current = true;
        if ((err as Error)?.name !== 'AbortError') {
          setError('Voice connection interrupted. Please try again.');
        }
        setPhase('idle');
      } finally {
        abortRef.current = null;
      }
    },
    [enqueueSpeech, stopListening, stopSpeaking],
  );

  const startAudioMeter = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(data);
        const avg = data.reduce((sum, v) => sum + v, 0) / data.length;
        setVolumeLevel(Math.min(1, avg / 90));
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // Visualizer is optional; Web Speech Recognition handles mic itself
    }
  }, []);

  const startListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError('Live microphone recognition requires Chrome or Edge. You can still type below and hear spoken answers.');
      return;
    }

    // Barge-in: stop speaking & cancel any running stream immediately
    abortRef.current?.abort();
    stopSpeaking();
    stopListening();
    setError('');
    setInterimTranscript('');

    try {
      const rec = new Ctor();
      recognitionRef.current = rec;
      rec.lang = langRef.current;
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      let finalCaptured = '';
      setPhase('listening');
      void startAudioMeter();

      rec.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const item = event.results[i];
          const text = item?.[0]?.transcript ?? '';
          if (item?.isFinal) {
            finalCaptured += ` ${text}`;
          } else {
            interim += text;
          }
        }
        const combined = `${finalCaptured} ${interim}`.trim();
        setInterimTranscript(combined);
      };

      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed') {
          setError('Microphone permission blocked. Allow mic access in browser address bar and try again.');
        } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
          setError(`Microphone error: ${ev.error ?? 'unknown'}`);
        }
        stopAudioMeter();
        if (phaseRef.current === 'listening') setPhase('idle');
      };

      rec.onend = () => {
        stopAudioMeter();
        recognitionRef.current = null;
        const spoken = finalCaptured.trim();
        if (spoken) {
          void sendVoiceQuery(spoken);
        } else if (phaseRef.current === 'listening') {
          setPhase('idle');
        }
      };

      rec.start();
    } catch {
      stopAudioMeter();
      setPhase('idle');
      setError('Could not start microphone. Try again in Chrome/Edge.');
    }
  }, [sendVoiceQuery, startAudioMeter, stopAudioMeter, stopListening, stopSpeaking]);

  startListeningRef.current = startListening;

  // Cleanup everything cleanly on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      stopListening();
      stopSpeaking();
    };
  }, [stopListening, stopSpeaking]);

  function handleOrbClick() {
    if (phase === 'idle') {
      startListening();
    } else if (phase === 'listening') {
      const pending = interimTranscript.trim();
      recognitionRef.current?.stop();
      if (!pending) {
        stopListening();
        setPhase('idle');
      }
    } else {
      // Interrupt Thinking / Speaking immediately (barge-in)
      abortRef.current?.abort();
      stopSpeaking();
      setPhase('idle');
    }
  }

  function handleReplay(text: string) {
    stopSpeaking();
    streamFinishedRef.current = true;
    enqueueSpeech(text);
  }

  function handleNewSession() {
    abortRef.current?.abort();
    stopListening();
    stopSpeaking();
    setTurns([]);
    setActiveConvId(null);
    setInterimTranscript('');
    setError('');
    setPhase('idle');
  }

  function handleManualSubmit(e: FormEvent) {
    e.preventDefault();
    if (!manualInput.trim()) return;
    void sendVoiceQuery(manualInput);
  }

  const orbScale = phase === 'listening' ? 1 + volumeLevel * 0.24 : phase === 'speaking' ? 1.07 : 1;
  const phaseLabel =
    phase === 'listening'
      ? 'Listening… speak now (tap to send)'
      : phase === 'thinking'
        ? 'Checking verified knowledge…'
        : phase === 'speaking'
          ? 'Speaking… tap to interrupt'
          : 'Tap the orb to start talking';

  const matchingVoices = voices.filter((v) =>
    v.lang.toLowerCase().startsWith(lang.toLowerCase().slice(0, 2)),
  );
  const voiceOptions = matchingVoices.length > 0 ? matchingVoices : voices.slice(0, 20);

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-zinc-900">Voice Assistant</h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
              <ShieldCheck className="h-3.5 w-3.5" /> Anti-Hallucination Active
            </span>
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Real-time two-way voice chat with sentence-level streaming TTS, hands-free loop, and verified RAG grounding.
          </p>
        </div>

        <button
          type="button"
          onClick={handleNewSession}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#eceae6] bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-stone-50"
        >
          <RotateCcw className="h-3.5 w-3.5" /> New Voice Thread
        </button>
      </div>

      {/* Controls Bar */}
      <div className="omni-card rounded-2xl p-3.5 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => setStrictDocsOnly((v) => !v)}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
            strictDocsOnly
              ? 'border-emerald-600 bg-emerald-600 text-white'
              : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
          }`}
          title="When ON, RockAI refuses to guess if no uploaded document supports the answer"
        >
          {strictDocsOnly ? <ShieldCheck className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
          {strictDocsOnly ? 'Strict Docs Only (Zero Guess)' : 'Hybrid Verified (Low Temp 0.15)'}
        </button>

        <button
          type="button"
          onClick={() => setAutoListen((v) => !v)}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
            autoListen
              ? 'border-[#c96d1b] bg-amber-50 text-amber-900'
              : 'border-[#eceae6] bg-white text-zinc-600 hover:bg-stone-50'
          }`}
        >
          <Mic className="h-3.5 w-3.5" /> Auto-listen {autoListen ? 'On' : 'Off'}
        </button>

        <button
          type="button"
          onClick={() => {
            setMuted((m) => {
              if (!m) stopSpeaking();
              return !m;
            });
          }}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
            muted ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-[#eceae6] bg-white text-zinc-700'
          }`}
        >
          {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          {muted ? 'Muted' : 'Voice On'}
        </button>

        <select
          value={lang}
          onChange={(e) => setLang(e.target.value as VoiceLangCode)}
          aria-label="Select speech language"
          className="rounded-xl border border-[#eceae6] bg-[#fafaf9] px-2.5 py-1.5 text-xs font-medium text-zinc-700"
        >
          {VOICE_LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>

        {voiceOptions.length > 0 && (
          <select
            value={selectedVoiceUri}
            onChange={(e) => setSelectedVoiceUri(e.target.value)}
            aria-label="Select speaker voice"
            className="max-w-[170px] rounded-xl border border-[#eceae6] bg-[#fafaf9] px-2.5 py-1.5 text-xs font-medium text-zinc-700"
          >
            {voiceOptions.map((v) => (
              <option key={v.voiceURI} value={v.voiceURI}>
                {v.name}
              </option>
            ))}
          </select>
        )}

        <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-600 ml-auto">
          Speed {rate.toFixed(2)}x
          <input
            type="range"
            min={0.85}
            max={1.35}
            step={0.05}
            value={rate}
            onChange={(e) => setRate(Number(e.target.value))}
            className="w-20 accent-[#c96d1b]"
          />
        </label>

        <select
          value={selectedProvider}
          onChange={(e) =>
            setSelectedProvider(e.target.value as 'auto' | 'gemini' | 'groq' | 'grok' | 'openrouter' | 'openai')
          }
          aria-label="Select AI model provider"
          className="rounded-xl border border-[#eceae6] bg-[#fafaf9] px-2.5 py-1.5 text-xs font-medium text-zinc-700"
        >
          <option value="auto">Auto (Fastest)</option>
          {(providersQuery.data ?? []).map((p) => (
            <option key={p.id} value={p.id} disabled={!p.available}>
              {p.label}{!p.available ? ' (no key)' : ''}
            </option>
          ))}
        </select>
      </div>

      {/* Strict Docs Hint if Org Has Zero Docs */}
      {strictDocsOnly && !hasUploadedDocs && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-xs text-sky-900">
          <span>
            Strict Docs Only is ON, but no documents are uploaded yet — RockAI will refuse to guess.
          </span>
          <div className="flex gap-2">
            <Link to="/knowledge" className="font-semibold underline">
              Upload Docs →
            </Link>
            <button
              type="button"
              onClick={() => setStrictDocsOnly(false)}
              className="rounded-lg bg-sky-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-600"
            >
              Use Hybrid Verified
            </button>
          </div>
        </div>
      )}

      {/* Glowing Interactive Voice Orb */}
      <div className="omni-card rounded-3xl py-8 px-4 flex flex-col items-center justify-center gap-4 text-center">
        <div className="relative flex items-center justify-center h-36 w-36">
          {phase !== 'idle' && (
            <span
              className={`absolute inset-0 rounded-full opacity-35 animate-ping ${
                phase === 'listening'
                  ? 'bg-[#c96d1b]'
                  : phase === 'speaking'
                    ? 'bg-emerald-500'
                    : 'bg-amber-400'
              }`}
            />
          )}
          <button
            type="button"
            onClick={handleOrbClick}
            style={{ transform: `scale(${orbScale})` }}
            className={`relative flex h-28 w-28 items-center justify-center rounded-full shadow-xl transition-all duration-150 ${
              phase === 'listening'
                ? 'bg-[#c96d1b] text-white'
                : phase === 'speaking'
                  ? 'bg-emerald-600 text-white'
                  : phase === 'thinking'
                    ? 'bg-zinc-900 text-amber-300'
                    : 'bg-gradient-to-br from-[#e07d24] to-[#a9530c] text-white hover:scale-105'
            }`}
            aria-label={phaseLabel}
          >
            {phase === 'thinking' ? (
              <Loader2 className="h-10 w-10 animate-spin" />
            ) : phase === 'speaking' ? (
              <Volume2 className="h-10 w-10" />
            ) : phase === 'listening' ? (
              <Square className="h-8 w-8 fill-current" />
            ) : speechSupported ? (
              <Mic className="h-10 w-10" />
            ) : (
              <MicOff className="h-10 w-10" />
            )}
          </button>
        </div>

        <div className="space-y-1 max-w-lg">
          <p className="text-sm font-semibold text-zinc-900">{phaseLabel}</p>
          {interimTranscript && (
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
              “{interimTranscript}”
            </p>
          )}
          {!speechSupported && (
            <p className="text-[11px] text-amber-700">
              Voice mic works best in Chrome or Edge. Use the box below for typed voice chat.
            </p>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Live Verified Conversation Transcript */}
      <div className="omni-card rounded-2xl p-4 space-y-3 max-h-[380px] overflow-y-auto">
        {turns.length === 0 ? (
          <p className="text-center text-xs text-zinc-400 py-6">
            Your live voice transcript with source citations and anti-hallucination verification badges appears here.
          </p>
        ) : (
          turns.map((turn) => {
            const badge =
              turn.role === 'ASSISTANT'
                ? classifyGroundingBadge(turn.evidenceStatus, turn.citations?.length ?? 0)
                : null;
            return turn.role === 'USER' ? (
              <div key={turn.id} className="flex justify-end">
                <div className="max-w-[82%] rounded-2xl bg-zinc-900 px-3.5 py-2 text-xs sm:text-sm text-white">
                  {turn.content}
                </div>
              </div>
            ) : (
              <div key={turn.id} className="rounded-2xl border border-[#eceae6] bg-[#fafaf9] p-3.5 space-y-2">
                <p className="text-xs sm:text-sm text-zinc-900 leading-relaxed whitespace-pre-wrap">
                  {turn.content || '…'}
                </p>
                {turn.content && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-stone-200/70">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {badge && (
                        <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}>
                          {badge.kind === 'general' ? (
                            <ShieldAlert className="h-3 w-3" />
                          ) : (
                            <ShieldCheck className="h-3 w-3" />
                          )}
                          {badge.label}
                        </span>
                      )}
                      {turn.firstTokenMs ? (
                        <span className="text-[10px] text-zinc-400">{turn.firstTokenMs}ms</span>
                      ) : null}
                      {turn.citations?.map((c) => (
                        <span
                          key={c.citationIndex}
                          className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-white px-2 py-0.5 text-[10px] text-amber-800"
                        >
                          <FileText className="h-2.5 w-2.5" /> [{c.citationIndex}] {c.documentName} p.{c.pageNumber}
                        </span>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleReplay(turn.content)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] bg-white px-2 py-1 text-[10px] font-medium text-zinc-600 hover:bg-stone-100"
                      >
                        <Volume2 className="h-3 w-3" /> Speak
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void exportMarkdownWithJsPdf({
                            title: 'RockAI Voice Notes',
                            content: turn.content,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] bg-white px-2 py-1 text-[10px] font-medium text-zinc-600 hover:bg-stone-100"
                      >
                        <FileDown className="h-3 w-3" /> PDF
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Text Fallback Input */}
      <form onSubmit={handleManualSubmit} className="omni-card rounded-2xl p-2.5 flex items-center gap-2">
        <input
          value={manualInput}
          onChange={(e) => setManualInput(e.target.value)}
          placeholder="Or type here to get a real-time spoken, anti-hallucination answer…"
          className="flex-1 bg-transparent px-2 text-xs sm:text-sm text-zinc-800 placeholder:text-zinc-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!manualInput.trim() || phase === 'thinking'}
          className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-40"
        >
          <Send className="h-3.5 w-3.5" /> Ask
        </button>
      </form>
    </div>
  );
}
