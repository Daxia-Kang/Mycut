"use client";

import { useState, useRef, useCallback } from "react";
import { Loader2, Upload, Mic, X, FileAudio } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { toast } from "sonner";

interface AudioUploadProps {
  onUploadComplete: (data: {
    recordingId: string;
    title: string;
    audioUrl: string;
    duration: number;
  }) => void;
  isLoading?: boolean;
}

export function AudioUpload({ onUploadComplete, isLoading = false }: AudioUploadProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }, []);

  const validateFile = (file: File): boolean => {
    // Check file type
    if (!file.type.includes('audio/mpeg') && !file.type.includes('audio/mp3')) {
      toast.error('Please upload an MP3 file');
      return false;
    }

    // Check file size (25MB limit for Whisper)
    const maxSize = 25 * 1024 * 1024;
    if (file.size > maxSize) {
      toast.error('File too large. Maximum size is 25MB.');
      return false;
    }

    return true;
  };

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const files = e.dataTransfer.files;
    if (files.length > 0) {
      const file = files[0];
      if (validateFile(file)) {
        setSelectedFile(file);
      }
    }
  }, []);

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      const file = files[0];
      if (validateFile(file)) {
        setSelectedFile(file);
      }
    }
  }, []);

  const handleUpload = async () => {
    if (!selectedFile) return;

    setIsUploading(true);
    setUploadProgress(10);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('title', selectedFile.name.replace(/\.[^/.]+$/, ''));

      setUploadProgress(30);

      const response = await fetch('/api/transcribe-audio', {
        method: 'POST',
        body: formData,
      });

      setUploadProgress(80);

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to transcribe audio');
      }

      const data = await response.json();
      setUploadProgress(90);

      // Save transcription to database
      const saveResponse = await fetch('/api/recording-analysis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recordingId: data.recordingId,
          title: data.title,
          author: null,
          duration: data.duration,
          audioUrl: data.audioUrl,
          transcript: data.transcript,
          language: data.language,
        }),
      });

      if (!saveResponse.ok) {
        console.error('Failed to save recording analysis');
      }

      setUploadProgress(100);

      toast.success('Audio transcribed successfully!');
      
      onUploadComplete({
        recordingId: data.recordingId,
        title: data.title,
        audioUrl: data.audioUrl,
        duration: data.duration,
      });
    } catch (error) {
      console.error('Upload error:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to upload audio');
    } finally {
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  const handleClearFile = () => {
    setSelectedFile(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div className="w-full max-w-[615px]">
      <Card
        className={cn(
          "relative flex flex-col items-center gap-4 rounded-[22px] border-2 border-dashed p-6 transition-all",
          isDragging
            ? "border-black bg-gray-50"
            : "border-[#e0e0e0] bg-white hover:border-[#c0c0c0]",
          isUploading && "pointer-events-none opacity-70"
        )}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".mp3,audio/mpeg"
          onChange={handleFileSelect}
          className="hidden"
          disabled={isUploading || isLoading}
        />

        {!selectedFile ? (
          <>
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gray-100">
              <Mic className="h-6 w-6 text-gray-500" />
            </div>
            <div className="text-center">
              <p className="text-[14px] font-medium text-[#5c5c5c]">
                Drop your audio file here
              </p>
              <p className="mt-1 text-[12px] text-[#8d8d8d]">
                or click to browse (MP3, max 25MB)
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading || isLoading}
              className="mt-2"
            >
              <Upload className="mr-2 h-4 w-4" />
              Choose File
            </Button>
          </>
        ) : (
          <>
            <div className="flex w-full items-center gap-3 rounded-lg bg-gray-50 p-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-gray-200">
                <FileAudio className="h-5 w-5 text-gray-600" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="truncate text-[14px] font-medium text-[#5c5c5c]">
                  {selectedFile.name}
                </p>
                <p className="text-[12px] text-[#8d8d8d]">
                  {formatFileSize(selectedFile.size)}
                </p>
              </div>
              {!isUploading && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleClearFile}
                  className="h-8 w-8 shrink-0"
                >
                  <X className="h-4 w-4" />
                </Button>
              )}
            </div>

            {isUploading && (
              <div className="w-full">
                <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
                  <div
                    className="h-full bg-black transition-all duration-300"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
                <p className="mt-2 text-center text-[12px] text-[#8d8d8d]">
                  {uploadProgress < 30
                    ? 'Uploading...'
                    : uploadProgress < 80
                    ? 'Transcribing audio...'
                    : 'Almost done...'}
                </p>
              </div>
            )}

            {!isUploading && (
              <Button
                type="button"
                onClick={handleUpload}
                disabled={isLoading}
                className="mt-2 bg-black text-white hover:bg-black/80"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Processing...
                  </>
                ) : (
                  <>
                    <Upload className="mr-2 h-4 w-4" />
                    Transcribe & Analyze
                  </>
                )}
              </Button>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
