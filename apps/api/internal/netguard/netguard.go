// Package netguard keeps outbound requests the API makes on a user's behalf (webhooks) away from
// private networks. The authoritative check runs when the socket connects (Control), so DNS
// rebinding and numeric host tricks cannot get around it; CheckURL only gives early feedback.
package netguard

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"time"
)

var blocked = func() []netip.Prefix {
	var out []netip.Prefix
	for _, p := range []string{
		"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
		"192.0.0.0/24", "192.0.2.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
		"203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
		"::/128", "::1/128", "64:ff9b::/96", "100::/64", "fc00::/7", "fe80::/10", "ff00::/8",
	} {
		out = append(out, netip.MustParsePrefix(p))
	}
	return out
}()

// ErrBlocked is returned for destinations that are not public addresses.
var ErrBlocked = errors.New("destination is not a public address")

// BlockedAddr reports whether ip is private, loopback, link-local, multicast or reserved.
func BlockedAddr(ip netip.Addr) bool {
	ip = ip.Unmap() // ::ffff:a.b.c.d -> a.b.c.d
	// IPv4-compatible ::a.b.c.d (deprecated) can also smuggle an IPv4 address.
	if ip.Is6() {
		b := ip.As16()
		zero := true
		for _, x := range b[:12] {
			if x != 0 {
				zero = false
			}
		}
		if zero {
			ip = netip.AddrFrom4([4]byte{b[12], b[13], b[14], b[15]})
		}
	}
	if !ip.IsValid() {
		return true
	}
	for _, p := range blocked {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// Control is a net.Dialer Control hook that refuses connections to blocked addresses.
func Control(_, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return ErrBlocked
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || BlockedAddr(ip) {
		return ErrBlocked
	}
	return nil
}

// Dialer returns a dialer that enforces Control.
func Dialer() *net.Dialer {
	return &net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second, Control: Control}
}

// CheckURL is an early, best-effort check: http(s) only, no localhost names, and every address the
// host resolves to must be public. It returns a message safe to show to the caller.
func CheckURL(ctx context.Context, raw string, resolver *net.Resolver) error {
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	return CheckURLWith(ctx, raw, func(ctx context.Context, host string) ([]netip.Addr, error) {
		return resolver.LookupNetIP(ctx, "ip", host)
	})
}

// CheckURLWith is CheckURL with a caller-supplied resolver (tests use a fake DNS).
func CheckURLWith(ctx context.Context, raw string, lookup func(ctx context.Context, host string) ([]netip.Addr, error)) error {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return errors.New("must be a valid http(s) URL")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return errors.New("must use http or https")
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return errors.New("must point to a public address")
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		if BlockedAddr(ip) {
			return errors.New("must point to a public address")
		}
		return nil
	}
	rctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	addrs, err := lookup(rctx, host)
	if err != nil {
		// A name that does not resolve yet is allowed: delivery will fail and be retried and logged.
		return nil
	}
	for _, a := range addrs {
		if BlockedAddr(a) {
			return fmt.Errorf("must point to a public address")
		}
	}
	return nil
}
