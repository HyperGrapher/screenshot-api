// Package signing implements signed GET URLs: signature = hex(HMAC_SHA256(secret, canonical query)).
// The canonical query is every parameter except `signature`, percent-encoded per RFC 3986 and
// sorted by key then value. Shared vectors live in testdata/signing-vectors.json.
package signing

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/url"
	"sort"
	"strings"
)

// escape percent-encodes everything except the RFC 3986 unreserved set (A-Z a-z 0-9 - . _ ~).
func escape(s string) string {
	const hexUpper = "0123456789ABCDEF"
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '.' || c == '_' || c == '~' {
			b.WriteByte(c)
			continue
		}
		b.WriteByte('%')
		b.WriteByte(hexUpper[c>>4])
		b.WriteByte(hexUpper[c&15])
	}
	return b.String()
}

// Canonical returns the string that gets signed.
func Canonical(q url.Values) string {
	type kv struct{ k, v string }
	var pairs []kv
	for k, vs := range q {
		if k == "signature" {
			continue
		}
		for _, v := range vs {
			pairs = append(pairs, kv{escape(k), escape(v)})
		}
	}
	sort.Slice(pairs, func(i, j int) bool {
		if pairs[i].k != pairs[j].k {
			return pairs[i].k < pairs[j].k
		}
		return pairs[i].v < pairs[j].v
	})
	parts := make([]string, len(pairs))
	for i, p := range pairs {
		parts[i] = p.k + "=" + p.v
	}
	return strings.Join(parts, "&")
}

// Sign returns the hex signature for q.
func Sign(secret string, q url.Values) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(Canonical(q)))
	return hex.EncodeToString(m.Sum(nil))
}

// Verify compares the signature in q against the expected one in constant time.
func Verify(secret string, q url.Values) bool {
	got, err := hex.DecodeString(q.Get("signature"))
	if err != nil {
		return false
	}
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(Canonical(q)))
	return hmac.Equal(got, m.Sum(nil))
}
