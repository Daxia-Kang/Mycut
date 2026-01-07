"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { RightColumnTabs, type RightColumnTabsHandle } from "@/components/right-column-tabs";
import { AudioPlayer } from "@/components/audio-player";
import { HighlightsPanel } from "@/components/highlights-panel";
import { ThemeSelector } from "@/components/theme-selector";
import { VideoSkeleton } from "@/components/video-skeleton";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  Topic,
  TranscriptSegment,
  Citation,
  PlaybackCommand,
  Note,
  NoteSource,
  NoteMetadata,
  TopicCandidate,
  RecordingInfo,
  TranslationRequestHandler,
} from "@/lib/types";
import { normalizeWhitespace } from "@/lib/quote-matcher";
import { hydrateTopicsWithTranscript, normalizeTranscript } from "@/lib/topic-utils";
import { SelectionActionPayload, EXPLAIN_SELECTION_EVENT } from "@/components/selection-actions";
import { fetchNotes, saveNote } from "@/lib/notes-client";
import { EditingNote } from "@/components/notes-panel";
import { useModePreference } from "@/lib/hooks/use-mode-preference";
import { useTranslation } from "@/lib/hooks/use-translation";
import { useElapsedTimer } from "@/lib/hooks/use-elapsed-timer";
import { Loader2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { AuthModal } from "@/components/auth-modal";
import { useAuth } from "@/contexts/auth-context";
import { backgroundOperation, AbortManager } from "@/lib/promise-utils";
import { toast } from "sonner";

type PageState = "IDLE" | "ANALYZING_NEW" | "LOADING_CACHED";
type AuthModalTrigger = "generation-limit" | "save-video" | "manual" | "save-note";
type LoadingStage = "transcribing" | "generating" | "processing" | null;

const DEFAULT_CLIENT_ERROR = "Something went wrong. Please try again.";

export default function RecordingAnalyzePage() {
  const params = useParams<{ id: string }>();
  const recordingId = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const router = useRouter();

  const [pageState, setPageState] = useState<PageState>(recordingId ? "LOADING_CACHED" : "IDLE");
  const [loadingStage, setLoadingStage] = useState<LoadingStage>(null);
  const { mode } = useModePreference();
  const [error, setError] = useState("");
  const [recordingInfo, setRecordingInfo] = useState<RecordingInfo | null>(null);
  const [transcript, setTranscript] = useState<TranscriptSegment[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [baseTopics, setBaseTopics] = useState<Topic[]>([]);
  const [themes, setThemes] = useState<string[]>([]);
  const [selectedTheme, setSelectedTheme] = useState<string | null>(null);
  const [themeTopicsMap, setThemeTopicsMap] = useState<Record<string, Topic[]>>({});
  const [themeCandidateMap, setThemeCandidateMap] = useState<Record<string, TopicCandidate[]>>({});
  const [usedTopicKeys, setUsedTopicKeys] = useState<Set<string>>(new Set());
  const baseTopicKeySet = useMemo(() => {
    const keys = new Set<string>();
    baseTopics.forEach((topic) => {
      if (topic.quote?.timestamp && topic.quote.text) {
        keys.add(`${topic.quote.timestamp}|${normalizeWhitespace(topic.quote.text)}`);
      }
    });
    return keys;
  }, [baseTopics]);
  const [isLoadingThemeTopics, setIsLoadingThemeTopics] = useState(false);
  const [themeError, setThemeError] = useState<string | null>(null);
  const [selectedTopic, setSelectedTopic] = useState<Topic | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);

  // Playback control state
  const [playbackCommand, setPlaybackCommand] = useState<PlaybackCommand | null>(null);
  const [transcriptHeight, setTranscriptHeight] = useState<string>("auto");
  const [citationHighlight, setCitationHighlight] = useState<Citation | null>(null);
  const [generationStartTime, setGenerationStartTime] = useState<number | null>(null);
  const rightColumnTabsRef = useRef<RightColumnTabsHandle>(null);
  const abortManager = useRef(new AbortManager());

  // Play All state
  const [isPlayingAll, setIsPlayingAll] = useState(false);
  const [playAllIndex, setPlayAllIndex] = useState(0);

  const memoizedSetPlayAllIndex = useCallback((value: number | ((prev: number) => number)) => {
    setPlayAllIndex(value);
  }, []);

  const memoizedSetIsPlayingAll = useCallback((value: boolean) => {
    setIsPlayingAll(value);
  }, []);

  // Cached suggested questions
  const [cachedSuggestedQuestions, setCachedSuggestedQuestions] = useState<string[] | null>(null);
  const [showChatTab, setShowChatTab] = useState<boolean>(false);

  // Translation hooks
  const {
    selectedLanguage,
    translationCache,
    handleRequestTranslation,
    handleLanguageChange,
  } = useTranslation();

  const translateWithContext: TranslationRequestHandler = useCallback(
    (text: string, cacheKey: string, scenario?, targetLanguage?) => {
      return handleRequestTranslation(text, cacheKey, scenario, null, targetLanguage);
    },
    [handleRequestTranslation]
  );

  // Timer for loading state
  const elapsedTime = useElapsedTimer(generationStartTime);

  // Auth state
  const { user } = useAuth();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalTrigger, setAuthModalTrigger] = useState<AuthModalTrigger>("generation-limit");

  const handleAuthRequired = useCallback(() => {
    setAuthModalTrigger("manual");
    setAuthModalOpen(true);
  }, []);

  // Notes state
  const [notes, setNotes] = useState<Note[]>([]);
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);
  const [editingNote, setEditingNote] = useState<EditingNote | null>(null);

  // Playback request functions
  const requestSeek = useCallback((time: number) => {
    setPlaybackCommand({ type: "SEEK", time });
  }, []);

  const requestPlayTopic = useCallback((topic: Topic) => {
    setPlaybackCommand({ type: "PLAY_TOPIC", topic, autoPlay: true });
  }, []);

  const requestPlayAll = useCallback(() => {
    if (topics.length === 0) return;
    setIsPlayingAll(true);
    setPlayAllIndex(0);
    setPlaybackCommand({ type: "PLAY_ALL", autoPlay: true });
  }, [topics]);

  const clearPlaybackCommand = useCallback(() => {
    setPlaybackCommand(null);
  }, []);

  const promptSignInForNotes = useCallback(() => {
    if (user) return;
    setAuthModalTrigger("save-note");
    setAuthModalOpen(true);
  }, [user]);

  // Handle topic selection
  const handleTopicSelect = useCallback((topic: Topic | null, fromPlayAll?: boolean) => {
    if (!fromPlayAll && isPlayingAll) {
      setIsPlayingAll(false);
    }
    setSelectedTopic(topic);
  }, [isPlayingAll]);

  const handleTogglePlayAll = useCallback(() => {
    if (isPlayingAll) {
      setIsPlayingAll(false);
    } else {
      requestPlayAll();
    }
  }, [isPlayingAll, requestPlayAll]);

  const handleTimeUpdate = useCallback((seconds: number) => {
    setCurrentTime(seconds);
  }, []);

  const handleTimestampClick = useCallback((timestamp: number) => {
    requestSeek(timestamp);
  }, [requestSeek]);

  const handleCitationClick = useCallback((citation: Citation) => {
    setCitationHighlight(citation);
    setPlaybackCommand({
      type: "PLAY_CITATIONS",
      citations: [citation],
      autoPlay: true,
    });
  }, []);

  // Load recording analysis
  const loadRecordingAnalysis = useCallback(async () => {
    if (!recordingId) return;

    setPageState("LOADING_CACHED");
    setError("");

    try {
      const response = await fetch(`/api/recording-analysis?recordingId=${recordingId}`);

      if (!response.ok) {
        if (response.status === 404) {
          setError("Recording not found. It may have been deleted.");
          setPageState("IDLE");
          return;
        }
        throw new Error("Failed to load recording analysis");
      }

      const data = await response.json();

      setRecordingInfo({
        recordingId: data.recordingId,
        sourceType: "recording",
        title: data.title,
        author: data.author,
        duration: data.duration,
        audioUrl: data.audioUrl,
        language: data.language,
      });

      const normalizedTranscript = normalizeTranscript(data.transcript || []);
      setTranscript(normalizedTranscript);

      if (data.topics && data.topics.length > 0) {
        const hydratedTopics = hydrateTopicsWithTranscript(data.topics, normalizedTranscript);
        setTopics(hydratedTopics);
        setBaseTopics(hydratedTopics);
      }

      if (data.suggestedQuestions) {
        setCachedSuggestedQuestions(data.suggestedQuestions);
      }

      setShowChatTab(true);
      setPageState("IDLE");
    } catch (err) {
      console.error("Error loading recording:", err);
      setError(err instanceof Error ? err.message : DEFAULT_CLIENT_ERROR);
      setPageState("IDLE");
    }
  }, [recordingId]);

  // Generate topics for recording
  const generateTopics = useCallback(async () => {
    if (!recordingId || transcript.length === 0) return;

    setLoadingStage("generating");
    setGenerationStartTime(Date.now());

    try {
      const response = await fetch("/api/generate-topics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transcript,
          mode,
          language: recordingInfo?.language || undefined,
          videoInfo: recordingInfo
            ? {
                title: recordingInfo.title,
                author: recordingInfo.author || undefined,
                duration: recordingInfo.duration || 0,
              }
            : undefined,
        }),
      });

      if (!response.ok) {
        throw new Error("Failed to generate topics");
      }

      const data = await response.json();
      setLoadingStage("processing");

      const hydratedTopics = hydrateTopicsWithTranscript(data.topics || [], transcript);
      setTopics(hydratedTopics);
      setBaseTopics(hydratedTopics);

      // Extract themes if available
      if (data.themes) {
        setThemes(data.themes);
      }

      // Save to database
      await fetch("/api/recording-analysis", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recordingId,
          topics: hydratedTopics,
        }),
      });

      setShowChatTab(true);
      setPageState("IDLE");
    } catch (err) {
      console.error("Error generating topics:", err);
      setError(err instanceof Error ? err.message : DEFAULT_CLIENT_ERROR);
      setPageState("IDLE");
    } finally {
      setLoadingStage(null);
      setGenerationStartTime(null);
    }
  }, [recordingId, transcript, mode, recordingInfo]);

  // Initial load
  useEffect(() => {
    if (recordingId) {
      loadRecordingAnalysis();
    }
  }, [recordingId, loadRecordingAnalysis]);

  // Generate topics if we have transcript but no topics
  useEffect(() => {
    if (
      pageState === "IDLE" &&
      recordingInfo &&
      transcript.length > 0 &&
      topics.length === 0 &&
      !error
    ) {
      setPageState("ANALYZING_NEW");
      generateTopics();
    }
  }, [pageState, recordingInfo, transcript, topics, error, generateTopics]);

  // Calculate transcript height
  useEffect(() => {
    const calculateHeight = () => {
      const videoContainer = document.getElementById("audio-container");
      if (videoContainer) {
        const rect = videoContainer.getBoundingClientRect();
        const height = rect.height;
        setTranscriptHeight(`${height}px`);
      }
    };

    calculateHeight();
    window.addEventListener("resize", calculateHeight);
    return () => window.removeEventListener("resize", calculateHeight);
  }, [topics]);

  // Handle Explain from selection
  useEffect(() => {
    const handleExplainFromSelection = () => {
      rightColumnTabsRef.current?.switchToChat?.();
    };

    window.addEventListener(EXPLAIN_SELECTION_EVENT, handleExplainFromSelection as EventListener);
    return () => {
      window.removeEventListener(EXPLAIN_SELECTION_EVENT, handleExplainFromSelection as EventListener);
    };
  }, []);

  // Notes handlers
  const handleSaveNote = useCallback(
    async ({
      text,
      source,
      sourceId,
      metadata,
    }: {
      text: string;
      source: NoteSource;
      sourceId?: string | null;
      metadata?: NoteMetadata | null;
    }) => {
      if (!recordingId) return;
      if (!user) {
        promptSignInForNotes();
        return;
      }

      try {
        // For recordings, we use recordingId as the identifier
        const note = await saveNote({
          youtubeId: `recording:${recordingId}`,
          source,
          sourceId: sourceId ?? undefined,
          text,
          metadata: metadata ?? undefined,
        });
        setNotes((prev) => [note, ...prev]);
        toast.success("Note saved");
      } catch (error) {
        console.error("Failed to save note", error);
        toast.error("Failed to save note");
      }
    },
    [recordingId, user, promptSignInForNotes]
  );

  const handleTakeNoteFromSelection = useCallback(
    (payload: SelectionActionPayload) => {
      if (!user) {
        promptSignInForNotes();
        return;
      }

      rightColumnTabsRef.current?.switchToNotes();
      setEditingNote({
        text: payload.text,
        metadata: payload.metadata ?? null,
        source: payload.source,
      });
    },
    [promptSignInForNotes, user]
  );

  const handleSaveEditingNote = useCallback(
    async ({ noteText, selectedText }: { noteText: string; selectedText: string }) => {
      if (!editingNote || !recordingId) return;

      let source: NoteSource = "custom";
      if (editingNote.source) {
        source = editingNote.source as NoteSource;
      } else if (editingNote.metadata?.chat) {
        source = "chat";
      } else if (editingNote.metadata?.transcript) {
        source = "transcript";
      }

      const normalizedSelected = selectedText.trim();
      const mergedMetadata = normalizedSelected
        ? {
            ...(editingNote.metadata ?? {}),
            selectedText: normalizedSelected,
          }
        : editingNote.metadata ?? undefined;

      await handleSaveNote({
        text: noteText,
        source,
        sourceId: editingNote.metadata?.chat?.messageId ?? null,
        metadata: mergedMetadata,
      });

      setEditingNote(null);
    },
    [editingNote, recordingId, handleSaveNote]
  );

  const handleCancelEditing = useCallback(() => {
    setEditingNote(null);
  }, []);

  // Theme selection handler
  const handleThemeSelect = useCallback(
    async (theme: string | null) => {
      if (theme === selectedTheme) return;
      setSelectedTheme(theme);

      if (!theme) {
        setTopics(baseTopics);
        return;
      }

      if (themeTopicsMap[theme]) {
        setTopics(themeTopicsMap[theme]);
        return;
      }

      setIsLoadingThemeTopics(true);
      setThemeError(null);

      try {
        const candidates = themeCandidateMap[theme] || [];
        const excludeKeys = Array.from(usedTopicKeys);

        const response = await fetch("/api/generate-topics", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            transcript,
            mode,
            theme,
            candidates,
            excludeTopicKeys: excludeKeys,
          }),
        });

        if (!response.ok) throw new Error("Failed to generate theme topics");

        const data = await response.json();
        const hydratedTopics = hydrateTopicsWithTranscript(data.topics || [], transcript);

        setThemeTopicsMap((prev) => ({ ...prev, [theme]: hydratedTopics }));
        setTopics(hydratedTopics);

        // Track used topic keys
        const newKeys = new Set(usedTopicKeys);
        hydratedTopics.forEach((topic: Topic) => {
          if (topic.quote?.timestamp && topic.quote.text) {
            newKeys.add(`${topic.quote.timestamp}|${normalizeWhitespace(topic.quote.text)}`);
          }
        });
        setUsedTopicKeys(newKeys);
      } catch (err) {
        console.error("Error generating theme topics:", err);
        setThemeError("Failed to load theme topics");
        setTopics(baseTopics);
      } finally {
        setIsLoadingThemeTopics(false);
      }
    },
    [selectedTheme, baseTopics, themeTopicsMap, themeCandidateMap, usedTopicKeys, transcript, mode]
  );

  return (
    <div className="min-h-screen bg-white pt-12 pb-2">
      {pageState === "IDLE" && !recordingId && (
        <section className="flex min-h-[calc(100vh-11rem)] flex-col items-center justify-center px-5 text-center">
          <Card className="w-full max-w-2xl border border-dashed border-slate-200 bg-white/80 p-9 backdrop-blur-sm">
            <div className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">No recording found</h2>
              <p className="text-xs leading-relaxed text-slate-600">
                Head back to the home page to upload an audio recording.
              </p>
              <div className="pt-1">
                <Link
                  href="/"
                  className="inline-flex items-center justify-center rounded-full border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 transition hover:bg-[#f8fafc]"
                >
                  Go to home
                </Link>
              </div>
            </div>
          </Card>
        </section>
      )}

      {pageState === "LOADING_CACHED" && (
        <section className="flex min-h-[calc(100vh-11rem)] items-center justify-center px-5">
          <div className="w-full max-w-7xl">
            <VideoSkeleton />
          </div>
        </section>
      )}

      {pageState === "ANALYZING_NEW" && (
        <section className="flex min-h-[calc(100vh-11rem)] flex-col items-center justify-center px-5">
          {error && (
            <div className="mb-6 w-full max-w-2xl">
              <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-xs font-medium text-red-600 shadow-sm">
                {error}
              </div>
            </div>
          )}
          <div className="flex flex-col items-center text-center">
            <Loader2 className="mb-3.5 h-7 w-7 animate-spin text-primary" />
            <p className="text-sm font-medium text-slate-700">
              Analyzing recording and generating highlight reels
            </p>
            <p className="mt-1.5 text-xs text-slate-500">
              {loadingStage === "transcribing" && "Transcribing audio..."}
              {loadingStage === "generating" && `Creating highlight reels... (${elapsedTime} seconds)`}
              {loadingStage === "processing" && "Processing and matching quotes..."}
            </p>
          </div>
        </section>
      )}

      {pageState === "IDLE" && recordingId && topics.length === 0 && error && (
        <section className="flex min-h-[calc(100vh-11rem)] flex-col items-center justify-center px-5 text-center">
          <Card className="w-full max-w-2xl border border-slate-200 bg-white/90 p-9 backdrop-blur-sm">
            <div className="space-y-4">
              <div>
                <h2 className="text-xl font-semibold text-slate-900">
                  We couldn&apos;t finish analyzing this recording
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{error}</p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <Link
                  href="/"
                  className="inline-flex items-center justify-center rounded-full border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 transition hover:bg-[#f8fafc]"
                >
                  Go to home
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    setError("");
                    setPageState("ANALYZING_NEW");
                    generateTopics();
                  }}
                  className="inline-flex items-center justify-center rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-slate-800"
                >
                  Try again
                </button>
              </div>
            </div>
          </Card>
        </section>
      )}

      {recordingId && recordingInfo && topics.length > 0 && pageState === "IDLE" && (
        <div className="mx-auto w-full max-w-7xl px-5 pb-5 pt-0">
          {error && (
            <div className="mb-6 rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-xs font-medium text-red-600 shadow-sm">
              {error}
            </div>
          )}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            {/* Left Column - Audio Player (2/3 width) */}
            <div className="lg:col-span-2">
              <div className="sticky top-[6.5rem] space-y-3.5" id="audio-container">
                <AudioPlayer
                  audioUrl={recordingInfo.audioUrl}
                  recordingId={recordingId}
                  selectedTopic={selectedTopic}
                  playbackCommand={playbackCommand}
                  onCommandExecuted={clearPlaybackCommand}
                  topics={topics}
                  onTopicSelect={handleTopicSelect}
                  onTimeUpdate={handleTimeUpdate}
                  transcript={transcript}
                  isPlayingAll={isPlayingAll}
                  playAllIndex={playAllIndex}
                  setPlayAllIndex={memoizedSetPlayAllIndex}
                  setIsPlayingAll={memoizedSetIsPlayingAll}
                  renderControls={true}
                  onDurationChange={setAudioDuration}
                  selectedLanguage={selectedLanguage}
                  onRequestTranslation={translateWithContext}
                />
                {(themes.length > 0 || isLoadingThemeTopics || themeError || selectedTheme) && (
                  <div className="flex justify-center">
                    <ThemeSelector
                      themes={themes}
                      selectedTheme={selectedTheme}
                      onSelect={handleThemeSelect}
                      isLoading={isLoadingThemeTopics}
                      error={themeError}
                      selectedLanguage={selectedLanguage}
                      onRequestTranslation={translateWithContext}
                    />
                  </div>
                )}
                <HighlightsPanel
                  topics={topics}
                  selectedTopic={selectedTopic}
                  onTopicSelect={(topic) => handleTopicSelect(topic)}
                  onPlayTopic={requestPlayTopic}
                  onSeek={requestSeek}
                  onPlayAll={handleTogglePlayAll}
                  isPlayingAll={isPlayingAll}
                  playAllIndex={playAllIndex}
                  currentTime={currentTime}
                  videoDuration={audioDuration}
                  transcript={transcript}
                  isLoadingThemeTopics={isLoadingThemeTopics}
                  videoId={recordingId}
                  selectedLanguage={selectedLanguage}
                  onRequestTranslation={translateWithContext}
                />
              </div>
            </div>

            {/* Right Column - Tabbed Interface (1/3 width) */}
            <div className="lg:col-span-1">
              <div
                className="sticky top-[6.5rem]"
                id="right-column-container"
                style={{ height: transcriptHeight, maxHeight: transcriptHeight }}
              >
                <RightColumnTabs
                  ref={rightColumnTabsRef}
                  transcript={transcript}
                  selectedTopic={selectedTopic}
                  onTimestampClick={handleTimestampClick}
                  currentTime={currentTime}
                  topics={topics}
                  citationHighlight={citationHighlight}
                  videoId={recordingId}
                  videoTitle={recordingInfo.title}
                  videoInfo={{
                    videoId: recordingId,
                    title: recordingInfo.title,
                    author: recordingInfo.author || "",
                    thumbnail: "",
                    duration: recordingInfo.duration,
                  }}
                  onCitationClick={handleCitationClick}
                  showChatTab={showChatTab}
                  cachedSuggestedQuestions={cachedSuggestedQuestions}
                  notes={notes}
                  onSaveNote={handleSaveNote}
                  onTakeNoteFromSelection={handleTakeNoteFromSelection}
                  editingNote={editingNote}
                  onSaveEditingNote={handleSaveEditingNote}
                  onCancelEditing={handleCancelEditing}
                  isAuthenticated={!!user}
                  onRequestSignIn={handleAuthRequired}
                  selectedLanguage={selectedLanguage}
                  onRequestTranslation={translateWithContext}
                  onLanguageChange={handleLanguageChange}
                  availableLanguages={[]}
                  currentSourceLanguage={recordingInfo.language}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      <AuthModal
        open={authModalOpen}
        onOpenChange={(open) => {
          if (!open) {
            setAuthModalTrigger("generation-limit");
          }
          setAuthModalOpen(open);
        }}
        trigger={authModalTrigger}
        currentVideoId={recordingId}
      />
    </div>
  );
}
