// Package webhook delivers job-completion callbacks: a signed POST, retried with exponential
// backoff (1m, 5m, 30m, 2h), with every attempt logged.
package webhook

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/async"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/netguard"
)

// DefaultBackoff is the wait before attempts 2..5.
var DefaultBackoff = []time.Duration{time.Minute, 5 * time.Minute, 30 * time.Minute, 2 * time.Hour}

// Attempt is one delivery try, as logged.
type Attempt struct {
	JobID  string
	N      int // 1-based
	Status int // HTTP status, 0 if none
	Ms     int
	Err    string
	NextAt time.Time // zero when no retry is scheduled
}

// Pending is a delivery waiting for its next attempt.
type Pending struct {
	JobID string
	NextN int
	At    time.Time
}

// Log records attempts and lists deliveries that still have a retry scheduled.
type Log interface {
	Record(ctx context.Context, a Attempt) error
	Pending(ctx context.Context) ([]Pending, error)
}

// Resolver loads a job and its signing secret, used to resume deliveries after a restart.
type Resolver func(ctx context.Context, jobID string) (async.Job, string, error)

// Sender delivers webhooks. Construct with New.
type Sender struct {
	Client  *http.Client
	Log     Log
	Presign func(ctx context.Context, key string) (url string, expires time.Time, err error)
	Resolve Resolver
	Backoff []time.Duration
	Now     func() time.Time
	// Wait sleeps for d or until ctx ends; replaceable in tests.
	Wait func(ctx context.Context, d time.Duration) error

	// Lifecycle bounds the retry sleeps of deliveries started by Notify: when it ends, they stop
	// waiting and leave their logged next_attempt_at for Resume. Nil means "never ends".
	Lifecycle context.Context

	bg sync.WaitGroup
}

