package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime/quotedprintable"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	flowCookie      = "__Host-huahuo-grafana-flow"
	sessionCookie   = "__Host-huahuo-grafana-session"
	flowLifetime    = 10 * time.Minute
	sessionLifetime = 30 * time.Minute
	maxSessions     = 2048
)

type session struct {
	identity
	until time.Time
}

type proxyIdentity struct {
	identity
	role string
}

type proxyIdentityKey struct{}

type gateway struct {
	publicOrigin, publicHost  string
	authURL, authPublicOrigin string
	environment, clientSecret string
	authClient                *http.Client
	proxy                     *httputil.ReverseProxy
	now                       func() time.Time
	mu                        sync.Mutex
	sessions                  map[string]session
}

func newGateway(cfg config, authClient *http.Client, upstreamTransport http.RoundTripper) (*gateway, error) {
	public, err := origin(cfg.publicOrigin)
	if err != nil || public.Scheme != "https" {
		return nil, errors.New("GRAFANA_PUBLIC_ORIGIN must be an HTTPS origin")
	}
	upstream, err := origin(cfg.upstreamURL)
	if err != nil || !internalGrafana(upstream.Hostname()) {
		return nil, errors.New("GRAFANA_UPSTREAM_URL must be the internal Grafana origin")
	}
	auth, err := origin(cfg.authURL)
	if err != nil || (auth.Scheme == "http" &&
		(cfg.environment != "test" || !kubernetesService(auth.Hostname(), "huahuo-auth"))) {
		return nil, errors.New("HUAHUO_AUTH_URL must use HTTPS or the trusted test Kubernetes service")
	}
	authPublic, err := origin(cfg.authPublicOrigin)
	if err != nil || authPublic.Scheme != "https" {
		return nil, errors.New("HUAHUO_AUTH_PUBLIC_ORIGIN must be an HTTPS origin")
	}
	if (cfg.environment != "test" && cfg.environment != "production") ||
		len(cfg.clientSecret) < 32 || len(cfg.clientSecret) > 4096 ||
		strings.IndexFunc(cfg.clientSecret, func(r rune) bool { return r <= ' ' || r > '~' }) >= 0 {
		return nil, errors.New("invalid Huahuo Auth client configuration")
	}

	client := http.Client{Transport: directTransport()}
	if authClient != nil {
		client = *authClient
	}
	client.Jar = nil
	client.Timeout = 5 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	if upstreamTransport == nil {
		t := directTransport()
		t.ResponseHeaderTimeout = time.Minute
		upstreamTransport = t
	}
	g := &gateway{
		publicOrigin: public.String(), publicHost: public.Host,
		authURL: auth.String(), authPublicOrigin: authPublic.String(),
		environment: cfg.environment, clientSecret: cfg.clientSecret, authClient: &client,
		now: time.Now, sessions: make(map[string]session),
	}
	g.proxy = &httputil.ReverseProxy{
		Transport: upstreamTransport,
		ErrorLog:  log.New(io.Discard, "", 0),
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "Grafana 暂不可用，请稍后重试。", http.StatusBadGateway)
		},
		Rewrite: func(req *httputil.ProxyRequest) {
			id := req.In.Context().Value(proxyIdentityKey{}).(proxyIdentity)
			req.SetURL(upstream)
			req.Out.Host = g.publicHost
			for key := range req.Out.Header {
				switch lower := strings.ToLower(key); {
				case strings.HasPrefix(lower, "x-webauth-"), strings.HasPrefix(lower, "x-auth-"),
					strings.HasPrefix(lower, "x-forwarded-"), strings.HasPrefix(lower, "x-grafana-auth-"),
					lower == "authorization", lower == "proxy-authorization", lower == "cookie",
					lower == "forwarded", lower == "x-real-ip", lower == "x-original-url",
					lower == "x-rewrite-url", lower == "x-remote-user", lower == "remote-user",
					lower == "x-grafana-user":
					delete(req.Out.Header, key)
				}
			}
			req.Out.Header.Set("X-Forwarded-Host", g.publicHost)
			req.Out.Header.Set("X-Forwarded-Proto", "https")
			req.Out.Header.Set("X-WEBAUTH-USER", grafanaLogin(id.identity))
			req.Out.Header.Set("X-WEBAUTH-NAME", headerName(id.Name))
			req.Out.Header.Set("X-WEBAUTH-ROLE", id.role)
		},
		ModifyResponse: func(resp *http.Response) error {
			resp.Header.Del("Set-Cookie")
			resp.Header.Set("Cache-Control", "private, no-store")
			resp.Header.Set("Referrer-Policy", "same-origin")
			return nil
		},
	}
	return g, nil
}

