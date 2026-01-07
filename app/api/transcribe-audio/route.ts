import { NextRequest, NextResponse } from 'next/server';
import OpenAI from 'openai';
import { v4 as uuidv4 } from 'uuid';
import { writeFile, mkdir, unlink } from 'fs/promises';
import { join } from 'path';
import { existsSync } from 'fs';
import type { TranscriptSegment } from '@/lib/types';

// Initialize OpenAI client
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// Maximum file size: 25MB (OpenAI Whisper limit)
const MAX_FILE_SIZE = 25 * 1024 * 1024;

// Supported audio formats
const SUPPORTED_FORMATS = ['audio/mpeg', 'audio/mp3', 'audio/x-m4a', 'audio/mp4', 'audio/wav', 'audio/webm'];

// Upload directory
const UPLOAD_DIR = join(process.cwd(), 'public', 'uploads', 'recordings');

export async function POST(request: NextRequest) {
  try {
    // Check for OpenAI API key
    if (!process.env.OPENAI_API_KEY) {
      return NextResponse.json(
        { error: 'OpenAI API key not configured' },
        { status: 500 }
      );
    }

    // Check content length header first
    const contentLength = request.headers.get('content-length');
    if (contentLength && parseInt(contentLength) > MAX_FILE_SIZE + 1024 * 1024) {
      return NextResponse.json(
        { error: 'File too large. Maximum size is 25MB.' },
        { status: 413 }
      );
    }

    // Parse form data
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch (parseError) {
      console.error('FormData parse error:', parseError);
      return NextResponse.json(
        { error: 'Failed to parse upload. File may be too large (max 25MB).' },
        { status: 400 }
      );
    }

    const file = formData.get('file') as File | null;
    const title = formData.get('title') as string | null;
    const language = formData.get('language') as string | null;

    if (!file) {
      return NextResponse.json(
        { error: 'No audio file provided' },
        { status: 400 }
      );
    }

    // Validate file type - be more lenient
    const isAudio = file.type.startsWith('audio/') || SUPPORTED_FORMATS.includes(file.type);
    if (!isAudio) {
      return NextResponse.json(
        { error: `Unsupported file format: ${file.type}. Please upload an audio file.` },
        { status: 400 }
      );
    }

    // Validate file size
    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { error: `File too large (${(file.size / 1024 / 1024).toFixed(1)}MB). Maximum size is 25MB.` },
        { status: 400 }
      );
    }

    // Generate unique recording ID
    const recordingId = uuidv4();
    const originalName = file.name || 'audio.mp3';
    const fileExtension = originalName.split('.').pop() || 'mp3';
    const fileName = `${recordingId}.${fileExtension}`;

    // Ensure upload directory exists
    if (!existsSync(UPLOAD_DIR)) {
      await mkdir(UPLOAD_DIR, { recursive: true });
    }

    // Save file to disk
    const filePath = join(UPLOAD_DIR, fileName);
    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);
    await writeFile(filePath, buffer);

    // Create a File object for OpenAI API
    const audioFile = new File([buffer], fileName, { type: file.type || 'audio/mpeg' });

    // Transcribe with OpenAI Whisper
    let transcription;
    try {
      transcription = await openai.audio.transcriptions.create({
        file: audioFile,
        model: 'whisper-1',
        response_format: 'verbose_json',
        timestamp_granularities: ['segment'],
        language: language || undefined,
      });
    } catch (whisperError) {
      // Clean up file on transcription error
      try {
        await unlink(filePath);
      } catch {
        // Ignore cleanup errors
      }
      console.error('Whisper transcription error:', whisperError);
      return NextResponse.json(
        { error: 'Failed to transcribe audio. Please try again.' },
        { status: 500 }
      );
    }

    // Convert Whisper segments to TranscriptSegment format
    const segments: TranscriptSegment[] = (transcription.segments || []).map(
      (segment: { start: number; end: number; text: string }) => ({
        text: segment.text.trim(),
        start: segment.start,
        duration: segment.end - segment.start,
      })
    );

    // Calculate total duration
    const duration = segments.length > 0
      ? Math.ceil(segments[segments.length - 1].start + segments[segments.length - 1].duration)
      : 0;

    // Generate audio URL (relative path for frontend)
    const audioUrl = `/uploads/recordings/${fileName}`;

    // Return transcription result
    return NextResponse.json({
      recordingId,
      title: title || file.name.replace(/\.[^/.]+$/, '') || 'Untitled Recording',
      audioUrl,
      duration,
      transcript: segments,
      language: transcription.language || language || 'en',
      fullText: transcription.text,
    });
  } catch (error) {
    console.error('Transcribe audio error:', error);
    return NextResponse.json(
      { error: 'Failed to process audio file' },
      { status: 500 }
    );
  }
}

// Configure for App Router
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
