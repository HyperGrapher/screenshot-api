package netguard

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
)

func TestBlockedAddr(t *testing.T) {
	for _, a := range []string{
		"127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1",
		"0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "fdaa:0:1::3",
		"::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "::127.0.0.1", "::7f00:1", "64:ff9b::7f00:1", "ff02::1",
	} {
		if !BlockedAddr(netip.MustParseAddr(a)) {
			t.Errorf("%s should be blocked", a)
		}
	}
	for _, a := range []string{"8.8.8.8", "93.184.216.34", "172.15.255.255", "172.32.0.1", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"} {
		if BlockedAddr(netip.MustParseAddr(a)) {
			t.Errorf("%s should be allowed", a)
		}
	}
}

func TestCheckURL(t *testing.T) {
	cases := map[string]bool{ // true = rejected
		"https://example.org/hook":   false,
		"http://8.8.8.8/x":           false,
		"ftp://example.org/":         true,
		"file:///etc/passwd":         true,
		"not a url":                  true,
		"http://localhost/":          true,
		"http://localhost./":         true,
		"http://app.localhost/":      true,
		"http://127.0.0.1:8080/":     true,
		"http://[::1]/":              true,
		"http://[::ffff:127.0.0.1]/": true,
		"http://169.254.169.254/":    true,
		"http://10.0.0.5/":           true,
	}
	for u, wantErr := range cases {
		err := CheckURL(context.Background(), u, &net.Resolver{PreferGo: true, Dial: func(context.Context, string, string) (net.Conn, error) { return nil, net.ErrClosed }})
		if (err != nil) != wantErr {
			t.Errorf("%s: err=%v, want rejected=%v", u, err, wantErr)
		}
	}
}

// Whatever the URL says, the socket itself must refuse a private address.
func TestDialRefusesLoopbackEvenForNumericForms(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	defer srv.Close()
	client := &http.Client{Transport: &http.Transport{DialContext: Dialer().DialContext}}
	host := srv.Listener.Addr().(*net.TCPAddr)
	for _, u := range []string{
		srv.URL,
		"http://localhost:" + itoa(host.Port),
		"http://[::ffff:127.0.0.1]:" + itoa(host.Port),
		"http://2130706433:" + itoa(host.Port), // decimal form: the resolver turns it into 127.0.0.1
	} {
		resp, err := client.Get(u)
		if err == nil {
			resp.Body.Close()
			t.Errorf("%s: request reached a loopback server", u)
		}
	}
}

func itoa(n int) string { return strconv.Itoa(n) }

// atonHost emulates the system resolver's inet_aton handling of numeric hosts ("2130706433",
// "0x7f000001", "0177.0.0.1", "127.1"), which Go passes through to getaddrinfo untouched.
func atonHost(host string) (netip.Addr, bool) {
	parts := strings.Split(host, ".")
	if len(parts) == 0 || len(parts) > 4 {
		return netip.Addr{}, false
	}
	nums := make([]uint64, len(parts))
	for i, p := range parts {
		n, err := strconv.ParseUint(p, 0, 32)
		if err != nil || p == "" {
			return netip.Addr{}, false
		}
		nums[i] = n
	}
	var v uint64
	for i, n := range nums[:len(nums)-1] {
		if n > 255 {
			return netip.Addr{}, false
		}
		v |= n << (8 * (3 - i))
	}
	last := nums[len(nums)-1]
	if last >= 1<<(8*(4-uint(len(nums)-1))) {
		return netip.Addr{}, false
	}
	v |= last
	return netip.AddrFrom4([4]byte{byte(v >> 24), byte(v >> 16), byte(v >> 8), byte(v)}), true
}

// TestSharedSSRFCases holds the Go guard (webhook_url, user storage endpoints) to the same corpus as the
// browser guard. Policy differences: only http(s) is ever fetched, so the browser's allowed data:/blob:/
// about: URLs are blocked here; and a host that cannot resolve cannot be connected to, so it satisfies
// an expectation of "blocked" as well.
func TestSharedSSRFCases(t *testing.T) {
	raw, err := os.ReadFile("../../../../testdata/ssrf-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var corpus struct {
		DNS   map[string][]string `json:"dns"`
		Cases []struct {
			Name, URL, Expect string
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &corpus); err != nil {
		t.Fatal(err)
	}
	lookup := func(_ context.Context, host string) ([]netip.Addr, error) {
		if ip, ok := atonHost(host); ok {
			return []netip.Addr{ip}, nil
		}
		answers, ok := corpus.DNS[host]
		if !ok {
			return nil, errors.New("no such host")
		}
		out := make([]netip.Addr, 0, len(answers))
		for _, a := range answers {
			out = append(out, netip.MustParseAddr(a))
		}
		return out, nil
	}
	// outcome: the first line of defence (CheckURL) or, failing that, what Control would see on connect.
	outcome := func(raw string) string {
		u, err := url.Parse(raw)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
			return "blocked"
		}
		if err := CheckURLWith(context.Background(), raw, lookup); err != nil {
			return "blocked"
		}
		host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
		var addrs []netip.Addr
		if ip, err := netip.ParseAddr(host); err == nil {
			addrs = []netip.Addr{ip}
		} else if a, err := lookup(context.Background(), host); err == nil {
			addrs = a
		}
		if len(addrs) == 0 {
			return "unresolved"
		}
		for _, a := range addrs {
			if BlockedAddr(a) {
				return "blocked"
			}
		}
		return "allowed"
	}
	for _, c := range corpus.Cases {
		t.Run(c.Name, func(t *testing.T) {
			want := c.Expect
			if want == "allowed" && !strings.HasPrefix(c.URL, "http") {
				want = "blocked" // data:, blob:, about: are not fetchable over http
			}
			got := outcome(c.URL)
			if want == "blocked" && got == "unresolved" {
				got = "blocked"
			}
			if got != want {
				t.Fatalf("%s: got %s, want %s", c.URL, got, want)
			}
		})
	}
}
