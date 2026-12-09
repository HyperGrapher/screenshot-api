package auth

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"errors"
	"strings"
)

// Decrypt opens a `v1:<iv>:<tag>:<ciphertext>` AES-256-GCM payload written by packages/db/src/crypto.ts.
// keyB64 is the base64 encoded 32-byte ENCRYPTION_KEY.
func Decrypt(payload, keyB64 string) (string, error) {
	key, err := base64.StdEncoding.DecodeString(keyB64)
	if err != nil || len(key) != 32 {
		return "", errors.New("ENCRYPTION_KEY must be 32 bytes, base64 encoded")
	}
	parts := strings.Split(payload, ":")
	if len(parts) != 4 || parts[0] != "v1" {
		return "", errors.New("unsupported ciphertext format")
	}
	iv, err1 := base64.StdEncoding.DecodeString(parts[1])
	tag, err2 := base64.StdEncoding.DecodeString(parts[2])
	ct, err3 := base64.StdEncoding.DecodeString(parts[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return "", errors.New("malformed ciphertext")
	}
	if len(iv) != 12 || len(tag) != 16 {
		return "", errors.New("malformed ciphertext")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	// Go's GCM expects the tag appended to the ciphertext.
	pt, err := gcm.Open(nil, iv, append(ct, tag...), nil)
	if err != nil {
		return "", errors.New("decryption failed")
	}
	return string(pt), nil
}