func headerName(name string) string {
	var encoded strings.Builder
	w := quotedprintable.NewWriter(&encoded)
	_, _ = io.WriteString(w, name)
	_ = w.Close()
	return strings.ReplaceAll(encoded.String(), "=\r\n", "")
}

func (g *gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	switch r.URL.EscapedPath() {
	case "/healthz":
		if requireMethod(w, r, http.MethodGet) {
			_, _ = io.WriteString(w, "ok\n")
		}
		return
	case "/auth/roles":
		if requireMethod(w, r, http.MethodGet) {
			g.roleCatalog(w, r)
		}
		return
	}
	if !strings.EqualFold(r.Host, g.publicHost) {
		http.Error(w, "Invalid host", http.StatusMisdirectedRequest)
		return
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		// Cross-origin top-level navigation can return from Huahuo Auth.
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		if r.Header.Get("Origin") == "" {
			http.Error(w, "Invalid origin", http.StatusForbidden)
			return
		}
	default:
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if origins := r.Header.Values("Origin"); len(origins) != 0 &&
		(len(origins) != 1 || origins[0] != g.publicOrigin) {
		http.Error(w, "Invalid origin", http.StatusForbidden)
		return
	}

	switch r.URL.Path {
	case "/login":
		if requireMethod(w, r, http.MethodGet) {
			g.start(w, r)
		}
	case "/auth/callback":
		if requireMethod(w, r, http.MethodGet) {
			g.callback(w, r)
		}
	case "/logout":
		g.logout(w, r)
	default:
		if (strings.HasPrefix(r.URL.Path, "/login/") && r.URL.Path != "/login/ping") ||
			r.URL.Path == "/api/login" || r.URL.Path == "/signup" ||
			strings.HasPrefix(r.URL.Path, "/user/password/") {
			http.NotFound(w, r)
			return
		}
		g.forward(w, r)
	}
}

func requireMethod(w http.ResponseWriter, r *http.Request, method string) bool {
	if r.Method == method {
		return true
	}
	w.Header().Set("Allow", method)
	http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
	return false
}

func (g *gateway) roleCatalog(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Auth-Client") != clientID || r.Header.Get("X-Auth-Environment") != g.environment ||
		subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+catalogToken(g.clientSecret))) != 1 {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(struct {
		Roles []roleDefinition `json:"roles"`
	}{roles})
}

func cookieValue(r *http.Request, name string) string {
	cookies := r.CookiesNamed(name)
	if len(cookies) == 1 && opaquePattern.MatchString(cookies[0].Value) {
		return cookies[0].Value
	}
	return ""
}

func setCookie(w http.ResponseWriter, name, value string, age time.Duration) {
	cookie := &http.Cookie{
		Name: name, Value: value, Path: "/", HttpOnly: true, Secure: true,
		SameSite: http.SameSiteLaxMode, MaxAge: int(age / time.Second),
	}
	if value == "" {
		cookie.MaxAge = -1
		cookie.Expires = time.Unix(1, 0)
	}
	http.SetCookie(w, cookie)
}

func (g *gateway) start(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	verifier := opaqueToken()
	var out struct {
		Flow string `json:"flow"`
	}
	status := g.broker(r.Context(), "/v1/flows", map[string]string{"challenge": challenge(verifier)}, &out)
	if status != http.StatusOK || !opaquePattern.MatchString(out.Flow) {
		if status == http.StatusOK {
			status = http.StatusServiceUnavailable
		}
		http.Error(w, "暂时无法开始花火登录。", status)
		return
	}
	setCookie(w, flowCookie, verifier, flowLifetime)
	http.Redirect(w, r, g.authPublicOrigin+"/login?flow="+out.Flow, http.StatusSeeOther)
}

