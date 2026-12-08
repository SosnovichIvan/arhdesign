package handler

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/SosnovichIvan/arhdesign/apps/api/internal/account"
	"github.com/SosnovichIvan/arhdesign/apps/api/internal/notification"
)

type TelegramAccountAuth interface {
	BeginTelegramConfirmation(context.Context, int64, string) error
	TelegramConfirmationStep(context.Context, int64) (string, error)
	TelegramProfileConnected(context.Context, int64) (bool, error)
	SubmitTelegramLogin(context.Context, int64, string) error
	CompleteTelegramConfirmation(context.Context, int64, int64, string, string, string) error
}

type TelegramMessageDeleter interface {
	DeleteMessage(context.Context, int64, int64) error
}

type TelegramWebhook struct {
	secret       string
	conversation *TelegramConversation
}

type TelegramConversation struct {
	accounts TelegramAccountAuth
	deleter  TelegramMessageDeleter
}

const (
	telegramConfirmAction = "Подтвердить профиль"
	telegramSupportAction = "Техподдержка"
	telegramSwitchAction  = "Сменить профиль"
	telegramSupportText   = "Чтобы отправить обращение, войдите на https://designer-svetlana.ru/account и нажмите «Обратная связь» в шапке. Сообщение получит технический администратор."
)

func NewTelegramConversation(accounts TelegramAccountAuth, deleter TelegramMessageDeleter) *TelegramConversation {
	return &TelegramConversation{accounts: accounts, deleter: deleter}
}

func NewTelegramWebhook(secret string, accounts TelegramAccountAuth, deleter TelegramMessageDeleter) *TelegramWebhook {
	return NewTelegramWebhookWithConversation(secret, NewTelegramConversation(accounts, deleter))
}

func NewTelegramWebhookWithConversation(secret string, conversation *TelegramConversation) *TelegramWebhook {
	return &TelegramWebhook{secret: secret, conversation: conversation}
}

