"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { Topic, TranscriptSegment, PlaybackCommand, TranslationRequestHandler } from "@/lib/types";
import { formatDuration } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Play, Pause, Volume2, VolumeX, SkipBack, SkipForward } from "lucide-react";

interface AudioPlayerProps {
  audioUrl: string;
  recordingId: string;
  selectedTopic: Topic | null;
  onTimeUpdate?: (seconds: number) => void;
  playbackCommand?: PlaybackCommand | null;
  onCommandExecuted?: () => void;
  onPlayerReady?: () => void;
  topics?: Topic[];
  onTopicSelect?: (topic: Topic, fromPlayAll?: boolean) => void;
  transcript?: TranscriptSegment[];
  isPlayingAll?: boolean;
  playAllIndex?: number;
  setPlayAllIndex?: (index: number | ((prev: number) => number)) => void;
  setIsPlayingAll?: (playing: boolean) => void;
  renderControls?: boolean;
  onDurationChange?: (duration: number) => void;
  selectedLanguage?: string | null;
  onRequestTranslation?: TranslationRequestHandler;
}

export function AudioPlayer({
  audioUrl,
  recordingId,
  selectedTopic,
  onTimeUpdate,
  playbackCommand,
  onCommandExecuted,
  onPlayerReady,
  topics = [],
  onTopicSelect,
  transcript = [],
  isPlayingAll = false,
  playAllIndex = 0,
  setPlayAllIndex,
  setIsPlayingAll,
  renderControls = true,
  onDurationChange,
}: AudioPlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [citationReelSegmentIndex, setCitationReelSegmentIndex] = useState(0);

  const isPlayingAllRef = useRef(false);
  const playAllIndexRef = useRef(0);
  const topicsRef = useRef<Topic[]>([]);

  // Keep refs in sync
  useEffect(() => {
    isPlayingAllRef.current = isPlayingAll;
  }, [isPlayingAll]);

  useEffect(() => {
    playAllIndexRef.current = playAllIndex;
  }, [playAllIndex]);

  useEffect(() => {
    topicsRef.current = topics;
  }, [topics]);

  // Handle audio events
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleLoadedMetadata = () => {
      const audioDuration = audio.duration;
      setDuration(audioDuration);
      onDurationChange?.(audioDuration);
      setIsReady(true);
      onPlayerReady?.();
    };

    const handleTimeUpdate = () => {
      const time = audio.currentTime;
      setCurrentTime(time);
      onTimeUpdate?.(time);

      // Handle Play All mode auto-transitions
      if (isPlayingAllRef.current && topicsRef.current.length > 0) {
        const currentIndex = playAllIndexRef.current;
        const currentTopic = topicsRef.current[currentIndex];
        if (currentTopic && currentTopic.segments.length > 0) {
          const segment = currentTopic.segments[0];
          if (time >= segment.end) {
            const isLastTopic = currentIndex >= topicsRef.current.length - 1;
            if (isLastTopic) {
              setIsPlayingAll?.(false);
              isPlayingAllRef.current = false;
              audio.pause();
            } else {
              const nextIndex = currentIndex + 1;
              playAllIndexRef.current = nextIndex;
              setPlayAllIndex?.(nextIndex);
            }
          }
        }
      }
    };

    const handlePlay = () => setIsPlaying(true);
    const handlePause = () => setIsPlaying(false);
    const handleEnded = () => {
      setIsPlaying(false);
      if (isPlayingAllRef.current) {
        setIsPlayingAll?.(false);
      }
    };

    audio.addEventListener("loadedmetadata", handleLoadedMetadata);
    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("play", handlePlay);
    audio.addEventListener("pause", handlePause);
    audio.addEventListener("ended", handleEnded);

    // If metadata already loaded
    if (audio.readyState >= 1) {
      handleLoadedMetadata();
    }

    return () => {
      audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("play", handlePlay);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("ended", handleEnded);
    };
  }, [audioUrl, onDurationChange, onPlayerReady, onTimeUpdate, setIsPlayingAll, setPlayAllIndex]);

  // Handle playback commands
  useEffect(() => {
    if (!playbackCommand || !audioRef.current || !isReady) return;

    const audio = audioRef.current;

    const executeCommand = () => {
      switch (playbackCommand.type) {
        case "SEEK":
          if (playbackCommand.time !== undefined) {
            audio.currentTime = playbackCommand.time;
            audio.play();
          }
          break;

        case "PLAY_TOPIC":
          if (playbackCommand.topic) {
            const topic = playbackCommand.topic;
            onTopicSelect?.(topic);
            if (topic.segments.length > 0) {
              audio.currentTime = topic.segments[0].start;
              if (playbackCommand.autoPlay) {
                audio.play();
              }
            }
          }
          break;

        case "PLAY_SEGMENT":
          if (playbackCommand.segment) {
            audio.currentTime = playbackCommand.segment.start;
            audio.play();
          }
          break;

        case "PLAY_CITATIONS":
          if (playbackCommand.citations && playbackCommand.citations.length > 0) {
            const citationReel: Topic = {
              id: `citation-reel-${Date.now()}`,
              title: "Cited Clips",
              description: "Playing all clips cited in the AI response",
              duration: playbackCommand.citations.reduce((total, c) => total + (c.end - c.start), 0),
              segments: playbackCommand.citations.map((c) => ({
                start: c.start,
                end: c.end,
                text: c.text,
                startSegmentIdx: c.startSegmentIdx,
                endSegmentIdx: c.endSegmentIdx,
                startCharOffset: c.startCharOffset,
                endCharOffset: c.endCharOffset,
              })),
              isCitationReel: true,
              autoPlay: true,
            };
            onTopicSelect?.(citationReel);
            audio.currentTime = playbackCommand.citations[0].start;
            if (playbackCommand.autoPlay) {
              audio.play();
            }
          }
          break;

        case "PLAY_ALL":
          if (topics.length > 0) {
            onTopicSelect?.(topics[0], true);
            audio.currentTime = topics[0].segments[0].start;
            if (playbackCommand.autoPlay) {
              audio.play();
            }
          }
          break;

        case "PLAY":
          audio.play();
          break;

        case "PAUSE":
          audio.pause();
          break;
      }

      onCommandExecuted?.();
    };

    const timeoutId = setTimeout(executeCommand, 50);
    return () => clearTimeout(timeoutId);
  }, [playbackCommand, isReady, topics, onCommandExecuted, onTopicSelect]);

  // Handle Play All mode state changes
  useEffect(() => {
    if (!isPlayingAll || !isReady || !audioRef.current || topics.length === 0) return;

    const currentTopic = topics[playAllIndex];
    if (!currentTopic || currentTopic.segments.length === 0) return;

    onTopicSelect?.(currentTopic, true);

    setTimeout(() => {
      if (audioRef.current) {
        audioRef.current.currentTime = currentTopic.segments[0].start;
        audioRef.current.play();
      }
    }, 100);
  }, [isPlayingAll, playAllIndex, isReady, topics, onTopicSelect]);

  // Monitor playback for citation reels
  useEffect(() => {
    if (!selectedTopic || !isPlaying || !audioRef.current || isPlayingAll) return;

    if (selectedTopic.isCitationReel && selectedTopic.segments.length > 0) {
      const monitoringInterval = setInterval(() => {
        if (!audioRef.current) return;

        const time = audioRef.current.currentTime;
        const currentSegment = selectedTopic.segments[citationReelSegmentIndex];

        if (!currentSegment) return;

        if (time >= currentSegment.end) {
          if (citationReelSegmentIndex < selectedTopic.segments.length - 1) {
            const nextIndex = citationReelSegmentIndex + 1;
            setCitationReelSegmentIndex(nextIndex);
            audioRef.current.currentTime = selectedTopic.segments[nextIndex].start;
          } else {
            audioRef.current.pause();
            clearInterval(monitoringInterval);
            setCitationReelSegmentIndex(0);
          }
        }
      }, 100);

      return () => clearInterval(monitoringInterval);
    }
  }, [selectedTopic, isPlaying, isPlayingAll, citationReelSegmentIndex]);

  // Reset segment index when topic changes
  useEffect(() => {
    setCitationReelSegmentIndex(0);
    if (selectedTopic?.autoPlay && audioRef.current) {
      setTimeout(() => {
        audioRef.current?.play();
      }, 100);
    }
  }, [selectedTopic]);

  const togglePlay = useCallback(() => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      audioRef.current.play();
    }
  }, [isPlaying]);

  const toggleMute = useCallback(() => {
    if (!audioRef.current) return;
    const newMuted = !isMuted;
    audioRef.current.muted = newMuted;
    setIsMuted(newMuted);
  }, [isMuted]);

  const handleVolumeChange = useCallback((value: number[]) => {
    if (!audioRef.current) return;
    const newVolume = value[0];
    audioRef.current.volume = newVolume;
    setVolume(newVolume);
    if (newVolume === 0) {
      setIsMuted(true);
      audioRef.current.muted = true;
    } else if (isMuted) {
      setIsMuted(false);
      audioRef.current.muted = false;
    }
  }, [isMuted]);

  const handleSeek = useCallback((value: number[]) => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = value[0];
    setCurrentTime(value[0]);
  }, []);

  const skipBackward = useCallback(() => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime - 10);
  }, []);

  const skipForward = useCallback(() => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = Math.min(duration, audioRef.current.currentTime + 10);
  }, [duration]);

  // Get current transcript segment for display
  const currentSegment = transcript.find(
    (seg) => currentTime >= seg.start && currentTime < seg.start + seg.duration
  );

  return (
    <div className="w-full">
      <audio ref={audioRef} src={audioUrl} preload="metadata" className="hidden" />

      <Card className="overflow-hidden shadow-sm p-0">
        {/* Waveform visualization area */}
        <div className="relative bg-gradient-to-br from-gray-900 to-gray-800 aspect-video flex items-center justify-center">
          <div className="absolute inset-0 flex items-center justify-center">
            {/* Audio visualization placeholder */}
            <div className="flex items-end gap-1 h-32">
              {Array.from({ length: 40 }).map((_, i) => (
                <div
                  key={i}
                  className="w-2 bg-white/30 rounded-full transition-all duration-150"
                  style={{
                    height: isPlaying
                      ? `${Math.random() * 80 + 20}%`
                      : `${Math.sin(i * 0.3) * 30 + 40}%`,
                  }}
                />
              ))}
            </div>
          </div>

          {/* Current transcript text overlay */}
          {currentSegment && (
            <div className="absolute bottom-4 left-4 right-4 bg-black/60 rounded-lg p-3">
              <p className="text-white text-sm text-center">{currentSegment.text}</p>
            </div>
          )}

          {/* Recording title */}
          <div className="absolute top-4 left-4">
            <span className="bg-black/60 text-white text-xs px-2 py-1 rounded">
              Audio Recording
            </span>
          </div>
        </div>

        {renderControls && (
          <div className="p-4 bg-background border-t">
            {/* Progress bar */}
            <div className="mb-4">
              <Slider
                value={[currentTime]}
                max={duration || 100}
                step={0.1}
                onValueChange={handleSeek}
                className="w-full"
              />
              <div className="flex justify-between mt-1">
                <span className="text-xs text-muted-foreground font-mono">
                  {formatDuration(currentTime)}
                </span>
                <span className="text-xs text-muted-foreground font-mono">
                  {formatDuration(duration)}
                </span>
              </div>
            </div>

            {/* Controls */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={skipBackward}
                  className="h-8 w-8"
                >
                  <SkipBack className="h-4 w-4" />
                </Button>

                <Button
                  variant="default"
                  size="icon"
                  onClick={togglePlay}
                  className="h-10 w-10 rounded-full"
                >
                  {isPlaying ? (
                    <Pause className="h-5 w-5" />
                  ) : (
                    <Play className="h-5 w-5 ml-0.5" />
                  )}
                </Button>

                <Button
                  variant="ghost"
                  size="icon"
                  onClick={skipForward}
                  className="h-8 w-8"
                >
                  <SkipForward className="h-4 w-4" />
                </Button>
              </div>

              {/* Volume control */}
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={toggleMute}
                  className="h-8 w-8"
                >
                  {isMuted || volume === 0 ? (
                    <VolumeX className="h-4 w-4" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                </Button>
                <Slider
                  value={[isMuted ? 0 : volume]}
                  max={1}
                  step={0.01}
                  onValueChange={handleVolumeChange}
                  className="w-24"
                />
              </div>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
