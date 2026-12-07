package signing

import (
	"encoding/json"
	"net/url"
	"os"
	"testing"
)

type vectors struct {
	SecretKey string `json:"secret_key"`
	Vectors   []struct {
		Name      string      `json:"name"`
		Params    [][2]string `json:"params"`
		Canonical string      `json:"canonical"`
		Signature string      `json:"signature"`
	} `json:"vectors"`
}

func load(t *testing.T) vectors {
	t.Helper()
	raw, err := os.ReadFile("../../../../testdata/signing-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Vectors) == 0 {
		t.Fatal("no vectors")
	}
	return v
}

func TestSharedVectors(t *testing.T) {
	v := load(t)
	for _, c := range v.Vectors {
		t.Run(c.Name, func(t *testing.T) {
			q := url.Values{}
			for _, p := range c.Params {
				q.Add(p[0], p[1])
			}
			if got := Canonical(q); got != c.Canonical {
				t.Fatalf("canonical\n got %s\nwant %s", got, c.Canonical)
			}
			if got := Sign(v.SecretKey, q); got != c.Signature {
				t.Fatalf("signature got %s want %s", got, c.Signature)
			}
			q.Set("signature", c.Signature)
			if !Verify(v.SecretKey, q) {
				t.Fatal("verify failed")
			}
		})
	}
}

func TestVerifyRejects(t *testing.T) {
	q := url.Values{"url": {"https://example.com"}, "access_key": {"a"}}
	q.Set("signature", Sign("s", q))
	if !Verify("s", q) {
		t.Fatal("good signature rejected")
	}
	if Verify("other", q) {
		t.Fatal("wrong secret accepted")
	}
	q.Set("url", "https://evil.example")
	if Verify("s", q) {
		t.Fatal("tampered param accepted")
	}
	q.Set("signature", "zz")
	if Verify("s", q) {
		t.Fatal("non-hex accepted")
	}
	q.Del("signature")
	if Verify("s", q) {
		t.Fatal("missing accepted")
	}
}
