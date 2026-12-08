package storage

import (
	"testing"
	"time"

	"github.com/minio/minio-go/v7"
)

func TestFresh(t *testing.T) {
	now := time.Unix(10_000, 0)
	cases := []struct {
		name string
		info Info
		want bool
	}{
		{"within default ttl", Info{CreatedAt: now.Add(-30 * time.Minute)}, true},
		{"past default ttl", Info{CreatedAt: now.Add(-2 * time.Hour)}, false},
		{"object ttl overrides default (shorter)", Info{CreatedAt: now.Add(-30 * time.Minute), TTL: 10 * time.Minute}, false},
		{"explicit ttl=0 is never fresh", Info{CreatedAt: now, NoCache: true}, false},
		{"object ttl overrides default (longer)", Info{CreatedAt: now.Add(-2 * time.Hour), TTL: 3 * time.Hour}, true},
	}
	for _, c := range cases {
		if got := c.info.Fresh(now, time.Hour); got != c.want {
			t.Errorf("%s: got %v want %v", c.name, got, c.want)
		}
	}
}

func TestToInfoReadsTTLMetadataCaseInsensitively(t *testing.T) {
	for _, k := range []string{"ttl", "Ttl", "TTL"} {
		info := toInfo(minio.ObjectInfo{Size: 5, ContentType: "image/png", UserMetadata: map[string]string{k: "600"}})
		if info.TTL != 10*time.Minute || info.Size != 5 {
			t.Errorf("%s: %+v", k, info)
		}
	}
	if toInfo(minio.ObjectInfo{UserMetadata: map[string]string{"ttl": "abc"}}).TTL != 0 {
		t.Error("bad ttl should be ignored")
	}
}

func TestNewRejectsBadEndpoint(t *testing.T) {
	if _, err := New(Config{Endpoint: "not a url"}); err == nil {
		t.Fatal("want error")
	}
}

func TestExplicitZeroTTLMeansNoCache(t *testing.T) {
	if !toInfo(minio.ObjectInfo{UserMetadata: map[string]string{"ttl": "0"}}).NoCache {
		t.Error("ttl=0 must set NoCache")
	}
	if toInfo(minio.ObjectInfo{}).NoCache || toInfo(minio.ObjectInfo{UserMetadata: map[string]string{"ttl": "60"}}).NoCache {
		t.Error("absent or positive ttl must not set NoCache")
	}
}