func (g *gateway) callback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	verifier := cookieValue(r, flowCookie)
	setCookie(w, flowCookie, "", 0)
	tickets, err := url.ParseQuery(r.URL.RawQuery)
	values := tickets["ticket"]
	if err != nil || len(values) != 1 || verifier == "" || !opaquePattern.MatchString(values[0]) {
		http.Error(w, "登录票据无效或已过期。", http.StatusUnauthorized)
		return
	}
	var out struct {
		identity
		grant
		Method string `json:"method"`
	}
	status := g.broker(r.Context(), "/v1/redeem", map[string]string{"ticket": values[0], "verifier": verifier}, &out)
	if status == http.StatusOK && (!out.identity.valid() || out.Method != "oauth" || out.grafanaRole(g.environment) == "") {
		status = http.StatusForbidden
	}
	if status != http.StatusOK {
		http.Error(w, "无法使用此花火账号登录 Grafana。", status)
		return
	}

	value := opaqueToken()
	now := g.now()
	g.mu.Lock()
	delete(g.sessions, cookieValue(r, sessionCookie))
	for key, current := range g.sessions {
		if !now.Before(current.until) {
			delete(g.sessions, key)
		}
	}
	if len(g.sessions) >= maxSessions {
		g.mu.Unlock()
		http.Error(w, "登录服务繁忙，请稍后重试。", http.StatusServiceUnavailable)
		return
	}
	g.sessions[value] = session{identity: out.identity, until: now.Add(sessionLifetime)}
	g.mu.Unlock()

	setCookie(w, sessionCookie, value, sessionLifetime)
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func (g *gateway) currentSession(value string) (session, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	s, found := g.sessions[value]
	if found && !g.now().Before(s.until) {
		delete(g.sessions, value)
		found = false
	}
	return s, found
}

func (g *gateway) clearSession(w http.ResponseWriter, value string) {
	g.mu.Lock()
	delete(g.sessions, value)
	g.mu.Unlock()
	setCookie(w, sessionCookie, "", 0)
}

func (g *gateway) forward(w http.ResponseWriter, r *http.Request) {
	sessionID := cookieValue(r, sessionCookie)
	s, ok := g.currentSession(sessionID)
	if !ok {
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			http.Redirect(w, r, "/login", http.StatusSeeOther)
		} else {
			http.Error(w, "请先登录 Grafana。", http.StatusUnauthorized)
		}
		return
	}
	var out grant
	status := g.broker(r.Context(), "/v1/access", map[string]string{"openId": s.OpenID, "tenantKey": s.TenantKey}, &out)
	role := out.grafanaRole(g.environment)
	if status == http.StatusOK && role == "" {
		status = http.StatusForbidden
	}
	if status != http.StatusOK {
		if status == http.StatusForbidden {
			g.clearSession(w, sessionID)
		}
		http.Error(w, "无法核对 Grafana 访问权限。", status)
		return
	}
	ctx := context.WithValue(r.Context(), proxyIdentityKey{}, proxyIdentity{identity: s.identity, role: role})
	g.proxy.ServeHTTP(w, r.WithContext(ctx))
}

func (g *gateway) logout(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	switch r.Method {
	case http.MethodGet:
		_, _ = io.WriteString(w, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>退出 Grafana</title><form method="post" action="/logout"><button>退出 Grafana</button></form></html>`)
	case http.MethodPost:
		g.clearSession(w, cookieValue(r, sessionCookie))
		setCookie(w, flowCookie, "", 0)
		_, _ = io.WriteString(w, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>已退出 Grafana</title><p>已退出 Grafana。</p><a href="/login">重新登录</a></html>`)
	default:
		w.Header().Set("Allow", "GET, POST")
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
	}
}
