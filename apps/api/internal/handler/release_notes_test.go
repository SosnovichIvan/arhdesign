package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/SosnovichIvan/arhdesign/apps/api/internal/account"
	accountgenerated "github.com/SosnovichIvan/arhdesign/apps/api/internal/accountapi/generated"
)

func TestReleaseNotesRequireAnAuthenticatedAccount(t *testing.T) {
	store := &endpointAccountStore{accessFound: true, accessAccount: account.AccountView{Status: "active"}}
	endpoint := accountEndpointForTest(t, store)
	mux := accountgenerated.HandlerWithOptions(endpoint, accountgenerated.StdHTTPServerOptions{BaseURL: "/api"})
	request := httptest.NewRequest(http.MethodGet, "/api/v1/release-notes", nil)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized || strings.Contains(response.Body.String(), "Артемий") {
		t.Fatalf("anonymous request status = %d", response.Code)
	}

	request.AddCookie(&http.Cookie{Name: "__Host-arhdesign_session", Value: strings.Repeat("s", 43)})
	response = httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	var notes []accountgenerated.ReleaseNote
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "private, no-store" || len(response.Header().Get("X-Release-Notes-Revision")) != 64 || json.Unmarshal(response.Body.Bytes(), &notes) != nil {
		t.Fatalf("release notes response status = %d", response.Code)
	}
	if len(notes) < 5 || notes[0].Version != "1.0.23" || len(notes[0].Added) != 2 || len(notes[0].Fixed) == 0 || notes[0].Fixed[0].Source != "Обратная связь пользователей" {
		t.Fatal("expected the latest release with its improvements and fixes")
	}
	if notes[1].Version != "1.0.22" || notes[2].Version != "1.0.21" || notes[3].Version != "1.0.20" || notes[4].Version != "1.0.19" || len(notes[4].Fixed) < 2 || notes[4].Fixed[0].Source != "Артемий (@Artemy)" || notes[4].Fixed[1].Source != "Артемий (@Artemy)" {
		t.Fatal("expected a versioned, attributed release note")
	}
}
