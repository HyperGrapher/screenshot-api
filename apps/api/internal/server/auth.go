package server

import (
	"errors"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/signing"
)

// authMode says where an access key may come from (ADR 0009).
type authMode int

const (
	// authTake is GET /v1/take: the key may ride in the query string, but only inside a signed URL.
	authTake authMode = iota
	// authHeaderOnly is everything else (POST /v1/take, jobs, usage): the key must be in the
	// X-Access-Key header. A signature cannot authorize these, because a signed link would then be
	// able to read the owner's usage and jobs, or carry a body the signature does not cover.
	authHeaderOnly
)

func (s *server) authenticate(w http.ResponseWriter, r *http.Request, reqID string, log *slog.Logger, mode authMode) (auth.Key, bool) {
	q := r.URL.Query()
	signed := q.Has("signature")
	accessKey := r.Header.Get("X-Access-Key")
	if mode == authHeaderOnly {
		if signed {
			writeError(w, reqID, "invalid_options", "This endpoint does not accept signed URLs. Send the access key in the X-Access-Key header.", nil)
			return auth.Key{}, false
		}
		if accessKey == "" {
			writeError(w, reqID, "missing_access_key", "Provide the access key in the X-Access-Key header.", nil)
			return auth.Key{}, false
		}
	} else {
		if accessKey == "" {
			accessKey = q.Get("access_key")
		}
		if accessKey == "" {
			writeError(w, reqID, "missing_access_key", "Provide an access key via the X-Access-Key header, or a signed URL.", nil)
			return auth.Key{}, false
		}
		// The access key is public (it sits in shared links), so in the query string it proves
		// nothing without the signature.
		if r.Header.Get("X-Access-Key") == "" && !signed {
			writeError(w, reqID, "invalid_signature", "A request that carries the access key in the query string must be signed.", nil)
			return auth.Key{}, false
		}
		// A signed URL must name its key inside the signed parameters.
		if signed && q.Get("access_key") != accessKey {
			writeError(w, reqID, "invalid_signature", "The signature does not match the request.", nil)
			return auth.Key{}, false
		}
	}
	key, err := s.Keys.Lookup(r.Context(), accessKey)
	if errors.Is(err, auth.ErrNotFound) {
		writeError(w, reqID, "invalid_access_key", "The access key is unknown or revoked.", nil)
		return auth.Key{}, false
	}
	if err != nil {
		log.Error("key lookup", "err", err)
		writeError(w, reqID, "internal_error", "Could not verify the access key.", nil)
		return auth.Key{}, false
	}
	if mode == authTake && signed {
		if !signing.Verify(key.Secret, q) {
			writeError(w, reqID, "invalid_signature", "The signature does not match the request.", nil)
			return auth.Key{}, false
		}
		if e := q.Get("expires"); e != "" {
			exp, err := strconv.ParseInt(e, 10, 64)
			if err != nil || s.Now().Unix() > exp {
				writeError(w, reqID, "signature_expired", "The signed URL has expired.", nil)
				return auth.Key{}, false
			}
		}
	}
	return key, true
}
