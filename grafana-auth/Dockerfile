FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine3.24@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS source
WORKDIR /src
COPY go.mod *.go ./

FROM source AS test
RUN GOPROXY=off go test ./... && GOPROXY=off go vet ./...

FROM source AS build
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH GOPROXY=off go build -trimpath -buildvcs=false -ldflags='-s -w' -o /grafana-auth .

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /grafana-auth /grafana-auth
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/grafana-auth"]