// New returns a Sender whose HTTP client refuses private destinations (unless allowPrivate, for
// local development), never follows redirects and ignores proxy environment variables.
func New(log Log, allowPrivate bool) *Sender {
	tr := &http.Transport{Proxy: nil, TLSHandshakeTimeout: 5 * time.Second, ResponseHeaderTimeout: 10 * time.Second}
	if !allowPrivate {
		tr.DialContext = netguard.Dialer().DialContext
	}
	return &Sender{
		Client: &http.Client{
			Transport:     tr,
			Timeout:       15 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		Log: log, Backoff: DefaultBackoff, Now: time.Now,
		Wait: func(ctx context.Context, d time.Duration) error {
			select {
			case <-time.After(d):
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		},
	}
}

// Sign returns the X-Signature header value: t=<unix>,v1=<hex HMAC_SHA256(secret, t + "." + body)>.
func Sign(secret string, t time.Time, body []byte) string {
	ts := strconv.FormatInt(t.Unix(), 10)
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(ts + "." + string(body)))
	return "t=" + ts + ",v1=" + hex.EncodeToString(m.Sum(nil))
}

// Notify delivers the webhook for a finished job in the background.
func (s *Sender) Notify(job async.Job, secret string) {
	s.bg.Add(1)
	go func() {
		defer s.bg.Done()
		ctx := s.Lifecycle
		if ctx == nil {
			ctx = context.Background()
		}
		s.deliver(ctx, job, secret, 1)
	}()
}

// Resume reschedules deliveries that were waiting for a retry when the API stopped.
func (s *Sender) Resume(ctx context.Context) {
	if s.Resolve == nil {
		return
	}
	pending, err := s.Log.Pending(ctx)
	if err != nil {
		slog.Error("webhook resume", "err", err)
		return
	}
	for _, p := range pending {
		job, secret, err := s.Resolve(ctx, p.JobID)
		if err != nil {
			slog.Error("webhook resume: job lookup", "err", err, "job_id", p.JobID)
			continue
		}
		s.bg.Add(1)
		go func() {
			defer s.bg.Done()
			if d := p.At.Sub(s.Now()); d > 0 {
				if s.Wait(ctx, d) != nil {
					return
				}
			}
			s.deliver(ctx, job, secret, p.NextN)
		}()
	}
}

// Drain waits for in-flight deliveries. Retry sleeps end when the Lifecycle context (for Notify) or
// the Resume context ends; an attempt already on the wire finishes within the client timeout.
func (s *Sender) Drain() { s.bg.Wait() }

func (s *Sender) payload(ctx context.Context, job async.Job) ([]byte, error) {
	body := map[string]any{
		"event":      "job.completed",
		"job_id":     job.ID,
		"status":     job.Status,
		"status_url": "/v1/jobs/" + job.ID,
	}
	if !job.FinishedAt.IsZero() {
		body["finished_at"] = job.FinishedAt.UTC().Format(time.RFC3339)
	}
	if job.Status == async.Failed {
		body["event"] = "job.failed"
		body["error"] = map[string]any{"code": job.ErrorCode, "message": async.FailureMessage(job.ErrorCode)}
	} else if job.ResultKey != "" && s.Presign != nil {
		url, exp, err := s.Presign(ctx, job.ResultKey)
		if err != nil {
			return nil, err
		}
		body["result"] = map[string]any{"url": url, "expires_at": exp.UTC().Format(time.RFC3339)}
	}
	return json.Marshal(body)
}

// deliver makes attempts n..len(Backoff)+1.
func (s *Sender) deliver(ctx context.Context, job async.Job, secret string, n int) {
	last := len(s.Backoff) + 1
	for ; n <= last; n++ {
		// Built per attempt: the presigned result URL expires (900 s by default), long before the
		// later retries, so a retry must carry a fresh one. The signature is per attempt too.
		var a Attempt
		if body, err := s.payload(context.WithoutCancel(ctx), job); err != nil {
			a = Attempt{JobID: job.ID, N: n, Err: "could not build payload"}
		} else {
			a = s.post(ctx, job, secret, body, n)
		}
		if a.Err == "" && a.Status >= 200 && a.Status < 300 {
			s.record(ctx, a)
			slog.Info("webhook delivered", "job_id", job.ID, "attempt", n)
			return
		}
		if n == last {
			s.record(ctx, a)
			slog.Warn("webhook gave up", "job_id", job.ID, "attempts", n, "status", a.Status, "err", a.Err)
			return
		}
		wait := s.Backoff[n-1]
		a.NextAt = s.Now().Add(wait)
		s.record(ctx, a)
		slog.Warn("webhook attempt failed; will retry", "job_id", job.ID, "attempt", n, "status", a.Status, "err", a.Err, "retry_in", wait.String())
		if s.Wait(ctx, wait) != nil {
			return // shutting down: the logged next_attempt_at lets Resume pick it up
		}
	}
}

func (s *Sender) post(ctx context.Context, job async.Job, secret string, body []byte, n int) Attempt {
	a := Attempt{JobID: job.ID, N: n}
	start := s.Now()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, job.WebhookURL, bytes.NewReader(body))
	if err != nil {
		a.Err = "invalid webhook URL"
		return a
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "screenshot-api-webhook/1")
	req.Header.Set("X-Webhook-Attempt", strconv.Itoa(n))
	req.Header.Set("X-Signature", Sign(secret, s.Now(), body))
	resp, err := s.Client.Do(req)
	a.Ms = int(s.Now().Sub(start) / time.Millisecond)
	if err != nil {
		switch {
		case errors.Is(err, netguard.ErrBlocked):
			a.Err = "destination is not a public address"
		case errors.Is(err, context.DeadlineExceeded):
			a.Err = "timed out"
		default:
			a.Err = "connection failed"
		}
		return a
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	a.Status = resp.StatusCode
	if a.Status < 200 || a.Status >= 300 {
		a.Err = fmt.Sprintf("receiver answered %d", a.Status)
	}
	return a
}

func (s *Sender) record(ctx context.Context, a Attempt) {
	if s.Log == nil {
		return
	}
	if err := s.Log.Record(context.WithoutCancel(ctx), a); err != nil {
		slog.Error("webhook log", "err", err, "job_id", a.JobID)
	}
}
