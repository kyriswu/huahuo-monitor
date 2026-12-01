package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	testGrafanaOrigin = "https://grafana.test.example"
	testClientSecret  = "test-only-client-secret-with-32-bytes"
	testFlow          = "RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRA"
	testTicket        = "TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTA"
)

type brokerFixture struct {
	mu           sync.Mutex
	challenge    string
	redeemed     bool
	role         string
	redeemRole   string
	accessStatus int
	accessChecks int
}

func (b *brokerFixture) serveHTTP(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer "+testClientSecret ||
		r.Header.Get("X-Auth-Client") != "huahuo-monitor" || r.Header.Get("X-Auth-Environment") != "test" {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	data := make(map[string]string)
	if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/v1/flows":
		b.challenge = data["challenge"]
		_ = json.NewEncoder(w).Encode(map[string]string{"flow": testFlow})
	case "/v1/redeem":
		proof := sha256.Sum256([]byte(data["verifier"]))
		if b.redeemed || data["ticket"] != testTicket || b.challenge == "" ||
			base64.RawURLEncoding.EncodeToString(proof[:]) != b.challenge {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		b.redeemed = true
		_ = json.NewEncoder(w).Encode(map[string]string{
			"openId": "ou_monitor_user", "tenantKey": "tenant", "name": "监控用户",
			"method": "oauth", "environment": "test", "roleKey": b.redeemRole,
		})
	case "/v1/access":
		b.accessChecks++
		if data["openId"] != "ou_monitor_user" || data["tenantKey"] != "tenant" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if b.accessStatus != 0 {
			w.WriteHeader(b.accessStatus)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"environment": "test", "roleKey": b.role})
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func testGateway(t *testing.T, auth *brokerFixture) (*gateway, string) {
	t.Helper()
	broker := httptest.NewTLSServer(http.HandlerFunc(auth.serveHTTP))
	t.Cleanup(broker.Close)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(r.Header)
	}))
	t.Cleanup(upstream.Close)
	gate, err := newGateway(config{
		publicOrigin: testGrafanaOrigin, upstreamURL: upstream.URL, authURL: broker.URL,
		authPublicOrigin: broker.URL, environment: "test", clientSecret: testClientSecret,
	}, broker.Client(), nil)
	if err != nil {
		t.Fatal(err)
	}
	return gate, broker.URL
}

func request(gate http.Handler, method, path string, cookie *http.Cookie, headers http.Header) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, testGrafanaOrigin+path, nil)
	if headers != nil {
		r.Header = headers.Clone()
	}
	if cookie != nil {
		r.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	gate.ServeHTTP(w, r)
	return w
}

func secureSessionCookie(t *testing.T, result *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	for _, cookie := range result.Result().Cookies() {
		if cookie.Value == "" || cookie.MaxAge < 0 {
			continue
		}
		if !cookie.Secure || !cookie.HttpOnly || cookie.Domain != "" || cookie.Path != "/" || cookie.SameSite != http.SameSiteLaxMode {
			t.Fatalf("insecure flags on %q", cookie.Name)
		}
		return cookie
	}
	t.Fatalf("no active session cookie, got HTTP %d", result.Code)
	return nil
}

func startLogin(t *testing.T, gate *gateway, brokerOrigin string) *http.Cookie {
	t.Helper()
	w := request(gate, http.MethodGet, "/login", nil, nil)
	redirect, err := url.Parse(w.Header().Get("Location"))
	if err != nil || w.Code/100 != 3 || redirect.Scheme+"://"+redirect.Host != brokerOrigin ||
		redirect.Path != "/login" || redirect.Query().Get("flow") != testFlow {
		t.Fatalf("login did not redirect to the broker, got HTTP %d", w.Code)
	}
	return secureSessionCookie(t, w)
}

func TestLoginRequiresBrowserProofAndChecksAccessOnEveryRequest(t *testing.T) {
	auth := &brokerFixture{redeemRole: "viewer", role: "viewer"}
	gate, brokerOrigin := testGateway(t, auth)
	spoofed := http.Header{
		"X-Webauth-User": {"forged-user"}, "X-Webauth-Role": {"Admin"},
		"X-Webauth-Name": {"Forged"}, "Authorization": {"Bearer forged"},
		"Forwarded": {"host=attacker.test;proto=http"},
	}
	if w := request(gate, http.MethodGet, "/api/user", nil, spoofed); w.Code/100 == 2 {
		t.Fatal("request with forged identity bypassed login")
	}
	proof := startLogin(t, gate, brokerOrigin)
	callback := "/auth/callback?ticket=" + testTicket
	if w := request(gate, http.MethodGet, callback, nil, nil); w.Code < 400 {
		t.Fatalf("callback without browser proof got HTTP %d", w.Code)
	}
	forgedProof := *proof
	forgedProof.Value = strings.Repeat("A", 43)
	if w := request(gate, http.MethodGet, callback, &forgedProof, nil); w.Code < 400 {
		t.Fatalf("callback with forged browser proof got HTTP %d", w.Code)
	}
	session := secureSessionCookie(t, request(gate, http.MethodGet, callback, proof, nil))
	if w := request(gate, http.MethodGet, callback, proof, nil); w.Code < 400 {
		t.Fatalf("replayed callback got HTTP %d", w.Code)
	}
	loginDigest := sha256.Sum256([]byte("tenant\x00ou_monitor_user"))
	expectedLogin := "huahuo_" + hex.EncodeToString(loginDigest[:])
	for _, expected := range []struct{ key, grafanaRole string }{{"editor", "Editor"}, {"viewer", "Viewer"}} {
		auth.mu.Lock()
		auth.role = expected.key
		auth.mu.Unlock()
		w := request(gate, http.MethodGet, "/api/user", session, spoofed)
		var upstream http.Header
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &upstream) != nil {
			t.Fatalf("authorized request got HTTP %d", w.Code)
		}
		if upstream.Get("X-Webauth-User") != expectedLogin || upstream.Get("X-Webauth-Role") != expected.grafanaRole ||
			upstream.Get("X-Webauth-Name") != "=E7=9B=91=E6=8E=A7=E7=94=A8=E6=88=B7" ||
			upstream.Get("Authorization") != "" || upstream.Get("Forwarded") != "" || upstream.Get("Cookie") != "" {
			t.Fatal("upstream did not receive only the verified user and role")
		}
	}
	auth.mu.Lock()
	auth.accessStatus = http.StatusForbidden
	checks := auth.accessChecks
	auth.mu.Unlock()
	if w := request(gate, http.MethodGet, "/api/user", session, nil); checks < 2 || w.Code != http.StatusForbidden {
		t.Fatalf("revoked role was not denied, got HTTP %d after %d checks", w.Code, checks)
	}
}

