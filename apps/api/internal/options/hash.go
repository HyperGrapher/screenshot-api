package options

import (
	"crypto/sha256"
	"encoding/hex"

	"golang.org/x/text/message"
)

var messagePrinter = message.NewPrinter(message.MatchLanguage("en"))

func hashHex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}
