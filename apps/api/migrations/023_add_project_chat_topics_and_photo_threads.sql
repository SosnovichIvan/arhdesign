BEGIN;

ALTER TABLE chats ADD COLUMN IF NOT EXISTS is_general BOOLEAN NOT NULL DEFAULT false;

-- Promote the original channel only when every current project member can already read it.
-- Ambiguous and restricted channels keep their history and membership intact.
WITH originals AS (
    SELECT project.id AS project_id, (array_agg(chat.id))[1] AS chat_id
    FROM projects project
    JOIN chats chat ON chat.project_id = project.id
        AND chat.kind = 'project' AND chat.archived_at IS NULL
        AND chat.created_at = project.created_at
        AND chat.created_by_user_id = project.created_by_user_id
    WHERE project.archived_at IS NULL
    GROUP BY project.id
    HAVING count(*) = 1
)
UPDATE chats SET is_general = true FROM originals
WHERE chats.id = originals.chat_id
  AND NOT EXISTS (SELECT 1 FROM chats common WHERE common.project_id = originals.project_id AND common.is_general)
  AND NOT EXISTS (
      SELECT 1 FROM project_memberships member
      WHERE member.project_id = originals.project_id AND member.revoked_at IS NULL
        AND NOT EXISTS (
            SELECT 1 FROM chat_memberships participant
            WHERE participant.chat_id = originals.chat_id AND participant.user_id = member.user_id
              AND participant.removed_at IS NULL
        )
  );

CREATE UNIQUE INDEX IF NOT EXISTS chats_project_general_uidx ON chats (project_id) WHERE is_general;

WITH new_general_chats AS (
    INSERT INTO chats (project_id, kind, name, created_by_user_id, is_general)
    SELECT id, 'project', 'Общий чат проекта', created_by_user_id, true
    FROM projects project
    WHERE archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM chats WHERE project_id = project.id AND is_general)
    RETURNING id, project_id, created_by_user_id, created_at
)
INSERT INTO chat_memberships (chat_id, project_id, user_id, added_by_user_id, joined_at)
SELECT chat.id, chat.project_id, member.user_id, chat.created_by_user_id, GREATEST(chat.created_at, member.joined_at)
FROM new_general_chats chat
JOIN project_memberships member ON member.project_id = chat.project_id AND member.revoked_at IS NULL
ON CONFLICT (chat_id, user_id) WHERE removed_at IS NULL DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS chat_images_project_chat_image_uidx ON chat_images (project_chat_id, id);

ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS image_id UUID;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reply_to_image_id UUID;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS pinned_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;

ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_body_length;
ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_photo_shape;
ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_photo_shape CHECK (
    char_length(btrim(body)) <= 5000 AND
    (char_length(btrim(body)) >= 1 OR image_id IS NOT NULL) AND
    (image_id IS NULL OR reply_to_image_id IS NULL) AND
    ((pinned_at IS NULL) = (pinned_by_user_id IS NULL))
);
ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_photo_fk;
ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_photo_fk
    FOREIGN KEY (chat_id, image_id) REFERENCES chat_images (project_chat_id, id);
ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_photo_reply_fk;
ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_photo_reply_fk
    FOREIGN KEY (chat_id, reply_to_image_id) REFERENCES chat_images (project_chat_id, id);

CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_image_uidx ON chat_messages (image_id) WHERE image_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS chat_messages_photo_thread_idx
    ON chat_messages (chat_id, reply_to_image_id, created_at DESC, id DESC) WHERE reply_to_image_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS chat_messages_pinned_idx
    ON chat_messages (chat_id, pinned_at DESC, id DESC) WHERE pinned_at IS NOT NULL AND deleted_at IS NULL;

COMMIT;
