package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/SosnovichIvan/arhdesign/apps/api/internal/account"
)

type telegramAccountAuthFake struct {
	step                      string
	beginErr, stepErr         error
	connectedErr              error
	connected                 bool
	submitErr, completeErr    error
	beginChat, submitChat     int64
	completeChat, completeMsg int64
	login, username, password string
}

func (service *telegramAccountAuthFake) BeginTelegramConfirmation(_ context.Context, chatID int64, _ string) error {
	service.beginChat = chatID
	service.step = "awaiting_login"
	return service.beginErr
}
func (service *telegramAccountAuthFake) TelegramConfirmationStep(context.Context, int64) (string, error) {
	return service.step, service.stepErr
}
func (service *telegramAccountAuthFake) TelegramProfileConnected(context.Context, int64) (bool, error) {
	return service.connected, service.connectedErr
}
func (service *telegramAccountAuthFake) SubmitTelegramLogin(_ context.Context, chatID int64, login string) error {
	service.submitChat, service.login = chatID, login
	service.step = "awaiting_password"
	return service.submitErr
}
func (service *telegramAccountAuthFake) CompleteTelegramConfirmation(_ context.Context, chatID, messageID int64, username, password, _ string) error {
	service.completeChat, service.completeMsg = chatID, messageID
	service.username, service.password = username, password
	return service.completeErr
}

type telegramDeleterFake struct{ chatID, messageID int64 }

func (deleter *telegramDeleterFake) DeleteMessage(_ context.Context, chatID, messageID int64) error {
	deleter.chatID, deleter.messageID = chatID, messageID
	return nil
}

func telegramRequest(body string) *http.Request {
	request := httptest.NewRequest(http.MethodPost, "/api/telegram/webhook", strings.NewReader(body))
	request.Header.Set("X-Telegram-Bot-Api-Secret-Token", "webhook-secret")
	return request
}

func telegramResponse(t *testing.T, response *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	return payload
}

func TestTelegramConfirmationDialogRunsInsidePrivateBotAndDeletesPassword(t *testing.T) {
	accounts := &telegramAccountAuthFake{}
	deleter := &telegramDeleterFake{}
	endpoint := NewTelegramWebhook("webhook-secret", accounts, deleter)

	start := httptest.NewRecorder()
	endpoint.ServeHTTP(start, telegramRequest(`{"update_id":1,"message":{"message_id":10,"text":"/start register","chat":{"id":7,"type":"private"},"from":{"username":"sveta"}}}`))
	if start.Code != http.StatusOK || accounts.beginChat != 7 || !strings.Contains(telegramResponse(t, start)["text"].(string), "Введите логин") {
		t.Fatalf("start status=%d chat=%d body=%s", start.Code, accounts.beginChat, start.Body.String())
	}

	login := httptest.NewRecorder()
	endpoint.ServeHTTP(login, telegramRequest(`{"update_id":2,"message":{"message_id":11,"text":"sveta.design","chat":{"id":7,"type":"private"},"from":{"username":"sveta"}}}`))
	if accounts.login != "sveta.design" || !strings.Contains(telegramResponse(t, login)["text"].(string), "Введите пароль") {
		t.Fatalf("login=%q body=%s", accounts.login, login.Body.String())
	}

	password := httptest.NewRecorder()
	endpoint.ServeHTTP(password, telegramRequest(`{"update_id":3,"message":{"message_id":12,"text":"secret-password","chat":{"id":7,"type":"private"},"from":{"username":"sveta"}}}`))
	if accounts.password != "secret-password" || accounts.completeChat != 7 || accounts.completeMsg != 12 {
		t.Fatalf("complete chat=%d message=%d password=%q", accounts.completeChat, accounts.completeMsg, accounts.password)
	}
	if deleter.chatID != 7 || deleter.messageID != 12 {
		t.Fatalf("password message was not deleted: %#v", deleter)
	}
	if !strings.Contains(telegramResponse(t, password)["text"].(string), "Профиль подтверждён") {
		t.Fatalf("success text missing: %s", password.Body.String())
	}
	if strings.Contains(password.Body.String(), "secret-password") {
		t.Fatalf("credential was echoed into the Telegram response: %s", password.Body.String())
	}
}

