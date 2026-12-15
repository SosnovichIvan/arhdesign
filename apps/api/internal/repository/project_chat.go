package repository

import (
	"context"
	"errors"
	"fmt"

	"github.com/SosnovichIvan/arhdesign/apps/api/internal/chatimage"

	"github.com/SosnovichIvan/arhdesign/apps/api/internal/project"
	"github.com/jackc/pgx/v5"
)

func (repository *Postgres) ListProjectChat(ctx context.Context, query project.ChatQuery) (project.ProjectChatPage, error) {
	var page project.ProjectChatPage
	err := repository.pool.QueryRow(ctx, `
		SELECT chat.id::text,chat.project_id::text
		FROM chats chat
		JOIN projects project ON project.id=chat.project_id AND project.archived_at IS NULL
		WHERE chat.project_id=$1 AND chat.kind='project' AND chat.archived_at IS NULL
		  AND ($3::boolean OR (
		    EXISTS (SELECT 1 FROM project_memberships membership WHERE membership.project_id=chat.project_id AND membership.user_id=$2 AND membership.revoked_at IS NULL)
		    AND EXISTS (SELECT 1 FROM chat_memberships membership WHERE membership.chat_id=chat.id AND membership.user_id=$2 AND membership.removed_at IS NULL)
		  ))
		ORDER BY chat.is_general DESC,chat.created_at,chat.id LIMIT 1
	`, query.ProjectID, query.UserID, query.SuperAdmin).Scan(&page.ChatID, &page.ProjectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return project.ProjectChatPage{}, project.ErrNotFound
	}
	if err != nil {
		return project.ProjectChatPage{}, fmt.Errorf("authorize project chat: %w", err)
	}

	query.ChatID = page.ChatID
	return repository.ListProjectContextChat(ctx, query)
}

