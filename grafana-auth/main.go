package main

import (
	"errors"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

type config struct {
	publicOrigin, upstreamURL, authURL, authPublicOrigin string
	environment, clientSecret                            string
}

func origin(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" ||
		u.User != nil || u.Opaque != "" || u.RawPath != "" || u.RawQuery != "" || u.ForceQuery ||
		u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil, errors.New("invalid configured origin")
	}
	u.Path = ""
	return u, nil
}

func kubernetesService(host, service string) bool {
	labels := strings.Split(strings.TrimSuffix(host, ".cluster.local"), ".")
	return len(labels) == 3 && labels[0] == service && labels[1] != "" && labels[2] == "svc"
}

func internalGrafana(host string) bool {
	ip := net.ParseIP(host)
	return host == "grafana" || host == "localhost" || (ip != nil && ip.IsLoopback()) ||
		kubernetesService(host, "grafana")
}

func directTransport() *http.Transport {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.Proxy = nil
	return t
}

func main() {
	secret, err := os.ReadFile(os.Getenv("HUAHUO_AUTH_CLIENT_SECRET_FILE"))
	if err != nil {
		log.Fatal("could not read the Huahuo Auth client secret file")
	}
	cfg := config{
		publicOrigin:     os.Getenv("GRAFANA_PUBLIC_ORIGIN"),
		upstreamURL:      os.Getenv("GRAFANA_UPSTREAM_URL"),
		authURL:          os.Getenv("HUAHUO_AUTH_URL"),
		authPublicOrigin: os.Getenv("HUAHUO_AUTH_PUBLIC_ORIGIN"),
		environment:      os.Getenv("HUAHUO_AUTH_ENVIRONMENT"),
		clientSecret:     strings.TrimSpace(string(secret)),
	}
	handler, err := newGateway(cfg, nil, nil)
	if err != nil {
		log.Fatal(err)
	}
	server := &http.Server{
		Addr: ":8080", Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout: 90 * time.Second, MaxHeaderBytes: 32 << 10,
	}
	log.Fatal(server.ListenAndServe())
}
