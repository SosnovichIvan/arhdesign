//go:build integration

package repository

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/SosnovichIvan/arhdesign/apps/api/internal/account"
	"github.com/SosnovichIvan/arhdesign/apps/api/internal/chatimage"
	"github.com/SosnovichIvan/arhdesign/apps/api/internal/project"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestProjectTopicsPhotoDiscussionAndPins(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	pool := newMigrationSchemaPool(t, "project_topics")
	applyMigrationPaths(t, pool, migrationPaths(t))
	store := NewPostgres(pool)
	service, err := project.NewService(store, bytes.Repeat([]byte{9}, 32), time.Now)
	if err != nil {
		t.Fatal(err)
	}
	cipher, err := account.NewPayloadCipher(bytes.Repeat([]byte{7}, 32), 1)
	if err != nil {
		t.Fatal(err)
	}
	if err := service.ConfigureNotifications(cipher); err != nil {
		t.Fatal(err)
	}
	admin := project.Actor{UserID: seedCollaborationUser(t, pool, "topics.admin", "Администратор", nil), Login: "topics.admin"}
	member := project.Actor{UserID: seedCollaborationUser(t, pool, "topics.member", "Участник", nil), Login: "topics.member"}
	excluded := project.Actor{UserID: seedCollaborationUser(t, pool, "topics.excluded", "Другой", nil)}
	platform := project.Actor{UserID: seedCollaborationUser(t, pool, "topics.platform", "Платформа", stringPointer("technical_admin")), SuperAdmin: true}
	p, err := service.Create(ctx, admin, project.CreateRequest{Name: "Тестовый проект", Type: "interior_design", CurrencyCode: "RUB", RequestID: "topics-create-project"})
	if err != nil {
		t.Fatal(err)
	}
	for _, actor := range []project.Actor{member, excluded} {
		if _, err := service.AddMember(ctx, admin, p.ID, actor.UserID, "topics-add-member"); err != nil {
			t.Fatal(err)
		}
	}
	request := project.CreateChatRequest{Name: "Визуализации", MemberUserIDs: []string{member.UserID}, RequestID: "topics-create-room"}
	for _, actor := range []project.Actor{member, platform} {
		if _, err := service.CreateChat(ctx, actor, p.ID, request); !errors.Is(err, project.ErrForbidden) {
			t.Fatalf("topic creation without project administrator role: %v", err)
		}
	}
	invalidMember := request
	invalidMember.MemberUserIDs = []string{platform.UserID}
	if _, err := service.CreateChat(ctx, admin, p.ID, invalidMember); !errors.Is(err, project.ErrNotFound) {
		t.Fatalf("topic with a person outside the project: %v", err)
	}
	room, err := service.CreateChat(ctx, admin, p.ID, request)
	if err != nil {
		t.Fatal(err)
	}
	list, err := service.ListChats(ctx, excluded, p.ID)
	if err != nil || list.CanCreate || len(list.Items) != 1 || !list.Items[0].IsGeneral {
		t.Fatalf("excluded project's topics: %+v, %v", list, err)
	}
	common := list.Items[0]
	if err := service.RemoveChatMember(ctx, admin, p.ID, common.ID, member.UserID, "topics-remove-general"); !errors.Is(err, project.ErrConflict) {
		t.Fatalf("remove project member from general chat: %v", err)
	}
	if _, err := service.ListContextChat(ctx, platform, p.ID, room.ID, 10, ""); err != nil {
		t.Fatalf("platform administrator viewing another project: %v", err)
	}

	photoID := uuid.NewString()
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2GQAAAAASUVORK5CYII=")
	if err != nil {
		t.Fatal(err)
	}
	upload, err := chatimage.PrepareUpload(photoID, "План.png", bytes.NewReader(png))
	if err != nil {
		t.Fatal(err)
	}
	send := project.CreateChatMessageRequest{Photo: &upload, ClientMessageID: uuid.NewString(), RequestID: "topics-photo-message"}
	type result struct {
		message project.ChatMessage
		err     error
	}
	results := make(chan result, 2)
	start := make(chan struct{})
	for range 2 {
		go func(request project.CreateChatMessageRequest) {
			<-start
			message, err := service.SendContextChatMessage(ctx, admin, p.ID, room.ID, request)
			results <- result{message, err}
		}(send)
	}
	close(start)
	first, second := <-results, <-results
	root := first.message
	if first.err != nil || root.ImageID == nil || *root.ImageID != photoID || root.Body != "" {
		t.Fatalf("photo-only message: %+v, %v", root, first.err)
	}
	if second.err != nil || second.message.ID != root.ID {
		t.Fatalf("concurrent photo replay: %+v, %v", second.message, second.err)
	}
	send.Body = "Другой текст при повторе"
	orphan := upload
	orphan.ID = uuid.NewString()
	send.Photo = &orphan
	if _, err := service.SendContextChatMessage(ctx, admin, p.ID, room.ID, send); !errors.Is(err, project.ErrConflict) {
		t.Fatalf("photo replay conflict: %v", err)
	}
	var orphanCount int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM chat_images WHERE id=$1", orphan.ID).Scan(&orphanCount); err != nil || orphanCount != 0 {
		t.Fatalf("photo upload rolled back with conflicting send: %d, %v", orphanCount, err)
	}
	reply := project.CreateChatMessageRequest{Body: "Подходит", ClientMessageID: uuid.NewString(), RequestID: "topics-photo-reply", ReplyToImageID: &photoID}
	if _, err := service.SendContextChatMessage(ctx, member, p.ID, common.ID, reply); !errors.Is(err, project.ErrNotFound) {
		t.Fatalf("reply in another chat: %v", err)
	}
	if _, err := service.ListChatView(ctx, excluded, p.ID, room.ID, 10, "", &photoID, false); !errors.Is(err, project.ErrNotFound) {
		t.Fatalf("direct photo discussion without membership: %v", err)
	}
	if _, err := service.ListChatView(ctx, member, p.ID, common.ID, 10, "", &photoID, false); !errors.Is(err, project.ErrNotFound) {
		t.Fatalf("photo from another chat with two memberships: %v", err)
	}
	replyMessage, err := service.SendContextChatMessage(ctx, member, p.ID, room.ID, reply)
	if err != nil {
		t.Fatal(err)
	}
	if replay, err := service.SendContextChatMessage(ctx, member, p.ID, room.ID, reply); err != nil || replay.ID != replyMessage.ID {
		t.Fatalf("photo reply replay: %+v, %v", replay, err)
	}
	thread, err := service.ListChatView(ctx, member, p.ID, room.ID, 10, "", &photoID, false)
	if err != nil || thread.ThreadPhoto == nil || thread.ThreadPhoto.ID != photoID || len(thread.Messages) != 1 || thread.Messages[0].ID != replyMessage.ID {
		t.Fatalf("photo discussion page: %+v, %v", thread, err)
	}
	timeline, err := service.ListContextChat(ctx, member, p.ID, room.ID, 10, "")
	if err != nil || len(timeline.Messages) != 1 || timeline.Messages[0].ReplyCount != 1 || timeline.Messages[0].ImageCanDelete {
		t.Fatalf("timeline and reply count: %+v, %v", timeline, err)
	}
	var href string
	if err := pool.QueryRow(ctx, "SELECT href FROM account_notifications WHERE event_id=$1 AND recipient_user_id=$2", replyMessage.ID, admin.UserID).Scan(&href); err != nil || !strings.HasSuffix(href, "/chat/"+room.ID+"?photo="+photoID) {
		t.Fatalf("photo reply notification href: %q, %v", href, err)
	}
	if err := service.PinChatMessage(ctx, member, p.ID, room.ID, root.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := service.PinChatMessage(ctx, member, p.ID, room.ID, root.ID, true); err != nil {
		t.Fatalf("repeat pin: %v", err)
	}
	if err := service.PinChatMessage(ctx, member, p.ID, room.ID, replyMessage.ID, true); !errors.Is(err, project.ErrNotFound) {
		t.Fatalf("pinning a reply inside a photo discussion: %v", err)
	}
	if err := service.PinChatMessage(ctx, excluded, p.ID, room.ID, root.ID, false); !errors.Is(err, project.ErrNotFound) {
		t.Fatalf("pin directly without chat membership: %v", err)
	}
	if _, err := service.AddChatMember(ctx, admin, p.ID, room.ID, excluded.UserID, "topics-invite-member"); err != nil {
		t.Fatal(err)
	}
	if err := service.PinChatMessage(ctx, excluded, p.ID, room.ID, root.ID, false); !errors.Is(err, project.ErrForbidden) {
		t.Fatalf("participant attempting to remove another participant's pin: %v", err)
	}
	pins, err := service.ListChatView(ctx, member, p.ID, room.ID, 10, "", nil, true)
	if err != nil || len(pins.Messages) != 1 || pins.Messages[0].PinnedAt == nil || *pins.Messages[0].PinnedBy != member.UserID {
		t.Fatalf("pins: %+v, %v", pins, err)
	}
	timeline, err = service.ListContextChat(ctx, member, p.ID, room.ID, 10, "")
	if err != nil || timeline.LatestPin == nil || timeline.LatestPin.ID != root.ID {
		t.Fatalf("latest pin in timeline: %+v, %v", timeline.LatestPin, err)
	}
	if err := service.PinChatMessage(ctx, admin, p.ID, room.ID, root.ID, false); err != nil {
		t.Fatalf("moderator unpin: %v", err)
	}
	if err := chatimage.NewService(store).Delete(ctx, chatimage.Access{ProjectID: p.ID, ChatID: room.ID, UserID: admin.UserID}, photoID); err != nil {
		t.Fatal(err)
	}
	thread, err = service.ListChatView(ctx, member, p.ID, room.ID, 10, "", &photoID, false)
	if err != nil || thread.ThreadPhoto == nil || !thread.ThreadPhoto.Deleted || len(thread.Messages) != 1 {
		t.Fatalf("discussion preserved after photo deletion: %+v, %v", thread, err)
	}
	projects, err := service.List(ctx, project.ListRequest{Actor: member, ChatUnread: true})
	if err != nil || len(projects.Items) != 1 || projects.Items[0].ChatUnreadCount == nil || *projects.Items[0].ChatUnreadCount != 1 {
		t.Fatalf("only visible top-level messages counted: %+v, %v", projects, err)
	}
	if err := service.RemoveChatMember(ctx, admin, p.ID, room.ID, member.UserID, "topics-revoke-access"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.ListChatView(ctx, member, p.ID, room.ID, 10, "", &photoID, false); !errors.Is(err, project.ErrNotFound) {
		t.Fatalf("previous discussion URL after membership revoked: %v", err)
	}
}

func TestProjectTopicsUpgradePreservesPrivateHistoryAndExistingPhotos(t *testing.T) {
	ctx := context.Background()
	pool := newMigrationSchemaPool(t, "project_topics_upgrade")
	upgrade := prepareLegacyProjectChatSchema(t, pool)
	owner := seedCollaborationUser(t, pool, "upgrade.owner", "Организатор", nil)
	newMember := seedCollaborationUser(t, pool, "upgrade.member", "Участник", nil)
	projectID, general, private := uuid.NewString(), uuid.NewString(), uuid.NewString()
	documentID, documentChatID := uuid.NewString(), uuid.NewString()
	if _, err := pool.Exec(ctx, `
		INSERT INTO projects(id,name,type,status,currency_code,created_by_user_id,created_at)
		VALUES($1,'Проект до обновления','interior_design','draft','RUB',$2,'2026-10-10')
	`, projectID, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO project_memberships(project_id,user_id,project_role) VALUES($1,$2,'project_admin'),($1,$3,'executor')
	`, projectID, owner, newMember); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO chats(id,project_id,kind,name,created_by_user_id,created_at)
		VALUES($1,$3,'project','Переименованный общий',$4,'2026-10-10'),
		      ($2,$3,'project','Частная история',$4,'2026-10-11')
	`, general, private, projectID, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO project_documents(id,project_id,name,media_type,size_bytes,content,uploaded_by_user_id)
		VALUES($1,$2,'Старый план.pdf','application/pdf',3,convert_to('pdf','UTF8'),$3)
	`, documentID, projectID, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO chats(id,project_id,kind,name,context_type,context_id,created_by_user_id,created_at)
		VALUES($1,$2,'context','Обсуждение плана','document',$3,$4,'2026-10-11')
	`, documentChatID, projectID, documentID, owner); err != nil {
		t.Fatal(err)
	}
	readAt := time.Date(2026, 10, 12, 12, 0, 0, 0, time.UTC)
	if _, err := pool.Exec(ctx, `
		INSERT INTO chat_memberships(chat_id,project_id,user_id,added_by_user_id,joined_at,last_read_at)
		VALUES($1,$4,$5,$5,'2026-10-10',$7),($1,$4,$6,$5,'2026-10-10',$7),
		      ($2,$4,$5,$5,'2026-10-11',$7),($3,$4,$5,$5,'2026-10-11',$7)
	`, general, private, documentChatID, projectID, owner, newMember, readAt); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO chat_messages(chat_id,project_id,author_user_id,client_message_id,body) VALUES($1,$2,$3,$4,'Сообщение до обновления')
	`, private, projectID, owner, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2GQAAAAASUVORK5CYII=")
	if err != nil {
		t.Fatal(err)
	}
	photoID := uuid.NewString()
	store := NewPostgres(pool)
	images := chatimage.NewService(store)
	if _, err := images.Upload(ctx, chatimage.Access{ProjectID: projectID, ChatID: private, UserID: owner}, photoID, "Старое фото.png", bytes.NewReader(png)); err != nil {
		t.Fatal(err)
	}
	applyMigrationPaths(t, pool, upgrade)
	topics, err := store.ListProjectChats(ctx, project.Actor{UserID: newMember}, projectID)
	if err != nil || len(topics.Items) != 1 || topics.Items[0].ID != general || !topics.Items[0].IsGeneral || topics.Items[0].Name != "Переименованный общий" {
		t.Fatalf("legacy access after upgrade: %+v, %v", topics, err)
	}
	var migratedReadAt time.Time
	if err := pool.QueryRow(ctx, `SELECT last_read_at FROM chat_memberships WHERE chat_id=$1 AND user_id=$2`, general, newMember).Scan(&migratedReadAt); err != nil || !migratedReadAt.Equal(readAt) {
		t.Fatalf("original general chat keeps the participant's read position: %s, %v", migratedReadAt, err)
	}
	documentHistory, err := store.ListProjectContextChat(ctx, project.ChatQuery{Actor: project.Actor{UserID: owner}, ProjectID: projectID, ChatID: documentChatID, PageSize: 10})
	if err != nil || documentHistory.Context == nil || documentHistory.Context.ContextID != documentID || documentHistory.Context.ContextTitle != "Старый план.pdf" {
		t.Fatalf("legacy document chat opens by its original ID: %+v, %v", documentHistory, err)
	}
	base := project.ChatQuery{Actor: project.Actor{UserID: owner}, ProjectID: projectID, ChatID: private, PageSize: 10}
	history, err := store.ListProjectContextChat(ctx, base)
	if err != nil || len(history.Messages) != 1 || history.Messages[0].Body != "Сообщение до обновления" {
		t.Fatalf("legacy history after upgrade: %+v, %v", history, err)
	}
	base.PhotoThread = &photoID
	discussion, err := store.ListProjectContextChat(ctx, base)
	if err != nil || discussion.ThreadPhoto == nil || discussion.ThreadPhoto.Name != "Старое фото.png" {
		t.Fatalf("legacy photo opens its discussion: %+v, %v", discussion, err)
	}
}

func TestProjectTopicsUpgradeKeepsRestrictedOriginalChatPrivate(t *testing.T) {
	ctx := context.Background()
	pool := newMigrationSchemaPool(t, "project_topics_restricted")
	upgrade := prepareLegacyProjectChatSchema(t, pool)
	owner := seedCollaborationUser(t, pool, "restricted.owner", "Администратор", nil)
	excluded := seedCollaborationUser(t, pool, "restricted.excluded", "Участник", nil)
	projectID, oldChatID, messageID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	if _, err := pool.Exec(ctx, `
		INSERT INTO projects(id,name,type,status,currency_code,created_by_user_id,created_at)
		VALUES($1,'Проект со старым чатом','interior_design','draft','RUB',$2,'2026-10-10')
	`, projectID, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO project_memberships(project_id,user_id,project_role)
		VALUES($1,$2,'project_admin'),($1,$3,'executor')
	`, projectID, owner, excluded); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO chats(id,project_id,kind,name,created_by_user_id,created_at)
		VALUES($1,$2,'project','Общий чат проекта',$3,'2026-10-10')
	`, oldChatID, projectID, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO chat_memberships(chat_id,project_id,user_id,added_by_user_id,removed_at,removed_by_user_id)
		VALUES($1,$2,$3,$3,NULL,NULL),($1,$2,$4,$3,'2026-10-11',$3)
	`, oldChatID, projectID, owner, excluded); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO chat_messages(id,chat_id,project_id,author_user_id,client_message_id,body)
		VALUES($1,$2,$3,$4,$5,'Закрытая переписка до обновления')
	`, messageID, oldChatID, projectID, owner, uuid.NewString()); err != nil {
		t.Fatal(err)
	}

	applyMigrationPaths(t, pool, upgrade)
	store := NewPostgres(pool)
	excludedActor := project.Actor{UserID: excluded}
	oldPage := project.ChatQuery{Actor: excludedActor, ProjectID: projectID, ChatID: oldChatID, PageSize: 10}
	if _, err := store.ListProjectContextChat(ctx, oldPage); !errors.Is(err, project.ErrNotFound) {
		t.Fatalf("removed participant accessing the old chat URL: %v", err)
	}
	topics, err := store.ListProjectChats(ctx, excludedActor, projectID)
	if err != nil || len(topics.Items) != 1 || !topics.Items[0].IsGeneral || topics.Items[0].ID == oldChatID {
		t.Fatalf("removed participant should see only a new general topic: %+v, %v", topics, err)
	}
	newPage, err := store.ListProjectContextChat(ctx, project.ChatQuery{Actor: excludedActor, ProjectID: projectID, ChatID: topics.Items[0].ID, PageSize: 10})
	if err != nil || len(newPage.Messages) != 0 {
		t.Fatalf("new general topic starts without the restricted history: %+v, %v", newPage, err)
	}
	oldPage.Actor.UserID = owner
	history, err := store.ListProjectContextChat(ctx, oldPage)
	if err != nil || len(history.Messages) != 1 || history.Messages[0].ID != messageID {
		t.Fatalf("the original chat URL and history remain available to its participant: %+v, %v", history, err)
	}
}

func prepareLegacyProjectChatSchema(t *testing.T, pool *pgxpool.Pool) []string {
	t.Helper()
	paths := migrationPaths(t)
	upgradeStart := slices.IndexFunc(paths, func(path string) bool {
		return filepath.Base(path) == "023_add_project_chat_topics_and_photo_threads.sql"
	})
	if upgradeStart < 0 {
		t.Fatal("project chat topic migration is missing")
	}
	applyMigrationPaths(t, pool, paths[:upgradeStart])
	return paths[upgradeStart:]
}
