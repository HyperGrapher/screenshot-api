// Package config reads every host, URL and limit from environment variables.
package config

import (
	"errors"
	"os"
	"strconv"
	"time"
)

// Config is the API's runtime configuration.
type Config struct {
	Port        string
	DatabaseURL string
	WorkerURL   string
	WorkerToken string
	// EncryptionKey is the base64 32-byte AES key that protects secret_key_enc.
	EncryptionKey string
	NATSStoreDir  string
	R2Endpoint    string
	R2AccessKeyID string
	R2Secret      string
	R2Bucket      string
	R2UseSSL      bool
	R2Region      string
	// CacheTTL is the default freshness window for cached renders.
	CacheTTL time.Duration
	// PresignTTL is the lifetime of presigned URLs.
	PresignTTL time.Duration
	// KeyCacheTTL bounds how long a key lookup (hit or miss) is trusted.
	KeyCacheTTL time.Duration
	// UsageFlushInterval is how often batched usage counters are written to Postgres.
	UsageFlushInterval time.Duration
	// UsageReloadInterval is how often a user's persisted usage is re-read, so changes made outside
	// the API (a reset, a manual fix) reach the in-memory quota.
	UsageReloadInterval time.Duration
	// OutboundAllowPrivate lets webhooks and user storage targets reach private addresses. Local development only.
	OutboundAllowPrivate bool
}

// FromEnv loads and validates the configuration.
func FromEnv() (Config, error) {
	c := Config{
		Port:                get("PORT", "8080"),
		DatabaseURL:         os.Getenv("DATABASE_URL"),
		WorkerURL:           get("WORKER_URL", "http://localhost:8081"),
		WorkerToken:         os.Getenv("WORKER_TOKEN"),
		EncryptionKey:       os.Getenv("ENCRYPTION_KEY"),
		NATSStoreDir:        get("NATS_STORE_DIR", "./tmp/nats"),
		R2Endpoint:          get("R2_ENDPOINT", "http://localhost:9000"),
		R2AccessKeyID:       os.Getenv("R2_ACCESS_KEY_ID"),
		R2Secret:            os.Getenv("R2_SECRET_ACCESS_KEY"),
		R2Bucket:            get("R2_BUCKET", "screenshots"),
		R2Region:            get("R2_REGION", "auto"),
		CacheTTL:            seconds("CACHE_TTL_SECONDS", 24*3600),
		PresignTTL:          seconds("PRESIGN_TTL_SECONDS", 15*60),
		KeyCacheTTL:         seconds("KEY_CACHE_TTL_SECONDS", 60),
		UsageFlushInterval:  seconds("USAGE_FLUSH_SECONDS", 5),
		UsageReloadInterval: seconds("USAGE_RELOAD_SECONDS", 60),
	}
	var err error
	if c.R2UseSSL, err = strconv.ParseBool(get("R2_USE_SSL", "false")); err != nil {
		return c, errors.New("R2_USE_SSL must be a boolean")
	}
	if c.OutboundAllowPrivate, err = strconv.ParseBool(get("OUTBOUND_ALLOW_PRIVATE", "false")); err != nil {
		return c, errors.New("OUTBOUND_ALLOW_PRIVATE must be a boolean")
	}
	switch {
	case c.DatabaseURL == "":
		return c, errors.New("DATABASE_URL is required")
	case c.EncryptionKey == "":
		return c, errors.New("ENCRYPTION_KEY is required")
	case c.WorkerToken == "":
		return c, errors.New("WORKER_TOKEN is required")
	}
	return c, nil
}

func get(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func seconds(key string, fallbackSeconds int) time.Duration {
	if n, err := strconv.Atoi(os.Getenv(key)); err == nil && n > 0 {
		return time.Duration(n) * time.Second
	}
	return time.Duration(fallbackSeconds) * time.Second
}
