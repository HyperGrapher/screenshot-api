package userstore

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMinioUploaderPutsWithSignedRequest(t *testing.T) {
	var gotPath, gotAuth, gotType string
	var gotBody []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotAuth, gotType = r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("Content-Type")
		gotBody, _ = io.ReadAll(r.Body)
		w.WriteHeader(200)
	}))
	defer srv.Close()
	tg := Target{Kind: "r2", Endpoint: srv.URL, Bucket: "bkt", AccessKeyID: "AKID", Secret: "shh"}
	data := []byte("png-bytes")

	if err := (MinioUploader{AllowPrivate: true}).Put(context.Background(), tg, "a/b.png", "image/png", bytes.NewReader(data), int64(len(data))); err != nil {
		t.Fatal(err)
	}
	// Over plain HTTP minio-go uses aws-chunked framing; over HTTPS (real targets) the body is sent as is.
	if gotPath != "/bkt/a/b.png" || gotType != "image/png" || !bytes.Contains(gotBody, data) {
		t.Fatalf("path=%q type=%q body=%q", gotPath, gotType, gotBody)
	}
	if !strings.HasPrefix(gotAuth, "AWS4-HMAC-SHA256 Credential=AKID/") {
		t.Fatalf("request was not SigV4 signed: %q", gotAuth)
	}
}

func TestMinioUploaderRefusesPrivateEndpointsByDefault(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hit = true }))
	defer srv.Close()
	tg := Target{Kind: "s3", Endpoint: srv.URL, Bucket: "bkt", AccessKeyID: "a", Secret: "b"}
	err := (MinioUploader{}).Put(context.Background(), tg, "k", "text/plain", strings.NewReader("x"), 1)
	if err == nil || hit {
		t.Fatalf("a user-supplied loopback endpoint must be refused (err=%v, reached=%v)", err, hit)
	}
	for _, bad := range []string{"ftp://x.example", "not a url", "http://"} {
		tg.Endpoint = bad
		if err := (MinioUploader{AllowPrivate: true}).Put(context.Background(), tg, "k", "x", strings.NewReader("x"), 1); err == nil {
			t.Errorf("endpoint %q should be rejected", bad)
		}
	}
}
