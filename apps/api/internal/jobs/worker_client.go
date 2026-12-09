package jobs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/telemetry"
	"io"
	"net/http"
	"strings"
	"syscall"
)

// ErrBusy means the worker is at capacity (HTTP 429) and the dispatcher should retry.
var ErrBusy = errors.New("worker busy")

// ErrConnectionLost means the worker accepted the request and then dropped the connection, which is
// what a crashing worker looks like. A job that keeps doing that is not retried for ever.
var ErrConnectionLost = errors.New("worker connection lost")

// HTTPRenderer posts jobs to the worker's `POST /render` with a bearer token (private network in production).
type HTTPRenderer struct {
	BaseURL string
	Token   string
	Client  *http.Client
}

// Render implements Renderer.
func (r *HTTPRenderer) Render(ctx context.Context, job Job) (Result, error) {
	body, err := encodeJob(job)
	if err != nil {
		return Result{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(r.BaseURL, "/")+"/render", bytes.NewReader(body))
	if err != nil {
		return Result{}, err
	}
	telemetry.Inject(ctx, req.Header)
	req.Header.Set("Authorization", "Bearer "+r.Token)
	req.Header.Set("Content-Type", "application/json")
	client := r.Client
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return Result{}, &RenderError{Code: "render_timeout", Message: "render deadline exceeded"}
		}
		if errors.Is(err, syscall.ECONNREFUSED) {
			return Result{}, fmt.Errorf("worker unreachable: %w", err) // restarting: retried until the deadline
		}
		return Result{}, fmt.Errorf("%w: %w", ErrConnectionLost, err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))

	switch {
	case resp.StatusCode == http.StatusOK:
		var res Result
		if err := json.Unmarshal(raw, &res); err != nil || res.Key == "" {
			return Result{}, &RenderError{Code: "internal_error", Message: "worker returned an invalid result"}
		}
		return res, nil
	case resp.StatusCode == http.StatusTooManyRequests:
		return Result{}, ErrBusy
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return Result{}, &RenderError{Code: "internal_error", Message: "worker rejected the service token"}
	}
	var env struct {
		Error RenderError `json:"error"`
	}
	if json.Unmarshal(raw, &env) == nil && env.Error.Code != "" {
		return Result{}, &env.Error
	}
	return Result{}, fmt.Errorf("worker returned %d", resp.StatusCode) // unknown failure: retried
}