func TestSessionExpiresAndAccessErrorsFailClosed(t *testing.T) {
	auth := &brokerFixture{redeemRole: "viewer", role: "viewer", accessStatus: http.StatusNotFound}
	gate, brokerOrigin := testGateway(t, auth)
	now := time.Now()
	gate.now = func() time.Time { return now }
	proof := startLogin(t, gate, brokerOrigin)
	session := secureSessionCookie(t, request(gate, http.MethodGet, "/auth/callback?ticket="+testTicket, proof, nil))
	if w := request(gate, http.MethodGet, "/api/user", session, nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("request without a working access endpoint got HTTP %d", w.Code)
	}
	if w := request(gate, http.MethodPost, "/api/dashboards/db", session, http.Header{"Origin": {"https://attacker.test"}}); w.Code != http.StatusForbidden {
		t.Fatalf("cross-origin write got HTTP %d", w.Code)
	}
	now = now.Add(sessionLifetime)
	if w := request(gate, http.MethodGet, "/api/user", session, nil); w.Code != http.StatusSeeOther || w.Header().Get("Location") != "/login" {
		t.Fatalf("expired session got HTTP %d", w.Code)
	}
}

func TestLoginRejectsMissingOrUnknownRole(t *testing.T) {
	for _, role := range []string{"", "super-admin"} {
		t.Run(role, func(t *testing.T) {
			gate, brokerOrigin := testGateway(t, &brokerFixture{redeemRole: role, role: role})
			proof := startLogin(t, gate, brokerOrigin)
			w := request(gate, http.MethodGet, "/auth/callback?ticket="+testTicket, proof, nil)
			if w.Code < 400 {
				t.Fatalf("unsupported role got HTTP %d", w.Code)
			}
		})
	}
}

func TestRoleCatalogAuthenticatesBroker(t *testing.T) {
	gate, _ := testGateway(t, &brokerFixture{})
	if w := request(gate, http.MethodGet, "/auth/roles", nil, nil); w.Code/100 == 2 {
		t.Fatal("role catalog accepted a request without broker authentication")
	}
	mac := hmac.New(sha256.New, []byte(testClientSecret))
	mac.Write([]byte("huahuo-auth/role-catalog/v1"))
	headers := make(http.Header)
	headers.Set("Authorization", "Bearer "+base64.RawURLEncoding.EncodeToString(mac.Sum(nil)))
	headers.Set("X-Auth-Client", "huahuo-monitor")
	headers.Set("X-Auth-Environment", "test")
	w := request(gate, http.MethodGet, "/auth/roles", nil, headers)
	var catalog struct{ Roles []struct{ Key string } }
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &catalog) != nil {
		t.Fatalf("broker request got HTTP %d", w.Code)
	}
	roles := make(map[string]bool)
	for _, role := range catalog.Roles {
		roles[role.Key] = true
	}
	if len(roles) != 3 || !roles["viewer"] || !roles["editor"] || !roles["admin"] {
		t.Fatalf("unexpected Grafana catalog %v", roles)
	}
	headers.Set("X-Auth-Environment", "production")
	if w := request(gate, http.MethodGet, "/auth/roles", nil, headers); w.Code/100 == 2 {
		t.Fatal("role catalog accepted the wrong environment")
	}
}

func TestProductionRequiresHTTPSBroker(t *testing.T) {
	cfg := config{
		publicOrigin: "https://grafana.example.com", upstreamURL: "http://grafana.ns-monitoring.svc:3000",
		authURL: "http://huahuo-auth.example-apps.svc:8080", authPublicOrigin: "https://auth.example.com",
		environment: "production", clientSecret: testClientSecret,
	}
	if _, err := newGateway(cfg, nil, nil); err == nil {
		t.Fatal("production accepted a plaintext broker URL")
	}
	cfg.authURL = cfg.authPublicOrigin
	if _, err := newGateway(cfg, nil, nil); err != nil {
		t.Fatalf("production rejected valid origins: %v", err)
	}
}
