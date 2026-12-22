-- TER-1362: a video share_file published is watched, not transcribed. The ones already stored went through whisper
-- and mostly failed ("transcription failed"); they become ready, with no error. Only share_file attaches files to
-- an assistant message, so the message's role tells them from the person's own videos, whose transcripts stay.
-- `source` is written back because a finished transcription used to replace the whole meta. Data only: the
-- previous release reads these rows as they are.
UPDATE "chat_attachments" a
SET "status" = 'ready',
    "error_code" = NULL,
    "extracted_text" = NULL,
    "meta" = (COALESCE(a."meta", '{}'::jsonb) - 'attempts' - 'reason') || '{"source": "machine"}'::jsonb
FROM "chat_messages" m
WHERE m."id" = a."message_id" AND m."role" = 'assistant' AND a."kind" = 'video';
