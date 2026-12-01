package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

const clientID = "huahuo-monitor"

var (
	opaquePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	openIDPattern = regexp.MustCompile(`^ou_[A-Za-z0-9_-]{1,120}$`)
	tenantPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
)

type identity struct {
	OpenID    string `json:"openId"`
	TenantKey string `json:"tenantKey"`
	Name      string `json:"name"`
}

func (id identity) valid() bool {
	return openIDPattern.MatchString(id.OpenID) && tenantPattern.MatchString(id.TenantKey) &&
		strings.TrimSpace(id.Name) != "" && utf8.RuneCountInString(id.Name) <= 256 &&
		strings.IndexFunc(id.Name, unicode.IsControl) == -1
}

func grafanaLogin(id identity) string {
	digest := sha256.Sum256([]byte(id.TenantKey + "\x00" + id.OpenID))
	return "huahuo_" + hex.EncodeToString(digest[:])
}

type grant struct {
	RoleKey     string `json:"roleKey"`
	Environment string `json:"environment"`
}

type roleDefinition struct {
	Key     string `json:"key"`
	Name    string `json:"name"`
	grafana string
}

var roles = []roleDefinition{
	{Key: "viewer", Name: "查看监控", grafana: "Viewer"},
	{Key: "editor", Name: "编辑监控看板", grafana: "Editor"},
	{Key: "admin", Name: "监控组织管理员", grafana: "Admin"},
}

func (a grant) grafanaRole(environment string) string {
	if a.Environment == environment {
		for _, role := range roles {
			if role.Key == a.RoleKey {
				return role.grafana
			}
		}
	}
	return ""
}

func catalogToken(secret string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte("huahuo-auth/role-catalog/v1"))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func opaqueToken() string {
	var b [32]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}

func challenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (g *gateway) broker(ctx context.Context, endpoint string, payload, result any) int {
	body, err := json.Marshal(payload)
	if err != nil {
		return http.StatusServiceUnavailable
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.authURL+endpoint, bytes.NewReader(body))
	if err != nil {
		return http.StatusServiceUnavailable
	}
	req.Header.Set("Authorization", "Bearer "+g.clientSecret)
	req.Header.Set("X-Auth-Client", clientID)
	req.Header.Set("X-Auth-Environment", g.environment)
	req.Header.Set("Content-Type", "application/json")
	resp, err := g.authClient.Do(req)
	if err != nil {
		return http.StatusServiceUnavailable
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusForbidden:
		return http.StatusForbidden
	case http.StatusUnauthorized:
		if endpoint == "/v1/redeem" {
			return http.StatusUnauthorized
		}
	case http.StatusTooManyRequests:
		return http.StatusTooManyRequests
	case http.StatusOK:
		data, err := io.ReadAll(io.LimitReader(resp.Body, 8193))
		if err == nil && len(data) <= 8192 && json.Unmarshal(data, result) == nil {
			return http.StatusOK
		}
	}
	return http.StatusServiceUnavailable
}