func (repository *Postgres) CreateProjectChatMessage(ctx context.Context, command project.CreateChatMessageCommand) (project.ChatMessage, error) {
	tx, err := repository.pool.Begin(ctx)
	if err != nil {
		return project.ChatMessage{}, fmt.Errorf("begin project chat message creation: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err = requireProjectAccess(ctx, tx, command.Actor, command.ProjectID, false); err != nil {
		return project.ChatMessage{}, err
	}
	var chatID string
	if err = tx.QueryRow(ctx, `SELECT chat.id::text FROM chats chat WHERE chat.project_id=$1 AND chat.kind='project' AND chat.archived_at IS NULL AND ($3 OR EXISTS (SELECT 1 FROM chat_memberships member WHERE member.chat_id=chat.id AND member.user_id=$2 AND member.removed_at IS NULL)) ORDER BY chat.is_general DESC,chat.created_at,chat.id LIMIT 1`, command.ProjectID, command.UserID, command.SuperAdmin).Scan(&chatID); errors.Is(err, pgx.ErrNoRows) {
		return project.ChatMessage{}, project.ErrNotFound
	} else if err != nil {
		return project.ChatMessage{}, fmt.Errorf("find project chat: %w", err)
	}
	tag, err := tx.Exec(ctx, `
		INSERT INTO chat_messages (chat_id,project_id,author_user_id,client_message_id,body,created_at)
		VALUES ($1,$2,$3,$4,$5,$6)
		ON CONFLICT (chat_id,client_message_id) DO NOTHING
	`, chatID, command.ProjectID, command.UserID, command.ClientMessageID, command.Body, command.Now)
	if err != nil {
		return project.ChatMessage{}, mapProjectWriteError("insert project chat message", err)
	}
	inserted := tag.RowsAffected() > 0
	if !inserted {
		var existingAuthor, existingBody string
		if err = tx.QueryRow(ctx, `SELECT author_user_id::text,body FROM chat_messages WHERE chat_id=$1 AND client_message_id=$2`, chatID, command.ClientMessageID).Scan(&existingAuthor, &existingBody); err != nil {
			return project.ChatMessage{}, fmt.Errorf("load repeated project chat message: %w", err)
		}
		if existingAuthor != command.UserID || existingBody != command.Body {
			return project.ChatMessage{}, project.ErrConflict
		}
	} else if _, err = tx.Exec(ctx, `
		INSERT INTO audit_events (event_type,result,request_id,actor_user_id,subject_type,project_id,metadata,occurred_at)
		VALUES ('chat.message_created','success',$1,$2,'chat_message',$3,jsonb_build_object('chatId',$4::text,'clientMessageId',$5::text),$6)
	`, command.RequestID, command.UserID, command.ProjectID, chatID, command.ClientMessageID, command.Now); err != nil {
		return project.ChatMessage{}, fmt.Errorf("audit project chat message creation: %w", err)
	}
	message, err := queryProjectChatMessage(ctx, tx, chatID, command.ClientMessageID)
	if err != nil {
		return project.ChatMessage{}, err
	}
	if inserted {
		if err = enqueueChatMemberNotification(ctx, tx, command.ProjectID, chatID, command.UserID, message.ID, command.Notification, command.Now); err != nil {
			return project.ChatMessage{}, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return project.ChatMessage{}, mapProjectWriteError("commit project chat message creation", err)
	}
	return message, nil
}

func (repository *Postgres) OpenProjectContextChat(ctx context.Context, command project.OpenContextChatCommand) (project.ChatContext, error) {
	tx, err := repository.pool.Begin(ctx)
	if err != nil {
		return project.ChatContext{}, fmt.Errorf("begin context chat creation: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	contextTitle, err := contextEntityTitle(ctx, tx, command.Actor, command.ProjectID, command.ContextType, command.ContextID)
	if err != nil {
		return project.ChatContext{}, err
	}
	var chatID, storedName string
	inserted := true
	err = tx.QueryRow(ctx, `
		INSERT INTO chats (project_id,kind,context_type,context_id,name,created_by_user_id,created_at)
		VALUES ($1,'context',$2,$3,$4,$5,$6)
		ON CONFLICT (project_id,context_type,context_id) WHERE kind='context' AND archived_at IS NULL DO NOTHING
		RETURNING id::text,name
	`, command.ProjectID, command.ContextType, command.ContextID, command.Name, command.UserID, command.Now).Scan(&chatID, &storedName)
	if errors.Is(err, pgx.ErrNoRows) {
		inserted = false
		err = tx.QueryRow(ctx, `SELECT id::text,name FROM chats WHERE project_id=$1 AND kind='context' AND context_type=$2 AND context_id=$3 AND archived_at IS NULL AND ($5 OR EXISTS (SELECT 1 FROM chat_memberships member WHERE member.chat_id=chats.id AND member.user_id=$4 AND member.removed_at IS NULL))`, command.ProjectID, command.ContextType, command.ContextID, command.UserID, command.SuperAdmin).Scan(&chatID, &storedName)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return project.ChatContext{}, project.ErrNotFound
	}
	if err != nil {
		return project.ChatContext{}, mapProjectWriteError("open context chat", err)
	}
	if inserted {
		if _, err = tx.Exec(ctx, `
			INSERT INTO chat_memberships (chat_id,project_id,user_id,added_by_user_id,joined_at)
			SELECT $1,$2,membership.user_id,$3,$4
			FROM project_memberships membership
			WHERE membership.project_id=$2 AND membership.revoked_at IS NULL
			UNION SELECT $1::uuid,$2::uuid,$3::uuid,$3::uuid,$4::timestamptz
			ON CONFLICT (chat_id,user_id) WHERE removed_at IS NULL DO NOTHING
		`, chatID, command.ProjectID, command.UserID, command.Now); err != nil {
			return project.ChatContext{}, mapProjectWriteError("seed context chat members", err)
		}
		if _, err = tx.Exec(ctx, `
			INSERT INTO audit_events (event_type,result,request_id,actor_user_id,subject_type,project_id,metadata,occurred_at)
			VALUES ('chat.context_created','success',$1,$2,'chat',$3,jsonb_build_object('chatId',$4::text,'contextType',$5::text,'contextId',$6::text),$7)
		`, command.RequestID, command.UserID, command.ProjectID, chatID, command.ContextType, command.ContextID, command.Now); err != nil {
			return project.ChatContext{}, fmt.Errorf("audit context chat creation: %w", err)
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return project.ChatContext{}, mapProjectWriteError("commit context chat creation", err)
	}
	return project.ChatContext{ChatID: chatID, ProjectID: command.ProjectID, ContextType: command.ContextType, ContextID: command.ContextID, ContextTitle: contextTitle, Name: storedName}, nil
}

func (repository *Postgres) ListProjectContextChat(ctx context.Context, query project.ChatQuery) (project.ProjectChatPage, error) {
	tx, err := repository.pool.Begin(ctx)
	if err != nil {
		return project.ProjectChatPage{}, fmt.Errorf("begin project chat read: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	chatContext, kind, err := authorizeContextChat(ctx, tx, query.Actor, query.ProjectID, query.ChatID)
	if err != nil {
		return project.ProjectChatPage{}, err
	}
	query.ChatID, query.ProjectID = chatContext.ChatID, chatContext.ProjectID
	messages, hasMore, nextCursor, err := listContextChatMessages(ctx, tx, query)
	if err != nil {
		return project.ProjectChatPage{}, err
	}
	page := project.ProjectChatPage{
		ChatID: chatContext.ChatID, ProjectID: chatContext.ProjectID, CurrentUserID: query.UserID,
		Messages: messages, HasMore: hasMore, NextCursor: nextCursor, CanSend: true,
	}
	if query.PhotoThread != nil {
		photo, err := readProjectThreadPhoto(ctx, tx, query.ChatID, *query.PhotoThread)
		if err != nil {
			return project.ProjectChatPage{}, err
		}
		page.ThreadPhoto = &photo
	}
	if query.BeforeID == nil && query.PhotoThread == nil && !query.Pinned {
		pinQuery := query
		pinQuery.Pinned, pinQuery.PageSize = true, 1
		items, _, _, err := listContextChatMessages(ctx, tx, pinQuery)
		if err != nil {
			return project.ProjectChatPage{}, err
		}
		if len(items) > 0 {
			page.LatestPin = &items[0]
		}
	}
	if kind == "context" && chatContext.ContextID != "" {
		page.Context = &chatContext
	}
	return page, nil
}

func readProjectThreadPhoto(ctx context.Context, q projectAccessQuerier, chatID, imageID string) (project.ChatThreadPhoto, error) {
	var photo project.ChatThreadPhoto
	err := q.QueryRow(ctx, `
		SELECT image.id::text, image.name, COALESCE(message.body,''), image.deleted_at IS NOT NULL
		FROM chat_images image
		LEFT JOIN chat_messages message ON message.image_id=image.id AND message.deleted_at IS NULL
		WHERE image.project_chat_id=$1 AND image.id=$2
	`, chatID, imageID).Scan(&photo.ID, &photo.Name, &photo.Caption, &photo.Deleted)
	if errors.Is(err, pgx.ErrNoRows) {
		return photo, project.ErrNotFound
	}
	if err != nil {
		return photo, fmt.Errorf("read project discussion photo: %w", err)
	}
	return photo, nil
}

func (repository *Postgres) SetProjectChatMessagePin(ctx context.Context, command project.PinChatMessageCommand) error {
	tx, err := repository.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin chat message pin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	canManage, err := chatManagementAccess(ctx, tx, command.Actor, command.ProjectID, command.ChatID)
	if err != nil {
		return err
	}
	var pinnedBy *string
	err = tx.QueryRow(ctx, `
		SELECT pinned_by_user_id::text FROM chat_messages
		WHERE chat_id=$1 AND id=$2 AND deleted_at IS NULL AND reply_to_image_id IS NULL
		FOR UPDATE
	`, command.ChatID, command.MessageID).Scan(&pinnedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return project.ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("load chat message pin: %w", err)
	}
	if (pinnedBy != nil) == command.Pinned {
		return nil
	}
	if !command.Pinned && !canManage && *pinnedBy != command.UserID {
		return project.ErrForbidden
	}
	_, err = tx.Exec(ctx, `
		UPDATE chat_messages
		SET pinned_by_user_id=CASE WHEN $3 THEN $4::uuid END, pinned_at=CASE WHEN $3 THEN $5::timestamptz END
		WHERE chat_id=$1 AND id=$2
	`, command.ChatID, command.MessageID, command.Pinned, command.UserID, command.Now)
	if err != nil {
		return fmt.Errorf("set chat message pin: %w", err)
	}
	return tx.Commit(ctx)
}

func (repository *Postgres) CreateProjectContextChatMessage(ctx context.Context, command project.CreateChatMessageCommand) (project.ChatMessage, error) {
	tx, err := repository.pool.Begin(ctx)
	if err != nil {
		return project.ChatMessage{}, fmt.Errorf("begin context chat message creation: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, _, err = authorizeContextChat(ctx, tx, command.Actor, command.ProjectID, command.ChatID); err != nil {
		return project.ChatMessage{}, err
	}
	var imageID *string
	if command.Photo != nil {
		access := chatimage.Access{ChatID: command.ChatID, ProjectID: command.ProjectID, UserID: command.UserID}
		photo, err := storeChatImage(ctx, tx, access, *command.Photo)
		if errors.Is(err, chatimage.ErrConflict) {
			return project.ChatMessage{}, project.ErrConflict
		}
		if err != nil {
			return project.ChatMessage{}, err
		}
		imageID = &photo.ID
	}
	if command.ReplyToImageID != nil {
		var exists bool
		err := tx.QueryRow(ctx, `
			SELECT true FROM chat_images WHERE project_chat_id=$1 AND id=$2 FOR SHARE
		`, command.ChatID, *command.ReplyToImageID).Scan(&exists)
		if errors.Is(err, pgx.ErrNoRows) {
			return project.ChatMessage{}, project.ErrNotFound
		}
		if err != nil {
			return project.ChatMessage{}, fmt.Errorf("authorize photo reply: %w", err)
		}
	}
	tag, err := tx.Exec(ctx, `
		INSERT INTO chat_messages (chat_id,project_id,author_user_id,client_message_id,body,created_at,image_id,reply_to_image_id)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
		ON CONFLICT (chat_id,client_message_id) DO NOTHING
	`, command.ChatID, command.ProjectID, command.UserID, command.ClientMessageID, command.Body, command.Now, imageID, command.ReplyToImageID)
	if err != nil {
		return project.ChatMessage{}, mapProjectWriteError("insert context chat message", err)
	}
	inserted := tag.RowsAffected() > 0
	if !inserted {
		var identical bool
		if err = tx.QueryRow(ctx, `
			SELECT author_user_id=$3 AND body=$4 AND image_id IS NOT DISTINCT FROM $5::uuid
			       AND reply_to_image_id IS NOT DISTINCT FROM $6::uuid
			FROM chat_messages WHERE chat_id=$1 AND client_message_id=$2
		`, command.ChatID, command.ClientMessageID, command.UserID, command.Body, imageID, command.ReplyToImageID).Scan(&identical); err != nil {
			return project.ChatMessage{}, fmt.Errorf("load repeated context chat message: %w", err)
		}
		if !identical {
			return project.ChatMessage{}, project.ErrConflict
		}
	} else if _, err = tx.Exec(ctx, `
		INSERT INTO audit_events (event_type,result,request_id,actor_user_id,subject_type,project_id,metadata,occurred_at)
		VALUES ('chat.message_created','success',$1,$2,'chat_message',$3,jsonb_build_object('chatId',$4::text,'clientMessageId',$5::text),$6)
	`, command.RequestID, command.UserID, command.ProjectID, command.ChatID, command.ClientMessageID, command.Now); err != nil {
		return project.ChatMessage{}, fmt.Errorf("audit context chat message creation: %w", err)
	}
	message, err := queryProjectChatMessage(ctx, tx, command.ChatID, command.ClientMessageID)
	if err != nil {
		return project.ChatMessage{}, err
	}
	if inserted {
		notificationPhoto := command.ReplyToImageID
		if notificationPhoto == nil {
			notificationPhoto = imageID
		}
		if err = enqueueContextChatNotification(ctx, tx, command.ProjectID, command.ChatID, message.ID, command.UserID, command.Notification, command.Now, notificationPhoto); err != nil {
			return project.ChatMessage{}, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return project.ChatMessage{}, mapProjectWriteError("commit context chat message creation", err)
	}
	return message, nil
}

func authorizeContextChat(ctx context.Context, querier projectAccessQuerier, actor project.Actor, projectID, chatID string) (project.ChatContext, string, error) {
	var value project.ChatContext
	var kind string
	var contextType, contextID *string
	err := querier.QueryRow(ctx, `
		SELECT chats.id::text,chats.project_id::text,kind,context_type,context_id::text,chats.name
		FROM chats
		JOIN projects ON projects.id=chats.project_id AND projects.archived_at IS NULL
		WHERE chats.id=$1 AND chats.project_id=$2 AND chats.archived_at IS NULL
		  AND ($4 OR (
		    EXISTS (SELECT 1 FROM project_memberships WHERE project_id=chats.project_id AND user_id=$3 AND revoked_at IS NULL FOR SHARE)
		    AND EXISTS (SELECT 1 FROM chat_memberships WHERE chat_id=chats.id AND user_id=$3 AND removed_at IS NULL FOR SHARE)
		  ))
		FOR KEY SHARE OF chats,projects
	`, chatID, projectID, actor.UserID, actor.SuperAdmin).Scan(&value.ChatID, &value.ProjectID, &kind, &contextType, &contextID, &value.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return value, "", project.ErrNotFound
	}
	if err != nil {
		return value, "", fmt.Errorf("load context chat: %w", err)
	}
	if kind == "context" && contextType != nil && contextID != nil {
		value.ContextType, value.ContextID = *contextType, *contextID
		value.ContextTitle, err = contextEntityTitle(ctx, querier, actor, projectID, value.ContextType, value.ContextID)
		if actor.SuperAdmin && errors.Is(err, project.ErrNotFound) {
			value.ContextType, value.ContextID = "", ""
			err = nil
		}
	}
	return value, kind, err
}

// Shared by conversation reads and notification recipient selection. The
// caller has already checked project and chat access for subject.user_id.
const visibleChatContextTitle = `
	SELECT task.title FROM project_tasks task
	WHERE subject.context_type='task' AND task.id=subject.context_id AND task.project_id=subject.project_id
	  AND (subject.is_admin OR EXISTS (
	    SELECT FROM project_memberships member
	    WHERE member.project_id=task.project_id AND member.user_id=subject.user_id AND member.revoked_at IS NULL
	      AND (member.project_role IN ('customer','project_admin') OR member.privileges @> '{"tasks.view_all":true}'::jsonb OR member.privileges @> '{"tasks.manage":true}'::jsonb)
	  ) OR EXISTS (SELECT FROM project_task_assignees assignee WHERE assignee.task_id=task.id AND assignee.user_id=subject.user_id))
	UNION ALL
	SELECT material.name FROM project_materials material
	WHERE subject.context_type='material' AND material.id=subject.context_id AND material.project_id=subject.project_id AND material.deleted_at IS NULL
	  AND (subject.is_admin OR EXISTS (
	    SELECT FROM project_memberships member
	    WHERE member.project_id=material.project_id AND member.user_id=subject.user_id AND member.revoked_at IS NULL
	      AND (member.project_role IN ('customer','project_admin') OR member.privileges ?| ARRAY['materials.view','materials.create','materials.update','materials.delete'])
	  ))
	UNION ALL
	SELECT expense.description FROM project_expense_requests expense
	WHERE subject.context_type='expense' AND expense.id=subject.context_id AND expense.project_id=subject.project_id
	UNION ALL
	SELECT document.name FROM project_documents document
	WHERE subject.context_type='document' AND document.id=subject.context_id AND document.project_id=subject.project_id AND document.deleted_at IS NULL
`

func contextEntityTitle(ctx context.Context, querier projectAccessQuerier, actor project.Actor, projectID, contextType, contextID string) (string, error) {
	switch contextType {
	case "task", "material", "expense", "document":
	default:
		return "", project.ErrNotFound
	}
	var title string
	err := querier.QueryRow(ctx, `
		WITH subject(context_type,context_id,project_id,user_id,is_admin) AS (VALUES ($1::text,$2::uuid,$3::uuid,$4::uuid,$5::boolean))
		SELECT context.title FROM subject CROSS JOIN LATERAL (`+visibleChatContextTitle+`) context(title)
	`, contextType, contextID, projectID, actor.UserID, actor.SuperAdmin).Scan(&title)
	return title, mapContextEntityReadError(contextType, err)
}

func mapContextEntityReadError(entity string, err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return project.ErrNotFound
	}
	return fmt.Errorf("load context %s: %w", entity, err)
}

const projectChatMessageFields = `
	message.id::text,message.chat_id::text,message.project_id::text,
	CASE WHEN message.deleted_at IS NULL THEN message.body ELSE 'Сообщение удалено' END,
	message.author_user_id::text,users.login,profile.first_name,profile.last_name,
	message.created_at,message.edited_at,message.deleted_at,message.version,
	message.image_id::text,photo.name,photo.deleted_at IS NOT NULL,
	COALESCE(photo.uploader_user_id=$5 OR $7 OR EXISTS (
		SELECT 1 FROM chats chat WHERE chat.id=message.chat_id AND (chat.created_by_user_id=$5 OR EXISTS (
			SELECT 1 FROM project_memberships member WHERE member.project_id=chat.project_id
			AND member.user_id=$5 AND member.project_role='project_admin' AND member.revoked_at IS NULL
		))
	),false),
	CASE WHEN message.image_id IS NULL THEN 0 ELSE (
		SELECT count(*)::int FROM chat_messages reply WHERE reply.chat_id=message.chat_id AND reply.reply_to_image_id=message.image_id AND reply.deleted_at IS NULL
	) END,
	message.pinned_at,message.pinned_by_user_id::text
`

func listContextChatMessages(ctx context.Context, querier projectAccessQuerier, query project.ChatQuery) ([]project.ChatMessage, bool, *string, error) {
	beforeID, pageSize := query.BeforeID, query.PageSize
	orderColumn, pinnedFilter := "created_at", ""
	threadFilter := "reply_to_image_id IS NULL AND $6::uuid IS NULL"
	if query.PhotoThread != nil {
		threadFilter = "reply_to_image_id=$6::uuid"
	}
	if query.Pinned {
		orderColumn = "pinned_at"
		pinnedFilter = "AND message.pinned_at IS NOT NULL AND message.deleted_at IS NULL"
	}
	rows, err := querier.Query(ctx, `
		SELECT `+projectChatMessageFields+`
		FROM chat_messages message
		JOIN users ON users.id=message.author_user_id
		JOIN profiles profile ON profile.user_id=users.id
		LEFT JOIN chat_images photo ON photo.id=message.image_id
		WHERE message.chat_id=$1 AND message.project_id=$2
		  AND message.`+threadFilter+`
		  `+pinnedFilter+`
		  AND ($3::uuid IS NULL OR (message.`+orderColumn+`,message.id) < (
		    SELECT anchor.`+orderColumn+`,anchor.id FROM chat_messages anchor
		    WHERE anchor.chat_id=$1 AND anchor.id=$3::uuid
		      AND anchor.`+threadFilter+`
		  ))
		ORDER BY message.`+orderColumn+` DESC,message.id DESC
		LIMIT $4
	`, query.ChatID, query.ProjectID, beforeID, pageSize+1, query.UserID, query.PhotoThread, query.SuperAdmin)
	if err != nil {
		return nil, false, nil, fmt.Errorf("list context chat messages: %w", err)
	}
	defer rows.Close()
	messages := make([]project.ChatMessage, 0, pageSize+1)
	for rows.Next() {
		message, scanErr := scanProjectChatMessage(rows)
		if scanErr != nil {
			return nil, false, nil, fmt.Errorf("scan context chat message: %w", scanErr)
		}
		messages = append(messages, message)
	}
	if err = rows.Err(); err != nil {
		return nil, false, nil, fmt.Errorf("iterate context chat messages: %w", err)
	}
	hasMore := len(messages) > pageSize
	if hasMore {
		messages = messages[:pageSize]
	}
	var nextCursor *string
	if hasMore && len(messages) > 0 {
		cursor := messages[len(messages)-1].ID
		nextCursor = &cursor
	}
	for left, right := 0, len(messages)-1; left < right; left, right = left+1, right-1 {
		messages[left], messages[right] = messages[right], messages[left]
	}
	return messages, hasMore, nextCursor, nil
}

func queryProjectChatMessage(ctx context.Context, query projectAccessQuerier, chatID, clientMessageID string) (project.ChatMessage, error) {
	message, err := scanProjectChatMessage(query.QueryRow(ctx, `
		SELECT message.id::text,message.chat_id::text,message.project_id::text,message.body,
		       message.author_user_id::text,users.login,profile.first_name,profile.last_name,
		       message.created_at,message.edited_at,message.deleted_at,message.version,
		       message.image_id::text,photo.name,photo.deleted_at IS NOT NULL,
		       COALESCE(photo.uploader_user_id=message.author_user_id,false),
		       0,message.pinned_at,message.pinned_by_user_id::text
		FROM chat_messages message
		JOIN users ON users.id=message.author_user_id
		JOIN profiles profile ON profile.user_id=users.id
		LEFT JOIN chat_images photo ON photo.id=message.image_id
		WHERE message.chat_id=$1 AND message.client_message_id=$2
	`, chatID, clientMessageID))
	if errors.Is(err, pgx.ErrNoRows) {
		return project.ChatMessage{}, project.ErrNotFound
	}
	if err != nil {
		return project.ChatMessage{}, fmt.Errorf("load project chat message: %w", err)
	}
	return message, nil
}

type projectChatMessageScanner interface {
	Scan(...any) error
}

func scanProjectChatMessage(row projectChatMessageScanner) (project.ChatMessage, error) {
	var message project.ChatMessage
	err := row.Scan(
		&message.ID, &message.ChatID, &message.ProjectID, &message.Body,
		&message.Author.UserID, &message.Author.Login, &message.Author.FirstName, &message.Author.LastName,
		&message.CreatedAt, &message.EditedAt, &message.DeletedAt, &message.Version,
		&message.ImageID, &message.ImageName, &message.ImageDeleted, &message.ImageCanDelete,
		&message.ReplyCount, &message.PinnedAt, &message.PinnedBy,
	)
	return message, err
}
