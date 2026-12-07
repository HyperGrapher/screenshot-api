package auth

import (
	"os/exec"
	"strings"
	"testing"
)

// The ciphertext is produced by the real TypeScript implementation so both sides stay compatible.
func TestDecryptMatchesTypeScript(t *testing.T) {
	key := "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
	cmd := exec.Command("node", "--import", "tsx", "-e",
		"import('./src/crypto.ts').then(m=>console.log(m.encrypt('s3cret-ü',process.argv[1])))", key)
	cmd.Dir = "../../../../packages/db"
	out, err := cmd.Output()
	if err != nil {
		t.Skipf("node/tsx unavailable: %v", err)
	}
	got, err := Decrypt(strings.TrimSpace(string(out)), key)
	if err != nil || got != "s3cret-ü" {
		t.Fatalf("got %q err %v", got, err)
	}
	if _, err := Decrypt(strings.TrimSpace(string(out)), "AAAA"); err == nil {
		t.Fatal("bad key accepted")
	}
	if _, err := Decrypt("v1:a:b:c", key); err == nil {
		t.Fatal("garbage accepted")
	}
}