func TestTelegramPasswordIsDeletedOnInvalidCredentials(t *testing.T) {
	accounts := &telegramAccountAuthFake{step: "awaiting_password", completeErr: errors.New("invalid credentials")}
	deleter := &telegramDeleterFake{}
	endpoint := NewTelegramWebhook("webhook-secret", accounts, deleter)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, telegramRequest(`{"update_id":4,"message":{"message_id":19,"text":"wrong","chat":{"id":8,"type":"private"},"from":{}}}`))
	if deleter.messageID != 19 || !strings.Contains(telegramResponse(t, response)["text"].(string), "Не удалось подтвердить") {
		t.Fatalf("delete=%#v body=%s", deleter, response.Body.String())
	}
}

func TestTelegramStartWelcomeAndSecurityBoundary(t *testing.T) {
	endpoint := NewTelegramWebhook("webhook-secret", &telegramAccountAuthFake{}, &telegramDeleterFake{})
	welcome := httptest.NewRecorder()
	endpoint.ServeHTTP(welcome, telegramRequest(`{"update_id":5,"message":{"message_id":20,"text":"/start","chat":{"id":9,"type":"private"},"from":{"first_name":"Иван"}}}`))
	payload := telegramResponse(t, welcome)
	if !strings.Contains(payload["text"].(string), "Добро пожаловать Иван") || !strings.Contains(payload["text"].(string), "бот личного кабинета") {
		t.Fatalf("welcome text missing: %#v", payload)
	}

	withoutName := httptest.NewRecorder()
	endpoint.ServeHTTP(withoutName, telegramRequest(`{"update_id":51,"message":{"message_id":201,"text":"/menu","chat":{"id":9,"type":"private"},"from":{"first_name":"Иван\nПлохой ввод"}}}`))
	if text := telegramResponse(t, withoutName)["text"].(string); strings.Contains(text, "Иван") || !strings.HasPrefix(text, "Добро пожаловать\n") {
		t.Fatalf("unsafe first name must not be reflected: %q", text)
	}

	badSecret := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/telegram/webhook", strings.NewReader(`{}`))
	endpoint.ServeHTTP(badSecret, request)
	if badSecret.Code != http.StatusUnauthorized {
		t.Fatalf("bad secret status=%d", badSecret.Code)
	}

	group := httptest.NewRecorder()
	endpoint.ServeHTTP(group, telegramRequest(`{"update_id":6,"message":{"message_id":21,"text":"/start register","chat":{"id":-10,"type":"group"},"from":{}}}`))
	if group.Code != http.StatusOK || group.Body.Len() != 0 {
		t.Fatalf("group update must be ignored, status=%d body=%s", group.Code, group.Body.String())
	}

	wrongMethod := httptest.NewRecorder()
	endpoint.ServeHTTP(wrongMethod, httptest.NewRequest(http.MethodGet, "/api/telegram/webhook", nil))
	if wrongMethod.Code != http.StatusMethodNotAllowed {
		t.Fatalf("wrong method status=%d", wrongMethod.Code)
	}

	malformed := httptest.NewRecorder()
	endpoint.ServeHTTP(malformed, telegramRequest(`{`))
	if malformed.Code != http.StatusOK || malformed.Body.Len() != 0 {
		t.Fatalf("malformed update status=%d body=%s", malformed.Code, malformed.Body.String())
	}
}

func TestTelegramDialogFailureResponses(t *testing.T) {
	message := func(text string, id int) *http.Request {
		return telegramRequest(`{"message":{"message_id":` + fmt.Sprint(id) + `,"text":"` + text + `","chat":{"id":77,"type":"private"},"from":{}}}`)
	}
	tests := []struct {
		name, text, expected string
		accounts             *telegramAccountAuthFake
	}{
		{"start failure", "/start register", "Не удалось начать", &telegramAccountAuthFake{beginErr: errors.New("unavailable")}},
		{"expired", "value", "сессия истекла", &telegramAccountAuthFake{stepErr: account.ErrInvalidToken}},
		{"step lookup failure", "value", "временно недоступен", &telegramAccountAuthFake{stepErr: errors.New("unavailable")}},
		{"login failure", "sveta.design", "Сессия подтверждения истекла", &telegramAccountAuthFake{step: "awaiting_login", submitErr: errors.New("expired")}},
		{"rate limit", "password", "Слишком много попыток", &telegramAccountAuthFake{step: "awaiting_password", completeErr: account.RateLimitError{RetryAfter: time.Minute}}},
		{"unknown state", "value", "Сессия подтверждения недоступна", &telegramAccountAuthFake{step: "unexpected"}},
	}
	for index, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			response := httptest.NewRecorder()
			NewTelegramWebhook("webhook-secret", test.accounts, nil).ServeHTTP(response, message(test.text, 30+index))
			if !strings.Contains(telegramResponse(t, response)["text"].(string), test.expected) {
				t.Fatalf("body=%s", response.Body.String())
			}
		})
	}

	for _, input := range []string{"/start confirm", "Подтвердить профиль", "/confirm"} {
		response := httptest.NewRecorder()
		accounts := &telegramAccountAuthFake{}
		NewTelegramWebhook("webhook-secret", accounts, nil).ServeHTTP(response, message(input, 50))
		if accounts.beginChat != 77 {
			t.Fatalf("legacy start %q did not begin confirmation", input)
		}
	}

	nilService := httptest.NewRecorder()
	NewTelegramWebhook("webhook-secret", nil, nil).ServeHTTP(nilService, message("hello", 60))
	if !strings.Contains(telegramResponse(t, nilService)["text"].(string), "временно недоступен") {
		t.Fatalf("body=%s", nilService.Body.String())
	}
}

