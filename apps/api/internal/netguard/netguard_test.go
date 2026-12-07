package netguard

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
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
