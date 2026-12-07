package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadDotEnv(t *testing.T) {
	root := t.TempDir()
	body := "\xef\xbb\xbf# comment\nA_ONE=1\nexport A_TWO=\"two words\"\nA_THREE='x'\nA_FOUR=plain # trailing\nA_KEEP=file\nA_URL=postgres://u:p@h/db?sslmode=require\r\nbroken line\n"
	if err := os.WriteFile(filepath.Join(root, ".env"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	deep := filepath.Join(root, "apps", "api")
	if err := os.MkdirAll(deep, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Chdir(deep)
	t.Setenv("A_KEEP", "shell")
	for _, k := range []string{"A_ONE", "A_TWO", "A_THREE", "A_FOUR", "A_URL"} {
		os.Unsetenv(k)
		t.Cleanup(func() { os.Unsetenv(k) })
	}
	if got := LoadDotEnv(); got != filepath.Join(root, ".env") {
		t.Fatalf("loaded %q", got)
	}
	want := map[string]string{
		"A_ONE": "1", "A_TWO": "two words", "A_THREE": "x", "A_FOUR": "plain", "A_KEEP": "shell",
		"A_URL": "postgres://u:p@h/db?sslmode=require",
	}
	for k, v := range want {
		if got := os.Getenv(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
}