func TestTelegramSupportMenuAndConnectedProfile(t *testing.T) {
	for _, test := range []struct {
		command       string
		connected     bool
		connectionErr error
		wantText      string
		wantConfirm   bool
	}{
		{"/start", false, nil, "Обратная связь", true},
		{"/start", true, nil, "уже привязан", false},
		{"/menu", false, errors.New("db unavailable"), "Статус привязки сейчас недоступен", false},
		{"Подтвердить профиль", true, nil, "уже привязан", false},
		{"/confirm", false, errors.New("db unavailable"), "Статус привязки сейчас недоступен", false},
		{"/help", false, nil, "https://designer-svetlana.ru/account", false},
		{"/support", false, nil, "Обратная связь", false},
		{"/start support", false, nil, "Обратная связь", false},
		{"Техподдержка", true, nil, "Обратная связь", false},
	} {
		accounts := &telegramAccountAuthFake{connected: test.connected, connectedErr: test.connectionErr, step: "awaiting_password"}
		response := httptest.NewRecorder()
		NewTelegramWebhook("webhook-secret", accounts, nil).ServeHTTP(response, telegramRequest(fmt.Sprintf(
			`{"message":{"message_id":50,"text":%q,"chat":{"id":77,"type":"private"},"from":{}}}`, test.command,
		)))
		payload := telegramResponse(t, response)
		if !strings.Contains(payload["text"].(string), test.wantText) || accounts.beginChat != 0 || accounts.completeChat != 0 {
			t.Fatalf("%q entered the wrong flow: %s", test.command, response.Body.String())
		}
		keyboard, _ := json.Marshal(payload["reply_markup"])
		if !strings.Contains(string(keyboard), "Техподдержка") || strings.Contains(string(keyboard), "Подтвердить профиль") != test.wantConfirm {
			t.Fatalf("%q keyboard: %s", test.command, keyboard)
		}
		wantSwitch := test.connected && (test.command == "/start" || test.command == "Подтвердить профиль")
		if strings.Contains(string(keyboard), "Сменить профиль") != wantSwitch {
			t.Fatalf("%q profile switch availability: %s", test.command, keyboard)
		}
	}
	response := httptest.NewRecorder()
	NewTelegramWebhook("webhook-secret", nil, nil).ServeHTTP(response, telegramRequest(`{"message":{"message_id":50,"text":"/start","chat":{"id":77,"type":"private"}}}`))
	if !strings.Contains(response.Body.String(), "Техподдержка") {
		t.Fatalf("support unavailable with account feature disabled: %s", response.Body.String())
	}
}

func TestTelegramSwitchStartsExplicitConfirmationForConnectedChat(t *testing.T) {
	for _, command := range []string{"Сменить профиль", "/switch"} {
		accounts := &telegramAccountAuthFake{connected: true, step: "awaiting_password"}
		response := httptest.NewRecorder()
		NewTelegramWebhook("webhook-secret", accounts, nil).ServeHTTP(response, telegramRequest(fmt.Sprintf(
			`{"message":{"message_id":50,"text":%q,"chat":{"id":77,"type":"private"},"from":{}}}`, command,
		)))
		text := telegramResponse(t, response)["text"].(string)
		if accounts.beginChat != 77 || accounts.completeChat != 0 || !strings.Contains(text, "вместо предыдущего") {
			t.Fatalf("%q should start confirmation and explain the replacement: %s", command, text)
		}
	}
}
