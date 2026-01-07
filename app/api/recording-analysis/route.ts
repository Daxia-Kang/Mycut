import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import type { TranscriptSegment, Topic } from '@/lib/types';

interface RecordingAnalysisData {
  recordingId: string;
  title: string;
  author?: string;
  duration: number;
  audioUrl: string;
  transcript: TranscriptSegment[];
  topics?: Topic[];
  summary?: { content: string };
  suggestedQuestions?: string[];
  modelUsed?: string;
  language?: string;
}

// GET: Retrieve recording analysis by recordingId
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const recordingId = searchParams.get('recordingId');

    if (!recordingId) {
      return NextResponse.json(
        { error: 'Recording ID is required' },
        { status: 400 }
      );
    }

    const supabase = await createClient();

    // Query video_analyses table for recording
    const { data, error } = await supabase
      .from('video_analyses')
      .select('*')
      .eq('source_type', 'recording')
      .eq('source_id', recordingId)
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        // No rows returned
        return NextResponse.json(
          { error: 'Recording not found' },
          { status: 404 }
        );
      }
      throw error;
    }

    return NextResponse.json({
      id: data.id,
      recordingId: data.source_id,
      sourceType: 'recording',
      title: data.title,
      author: data.author,
      duration: data.duration,
      audioUrl: data.audio_url,
      transcript: data.transcript,
      topics: data.topics,
      summary: data.summary,
      suggestedQuestions: data.suggested_questions,
      modelUsed: data.model_used,
      language: data.language,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    });
  } catch (error) {
    console.error('Get recording analysis error:', error);
    return NextResponse.json(
      { error: 'Failed to retrieve recording analysis' },
      { status: 500 }
    );
  }
}

// POST: Save or update recording analysis
export async function POST(request: NextRequest) {
  try {
    const body: RecordingAnalysisData = await request.json();

    const {
      recordingId,
      title,
      author,
      duration,
      audioUrl,
      transcript,
      topics,
      summary,
      suggestedQuestions,
      modelUsed,
      language,
    } = body;

    if (!recordingId || !title || !transcript) {
      return NextResponse.json(
        { error: 'Missing required fields: recordingId, title, transcript' },
        { status: 400 }
      );
    }

    const supabase = await createClient();

    // Get current user (optional - recordings can be anonymous)
    const { data: { user } } = await supabase.auth.getUser();

    // Use the upsert function for recordings
    const { data, error } = await supabase.rpc('upsert_recording_analysis_with_user_link', {
      p_source_id: recordingId,
      p_title: title,
      p_author: author || null,
      p_duration: duration || 0,
      p_audio_url: audioUrl,
      p_transcript: transcript,
      p_topics: topics || null,
      p_summary: summary || null,
      p_suggested_questions: suggestedQuestions || null,
      p_model_used: modelUsed || null,
      p_user_id: user?.id || null,
      p_language: language || null,
    });

    if (error) {
      console.error('Upsert recording analysis error:', error);
      throw error;
    }

    return NextResponse.json({
      success: true,
      id: data,
      recordingId,
    });
  } catch (error) {
    console.error('Save recording analysis error:', error);
    return NextResponse.json(
      { error: 'Failed to save recording analysis' },
      { status: 500 }
    );
  }
}

// PATCH: Update specific fields of recording analysis
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const { recordingId, ...updates } = body;

    if (!recordingId) {
      return NextResponse.json(
        { error: 'Recording ID is required' },
        { status: 400 }
      );
    }

    const supabase = await createClient();

    // Build update object
    const updateData: Record<string, unknown> = {};
    if (updates.topics !== undefined) updateData.topics = updates.topics;
    if (updates.summary !== undefined) updateData.summary = updates.summary;
    if (updates.suggestedQuestions !== undefined) {
      updateData.suggested_questions = updates.suggestedQuestions;
    }
    if (updates.modelUsed !== undefined) updateData.model_used = updates.modelUsed;

    const { error } = await supabase
      .from('video_analyses')
      .update(updateData)
      .eq('source_type', 'recording')
      .eq('source_id', recordingId);

    if (error) {
      throw error;
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Update recording analysis error:', error);
    return NextResponse.json(
      { error: 'Failed to update recording analysis' },
      { status: 500 }
    );
  }
}