func (endpoint *TelegramWebhook) ServeHTTP(writer http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodPost {
		writer.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if endpoint.secret == "" || subtle.ConstantTimeCompare([]byte(request.Header.Get("X-Telegram-Bot-Api-Secret-Token")), []byte(endpoint.secret)) != 1 {
		writer.WriteHeader(http.StatusUnauthorized)
		return
	}
	var update notification.TelegramUpdate
	if json.NewDecoder(request.Body).Decode(&update) != nil || update.Message == nil || update.Message.Chat.Type != "private" {
		writer.WriteHeader(http.StatusOK)
		return
	}
	reply := endpoint.conversation.ProcessTelegramUpdate(request.Context(), update)
	if reply.Text == "" {
		writer.WriteHeader(http.StatusOK)
		return
	}
	writeTelegramWebhookReply(writer, reply)
}

func (endpoint *TelegramConversation) ProcessTelegramUpdate(ctx context.Context, update notification.TelegramUpdate) notification.TelegramReply {
	if update.Message == nil || update.Message.Chat.Type != "private" {
		return notification.TelegramReply{}
	}
	message := update.Message
	text := strings.TrimSpace(message.Text)
	requestID := fmt.Sprintf("telegram-%d-%d", message.Chat.ID, message.MessageID)
	reply := func(text string, actions ...string) notification.TelegramReply {
		return notification.TelegramReply{ChatID: message.Chat.ID, Text: text, Actions: actions}
	}

	switch text {
	case "/help", "/support", "/start support", telegramSupportAction:
		return reply(telegramSupportText, telegramSupportAction)
	case "/start", "/menu":
		welcome := "Добро пожаловать"
		if firstName := telegramFirstName(message.From.FirstName); firstName != "" {
			welcome += " " + firstName
		}
		welcome += "\n\nЭто бот личного кабинета Светланы Полисмаковой.\n\n" + telegramSupportText
		if endpoint.accounts == nil {
			return reply(welcome, telegramSupportAction)
		}
		connected, err := endpoint.accounts.TelegramProfileConnected(ctx, message.Chat.ID)
		if err != nil {
			return reply(welcome+"\n\nСтатус привязки сейчас недоступен. Попробуйте открыть меню позже.", telegramSupportAction)
		}
		if connected {
			return reply(welcome+"\n\nTelegram уже привязан к активному профилю.", telegramSupportAction, telegramSwitchAction)
		}
		return reply(welcome, telegramConfirmAction, telegramSupportAction)
	case "/start register", "/start confirm", telegramConfirmAction, "/confirm", telegramSwitchAction, "/switch":
		if endpoint.accounts != nil && (text == telegramConfirmAction || text == "/confirm") {
			connected, err := endpoint.accounts.TelegramProfileConnected(ctx, message.Chat.ID)
			if err != nil {
				return reply("Статус привязки сейчас недоступен. Попробуйте позже.", telegramSupportAction)
			}
			if connected {
				return reply("Telegram уже привязан к активному профилю.\n\n"+telegramSupportText, telegramSupportAction, telegramSwitchAction)
			}
		}
		if endpoint.accounts == nil || endpoint.accounts.BeginTelegramConfirmation(ctx, message.Chat.ID, requestID) != nil {
			return reply("Не удалось начать подтверждение. Попробуйте позже.", telegramSupportAction)
		}
		if text == telegramSwitchAction || text == "/switch" {
			return reply("Введите логин профиля, который хотите подключить на designer-svetlana.ru. После проверки пароля Telegram будет привязан к этому профилю вместо предыдущего.")
		}
		return reply("Введите логин профиля на designer-svetlana.ru:")
	}
	if endpoint.accounts == nil {
		return reply("Сервис подтверждения временно недоступен.\n\n"+telegramSupportText, telegramSupportAction)
	}
	step, err := endpoint.accounts.TelegramConfirmationStep(ctx, message.Chat.ID)
	if errors.Is(err, account.ErrInvalidToken) {
		return reply(telegramSupportText+"\n\nЕсли вы начали подтверждение профиля, но сессия истекла, используйте /confirm.", telegramSupportAction)
	}
	if err != nil {
		return reply("Сервис подтверждения временно недоступен.\n\n"+telegramSupportText, telegramSupportAction)
	}
	switch step {
	case "awaiting_login":
		if err := endpoint.accounts.SubmitTelegramLogin(ctx, message.Chat.ID, text); err != nil {
			return reply("Сессия подтверждения истекла. Запустите подтверждение снова.", telegramConfirmAction, telegramSupportAction)
		}
		return reply("Введите пароль. Сообщение с паролем будет удалено сразу после проверки:")
	case "awaiting_password":
		if endpoint.deleter != nil {
			_ = endpoint.deleter.DeleteMessage(ctx, message.Chat.ID, message.MessageID)
		}
		err := endpoint.accounts.CompleteTelegramConfirmation(ctx, message.Chat.ID, message.MessageID, message.From.Username, text, requestID)
		if err == nil {
			return reply("Профиль подтверждён. Telegram привязан к профилю, в который вы вошли.", telegramSupportAction, telegramSwitchAction)
		}
		var limited account.RateLimitError
		if errors.As(err, &limited) {
			return reply("Слишком много попыток. Повторите позже.", telegramConfirmAction, telegramSupportAction)
		}
		return reply("Не удалось подтвердить профиль. Проверьте логин и пароль и начните заново.", telegramConfirmAction, telegramSupportAction)
	default:
		return reply("Сессия подтверждения недоступна. Запустите подтверждение снова.", telegramConfirmAction, telegramSupportAction)
	}
}

func telegramFirstName(value string) string {
	value = strings.TrimSpace(value)
	if value == "" || len([]rune(value)) > 64 || strings.ContainsAny(value, "\r\n\t") {
		return ""
	}
	return value
}

func writeTelegramWebhookReply(writer http.ResponseWriter, reply notification.TelegramReply) {
	payload := map[string]any{"method": "sendMessage", "chat_id": reply.ChatID, "text": reply.Text}
	if len(reply.Actions) > 0 {
		keyboard := notification.TelegramReplyKeyboard(reply.Actions)
		keyboard["is_persistent"] = true
		payload["reply_markup"] = keyboard
	}
	writer.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(writer).Encode(payload)
}
